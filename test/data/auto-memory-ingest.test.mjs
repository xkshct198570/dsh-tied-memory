/**
 * autoMemory 落库契约（S3）：episode 五字段、身份闸、append-only（不改写既有记忆）、同文 NOOP、
 * 关闭开关不补写、外部 /write 不转发 episode 策略。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openDb, closeDb } from '../../src/core/db.js'
import { createRun, getRun } from '../../src/core/wrap-runs.js'
import { processEvent } from '../../src/core/writer.js'
import { contentHash, bigrams } from '../../src/core/tokenize.js'
import { createRoutes } from '../../src/host/routes.js'
import { dispatchPhase, AUTO_MEMORY_ORIGIN } from '../../src/host/session-wrap/dispatch.js'
import { ingestPolicyOf } from '../../src/shared/ingest-policy.js'

const IDENT = { userId: 'u1', roleId: '', workspace: '/w' }
const INGEST = { mode: 'auto', minConfidence: 0.55, dropTaskInstructions: true }
const EPISODE_TEXT = '2026-12-09 评审合同文档，发现付款条款缺少违约罚则，属高风险问题'

function fresh(t) {
  const dir = mkdtempSync(join(tmpdir(), 'whale-auto-mem-'))
  const db = openDb(dir)
  t.after(() => { closeDb(db); rmSync(dir, { recursive: true, force: true }) })
  return { dir, db }
}

function fakeBackend(db, writes = []) {
  return {
    writes,
    dbFile: join('', 'memory.db'),
    withDb: (fn) => fn(db),
    async write(q) {
      writes.push(q)
      const res = processEvent(db, {
        traceId: q.traceId,
        source: q.source,
        identity: q.identity,
        text: q.text,
        tags: q.tags,
        origin: q.origin,
        level: q.level,
        memory_type: q.memory_type,
        layer: q.layer,
        __ingest: q.ingestPolicy,
      }, { write: { reviewMode: 'auto' } })
      return {
        ok: res.ok, id: res.id, action: res.action, error: res.reason,
        reason: res.reason, candidate: res.action === 'CANDIDATE', duplicate: Boolean(res.duplicate),
      }
    },
  }
}

async function dispatchOne({ db, backend, config, item, identity = IDENT }) {
  const run = db.prepare("SELECT id FROM wrap_runs WHERE session_id='s1' LIMIT 1").get()
    || createRun(db, { sessionId: 's1', materialHash: 'h1', trigger: 'disposed', identity, now: Date.now() / 1000 }).run
  const out = await dispatchPhase({
    items: [item],
    distilled: { items: [item], dropped: [] },
    spool: { identity, sessionId: 's1', trigger: 'disposed' },
    runId: run.id,
    config,
    backend,
    ingest: INGEST,
    withDb: (fn) => fn(db),
    createProposal: () => ({ ok: true, proposal: { id: 'p1' } }),
    log: () => {},
  })
  return { run: getRun(db, run.id), item: out.items[0], failures: out.failures }
}

test('dispatch：episode 落库为 important/episodic/fact/auto-memory/self', async (t) => {
  const { db } = fresh(t)
  const backend = fakeBackend(db)
  const config = { write: { enabled: true }, rules: { enabled: true }, autoMemory: { enabled: true, maxPerRun: 2 } }
  const { item } = await dispatchOne({
    db, backend, config,
    item: { kind: 'episode', text: EPISODE_TEXT, evidence: '缺少违约罚则', confidence: 0.9, tags: ['文档', '合同'] },
  })
  assert.equal(item.status, 'ingested', JSON.stringify(item))
  const node = db.prepare("SELECT * FROM nodes WHERE origin='auto-memory'").get()
  assert.ok(node, '必须落 auto-memory 节点')
  assert.equal(node.level, 'important')
  assert.equal(node.memory_type, 'episodic')
  assert.equal(node.layer, 'fact')
  assert.equal(node.source, 'self')
  assert.equal(node.text, EPISODE_TEXT.replace(/，/g, ','), '落库文本走 NFKC 归一（全角逗号→半角）')
  assert.match(node.tags, /auto-memory/)
  assert.equal(backend.writes[0].origin, AUTO_MEMORY_ORIGIN)
  assert.equal(backend.writes[0].ingestPolicy.episode, true, '只由 dispatch 构造 episode 窄豁免')
})

test('dispatch：关闭 autoMemory 时断点里的 episode 也不补写', async (t) => {
  const { db } = fresh(t)
  const backend = fakeBackend(db)
  const { item } = await dispatchOne({
    db, backend,
    config: { write: { enabled: true }, rules: { enabled: true }, autoMemory: { enabled: false } },
    item: { kind: 'episode', text: EPISODE_TEXT, evidence: '缺少违约罚则', confidence: 0.9 },
  })
  assert.equal(item.status, 'skipped:auto_memory_disabled')
  assert.equal(db.prepare("SELECT count(*) AS n FROM nodes WHERE origin='auto-memory'").get().n, 0)
})

test('身份闸仍在：缺 userId/workspace 的 episode 不落库', async (t) => {
  const { db } = fresh(t)
  const backend = fakeBackend(db)
  const { item } = await dispatchOne({
    db, backend,
    config: { write: { enabled: true }, rules: { enabled: true }, autoMemory: { enabled: true } },
    identity: { userId: '', roleId: '', workspace: '' },
    item: { kind: 'episode', text: EPISODE_TEXT, evidence: '缺少违约罚则', confidence: 0.9 },
  })
  assert.notEqual(item.status, 'ingested')
  assert.match(String(item.status), /identity_required/)
  assert.equal(db.prepare("SELECT count(*) AS n FROM nodes WHERE origin='auto-memory'").get().n, 0)
})

test('append-only：相似既有记忆不被改写，episode 另起一行；同文重复 NOOP', async (t) => {
  const { db } = fresh(t)
  db.prepare(`INSERT INTO nodes (id,text,text_hash,text_bigrams,level,memory_type,source,status,
    role_id,user_id,workspace,tags,context_note,weight,pinned,hits,vector_state,origin,created_at,updated_at)
    VALUES ('n-user','付款条款缺少违约罚则','h-user','', 'important','semantic','self','active',
    '',?,?,'[]','',1,0,0,'none','panel',?,?)`)
    .run(IDENT.userId, IDENT.workspace, Date.now() / 1000, Date.now() / 1000)
  const backend = fakeBackend(db)
  const write = (text, traceId) => backend.write({
    text, level: 'important', memory_type: 'episodic', source: 'self', tags: ['auto-memory'],
    origin: AUTO_MEMORY_ORIGIN, traceId, identity: IDENT, layer: 'fact',
    ingestPolicy: { ...INGEST, episode: true, confidence: 0.9 },
  })

  const first = await write(EPISODE_TEXT, 'wrap:1')
  assert.equal(first.action, 'ADD', `不得改写既有记忆：${JSON.stringify(first)}`)
  assert.equal(db.prepare("SELECT text FROM nodes WHERE id='n-user'").get().text, '付款条款缺少违约罚则')

  const second = await write(EPISODE_TEXT, 'wrap:2')
  assert.equal(second.action, 'NOOP', '同文 episode 只记 NOOP')
  assert.equal(db.prepare("SELECT count(*) AS n FROM nodes WHERE origin='auto-memory'").get().n, 1)
})

test('append-only：同文命中低来源既有节点时也只 NOOP，不升级 source/updated_at', async (t) => {
  const { db } = fresh(t)
  const ts = Date.now() / 1000 - 1000
  db.prepare(`INSERT INTO nodes (id,text,text_hash,text_bigrams,level,memory_type,source,status,
    role_id,user_id,workspace,tags,context_note,weight,pinned,hits,vector_state,origin,created_at,updated_at)
    VALUES ('n-import',?,?,?,'normal','semantic','import','active','',?,?,'[]','',1,0,0,'none','panel',?,?)`)
    .run(EPISODE_TEXT.replace(/，/g, ','), contentHash(EPISODE_TEXT.replace(/，/g, ',')), bigrams(EPISODE_TEXT.replace(/，/g, ',')), IDENT.userId, IDENT.workspace, ts, ts)
  const backend = fakeBackend(db)
  const res = await backend.write({
    text: EPISODE_TEXT, level: 'important', memory_type: 'episodic', source: 'self', tags: ['auto-memory'],
    origin: AUTO_MEMORY_ORIGIN, traceId: 'wrap:1', identity: IDENT, layer: 'fact',
    ingestPolicy: { ...INGEST, episode: true, confidence: 0.9 },
  })
  assert.equal(res.action, 'NOOP', JSON.stringify(res))
  const row = db.prepare("SELECT source,updated_at FROM nodes WHERE id='n-import'").get()
  assert.equal(row.source, 'import', '不得把既有节点 source 升级成 self')
  assert.equal(row.updated_at, ts, '不得刷新既有节点 updated_at')
  assert.equal(db.prepare("SELECT count(*) AS n FROM nodes WHERE origin='auto-memory'").get().n, 0)
})

test('external：ingestPolicy 的公开构造器不带 episode；/write 路由不转发策略', async (t) => {
  assert.equal(ingestPolicyOf({ episode: true }).episode, undefined, 'shared 策略不携带 episode')

  const seen = []
  const backend = { async write(q) { seen.push(q); return { ok: true, id: 'n1', action: 'ADD' } } }
  const server = http.createServer(createRoutes({
    config: { identity: { mode: 'fixed', userId: 'u1' } },
    backend,
    ctx: { get() { return undefined } },
    log: () => {},
  }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const base = `http://127.0.0.1:${server.address().port}`
  const res = await fetch(`${base}/whale-memory/api/write`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: '外部写入不应带 episode 策略', ingestPolicy: { episode: true } }),
  })
  assert.equal(res.status, 200)
  assert.equal(seen.length, 1)
  assert.equal(seen[0].ingestPolicy, undefined, '/write 不得把请求体里的 ingestPolicy 转发到 backend')
})
