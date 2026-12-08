/**
 * 职责：语义召回可用性回归（B1/B2/B3/B5/B9）——keep_alive、健康计数、预热、短周期触发、
 * 批次失败必须让 job 失败（不是 done）。
 * 依赖：真实临时库（openDb）+ 假 fetch，不连 Ollama，不写 live 库。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeDb, openDb } from '../../src/core/db.js'
import { insertNodeRow } from '../../src/core/writer/process.js'
import { embedHealth, embedProtocol, embedTexts, semanticBudgetMs } from '../../src/core/embed.js'
import { installVectorCatchup } from '../../src/core/embed/catchup.js'
import { runEmbedWarm } from '../../src/core/embed/warm.js'
import { runVectorBackfill } from '../../src/core/embed/backfill.js'
import { MAX_VECTOR_ATTEMPTS, ensureVectorMeta, pendingRows, vectorCounts } from '../../src/core/embed/store.js'

function cfg(over = {}) {
  return { embed: { enabled: true, endpoint: 'http://fake/api/embed', model: 'bge-m3', batch: 4, timeoutMs: 1500, queryTimeoutMs: 2500, keepAlive: '30m', warmMinutes: 4, ...over } }
}

/** 临时库 + store 包装（与 LocalBackend 同形）。 */
function freshStore(t) {
  const dir = mkdtempSync(join(tmpdir(), 'whale-bg-'))
  const db = openDb(dir)
  t.after(() => { try { closeDb(db) } catch { /* already */ } rmSync(dir, { recursive: true, force: true }) })
  return { db, store: { dbFile: join(dir, 'memory.db'), withDb: (fn) => fn(db) } }
}

let seq = 0
function addNode(db, text) {
  seq += 1
  const ts = 1000 + seq
  return insertNodeRow(db, { identity: { userId: 'u1', roleId: '', workspace: 'w1' }, source: 'self', origin: 'test' }, text, {
    ts, validAt: ts, source: 'self', origin: 'test', level: 'normal', memoryType: 'semantic',
    layer: 'fact', expiredAt: null, vectorState: 'pending',
  })
}

/** 假 fetch：记录请求体，返回 embeddings。 */
function stubFetch(t, handler) {
  const prev = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, opts) => {
    const body = JSON.parse(opts.body)
    calls.push({ url: String(url), body })
    return handler(body, calls.length)
  }
  t.after(() => { globalThis.fetch = prev })
  return calls
}

test('B1 provider：Ollama 请求带 keep_alive；OpenAI 兼容不塞未知字段', async (t) => {
  assert.equal(embedProtocol('http://x/api/embed'), 'ollama-embed')
  assert.equal(embedProtocol('http://x/v1/embeddings'), 'openai')
  const calls = stubFetch(t, () => new Response(JSON.stringify({ embeddings: [[0.1, 0.2]], data: [{ embedding: [0.1, 0.2] }] }), { status: 200 }))
  await embedTexts(cfg(), ['a'])
  assert.equal(calls[0].body.keep_alive, '30m')
  await embedTexts(cfg({ endpoint: 'http://x/v1/embeddings' }), ['a'])
  assert.equal('keep_alive' in calls[1].body, false)
})

test('B1 查询预算推导：开启且配置完整时给 queryTimeoutMs；关闭为 0', () => {
  assert.equal(semanticBudgetMs(cfg()), 2500)
  assert.equal(semanticBudgetMs({ embed: { enabled: false, endpoint: 'http://x/api/embed', model: 'm' } }), 0)
})

test('B1 预热只对 Ollama 协议：OpenAI 兼容端点不静默发付费请求', async (t) => {
  const calls = stubFetch(t, () => new Response(JSON.stringify({ data: [{ embedding: [0.1] }] }), { status: 200 }))
  const out = await runEmbedWarm({ config: cfg({ endpoint: 'https://api.example.com/v1/embeddings' }) })
  assert.equal(out.ok, false)
  assert.equal(out.skipped, 'non_local_protocol')
  assert.equal(calls.length, 0, '非 Ollama 协议不得发预热请求')
})

test('B1/B3 预热：成功/失败都可判定，健康计数可读到 last_error 与 last_ok', async (t) => {
  embedHealth.reset()
  stubFetch(t, () => new Response(JSON.stringify({ embeddings: [[0.3]] }), { status: 200 }))
  const ok = await runEmbedWarm({ config: cfg() })
  assert.equal(ok.ok, true)
  assert.equal(embedHealth.snapshot().warm.total_failures, 0)
  assert.ok(embedHealth.snapshot().warm.last_ok_at > 0)

  globalThis.fetch = async () => new Response('bad', { status: 500 })
  const bad = await runEmbedWarm({ config: cfg() })
  assert.equal(bad.ok, false)
  const snap = embedHealth.snapshot()
  assert.equal(snap.warm.consecutive_failures, 1)
  assert.equal(snap.warm.last_error, 'embed_http')
  embedHealth.reset()
})

test('B2 短周期触发：pending>0 时入队并踢 keeper；无 pending / 在飞不重复入队', async (t) => {
  const { db, store } = freshStore(t)
  ensureVectorMeta(db)
  const id = addNode(db, '新写入待向量节点')
  const jobs = []
  const keeper = { enqueue: (kind, payload) => { jobs.push({ kind, payload }); return jobs.length }, tick: async () => ({ ran: ['vector'] }) }
  const catchup = installVectorCatchup({ keeper, store, config: cfg(), log: () => {} })
  t.after(() => catchup.dispose())
  assert.equal(catchup.kick(), true, 'pending>0 应入队')
  assert.equal(jobs.length, 1)
  assert.equal(jobs[0].kind, 'vector')
  // 模拟队列里已有 vector（在飞）：再 kick 不得重复入队。
  db.prepare("INSERT INTO jobs (kind,state,attempts,payload,created_at,updated_at) VALUES ('vector','queued',0,'{}',1,1)").run()
  assert.equal(catchup.kick(), false)
  assert.equal(jobs.length, 1)
  // 写 ready 后无 pending：不入队。
  db.prepare("UPDATE nodes SET vector_state='ready' WHERE id=?").run(id)
  db.prepare("DELETE FROM jobs WHERE kind='vector'").run()
  assert.equal(catchup.kick(), false)
})

test('B2 入队判据只算到期：全在退避时 catchup 不产生空跑 done job', async (t) => {
  const { db, store } = freshStore(t)
  ensureVectorMeta(db)
  const id = addNode(db, '退避中的节点')
  // 先制造一次失败：状态 pending + next_at 在 30s 后。
  stubFetch(t, () => new Response('down', { status: 503 }))
  await assert.rejects(runVectorBackfill({ store, config: cfg({ batch: 1 }), log: () => {}, maxBatches: 1 }))
  const jobs = []
  const keeper = { enqueue: (kind) => { jobs.push(kind); return jobs.length }, tick: async () => ({ ran: [] }) }
  const catchup = installVectorCatchup({ keeper, store, config: cfg(), log: () => {} })
  t.after(() => catchup.dispose())
  assert.equal(catchup.kick(), false, '退避未到不得入队')
  assert.equal(jobs.length, 0)
  db.prepare('UPDATE vector_meta SET next_at=0 WHERE node_id=?').run(id)
  assert.equal(catchup.kick(), true, '到期后必须入队')
})

test('B5/B9 批次失败：整批失败抛出（job 可见 failed），节点按退避留在 pending', async (t) => {
  const { db, store } = freshStore(t)
  ensureVectorMeta(db)
  const id = addNode(db, '坏 endpoint 的回填节点')
  stubFetch(t, () => new Response('down', { status: 503 }))
  await assert.rejects(
    runVectorBackfill({ store, config: cfg({ batch: 4 }), log: () => {}, maxBatches: 1 }),
    /vector_job_failed/,
    '有可重试行时批次失败必须抛出，不能 done',
  )
  assert.equal(db.prepare('SELECT vector_state FROM nodes WHERE id=?').get(id).vector_state, 'pending', '未到上限仍是 pending')
  const meta = db.prepare('SELECT attempts FROM vector_meta WHERE node_id=?').get(id)
  assert.equal(Number(meta.attempts), 1)
  assert.equal(pendingRows(db, { limit: 8, now: Date.now() / 1000 }).some((row) => row.id === id), false, '退避未到不重取')
  assert.equal(pendingRows(db, { limit: 8, now: Date.now() / 1000 + 60 }).some((row) => row.id === id), true, '退避到了才重取')
})

test('B9 节点到上限才 failed；成功后 ready 且 attempts 清零', async (t) => {
  const { db, store } = freshStore(t)
  ensureVectorMeta(db)
  const id = addNode(db, '先坏后好的节点')
  stubFetch(t, () => new Response('down', { status: 503 }))
  for (let i = 0; i < MAX_VECTOR_ATTEMPTS; i += 1) {
    const run = runVectorBackfill({ store, config: cfg({ batch: 1 }), log: () => {}, maxBatches: 1 })
    if (i < MAX_VECTOR_ATTEMPTS - 1) await assert.rejects(run, /vector_job_failed/, `第 ${i + 1} 次应可重试`)
    else await run // 到上限后无可重试行：job 不再抛（没有可做的事）
    db.prepare('UPDATE vector_meta SET next_at=0 WHERE node_id=?').run(id)
  }
  assert.equal(db.prepare('SELECT vector_state FROM nodes WHERE id=?').get(id).vector_state, 'failed')
  assert.deepEqual(vectorCounts(db), { pending: 0, ready: 0, failed: 1 })
  // 人工「立即回填」口径：清 attempts/next_at → pending；endpoint 恢复后转 ready。
  db.prepare("UPDATE nodes SET vector_state='pending' WHERE id=?").run(id)
  db.prepare('UPDATE vector_meta SET attempts=0, next_at=0 WHERE node_id=?').run(id)
  globalThis.fetch = async () => new Response(JSON.stringify({ embeddings: [[1, 0, 0]] }), { status: 200 })
  const out = await runVectorBackfill({ store, config: cfg({ batch: 1 }), log: () => {}, maxBatches: 1 })
  assert.equal(out.embedded, 1)
  assert.equal(db.prepare('SELECT vector_state FROM nodes WHERE id=?').get(id).vector_state, 'ready')
  assert.equal(Number(db.prepare('SELECT attempts FROM vector_meta WHERE node_id=?').get(id).attempts), 0)
})

test('B3 语义失败进 /stats：坏端点 → consecutive_failures>0；恢复后归零并留 last_ok', async (t) => {
  const { LocalBackend } = await import('../../src/core/backend/local-db.js')
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  embedHealth.reset()
  const dir = mkdtempSync(join(tmpdir(), 'whale-health-'))
  const backend = new LocalBackend({
    dataDir: dir, useWorker: false,
    config: () => ({ embed: { enabled: true, endpoint: 'http://bad/api/embed', model: 'bge-m3', queryTimeoutMs: 500 } }),
  })
  t.after(() => { backend.dispose(); rmSync(dir, { recursive: true, force: true }) })

  globalThis.fetch = async () => { throw new Error('ECONNREFUSED') }
  await backend.search({ query: '任意查询', limit: 3, identity: { userId: 'u1', roleId: '', workspace: 'w1' } })
  let st = await backend.stats()
  assert.equal(st.health.vector.semantic.query.consecutive_failures, 1)
  assert.ok(st.health.vector.semantic.query.last_error)

  globalThis.fetch = async () => new Response(JSON.stringify({ embeddings: [[0.1, 0.2]] }), { status: 200 })
  await backend.search({ query: '任意查询', limit: 3, identity: { userId: 'u1', roleId: '', workspace: 'w1' } })
  st = await backend.stats()
  assert.equal(st.health.vector.semantic.query.consecutive_failures, 0, '成功后连续失败必须归零')
  assert.ok(st.health.vector.semantic.query.last_ok_at > 0, '恢复要留 last_ok 证据')
  embedHealth.reset()
})
