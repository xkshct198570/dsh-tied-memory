/**
 * 日常自动记忆端到端（S4）：会话 A 处理文档→episode 落库；会话 B 自然语言追问→召回并注入；
 * 同材料不重复；超过保留期归档；开关关闭零自动触发。
 * 用真实 LocalBackend/SQLite/检索/召回，只有模型与 keeper 调度是假的。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { LocalBackend } from '../../src/core/backend/local-db.js'
import { installDefaultHandlers } from '../../src/core/keeper/handlers.js'
import { installSessionWrap } from '../../src/host/session-wrap.js'
import { bigrams, contentHash } from '../../src/core/tokenize.js'

const IDENT = { userId: 'u1', roleId: '', workspace: '/w' }
const MATERIAL = {
  turns: [
    { role: 'user', text: '帮我评审一下这份合同文档，付款条款有没有风险？', turn: 1, seq: 1 },
    { role: 'assistant', text: '评审完成：付款条款缺少违约罚则，属于严重问题、高风险。', turn: 1, seq: 2 },
  ],
  seqTo: 2,
  chars: 60,
}

const EPISODE = {
  summary: '合同评审发现付款条款风险',
  items: [{
    kind: 'episode',
    text: '2026-12-09 评审合同文档，发现付款条款缺少违约罚则（严重问题，高风险）',
    evidence: '付款条款缺少违约罚则',
    confidence: 0.9,
    tags: ['文档', '合同', '风险'],
  }],
}

function configOf(dir, { autoEnabled = true } = {}) {
  return {
    dataDir: dir,
    wrap: {
      enabled: true, explicit: true, idle: false, disposed: false, autoCostAck: false, idleMinutes: 10,
      maxItems: 8, spoolTtlHours: 24, maxRunsPerDay: 4,
      ingest: { mode: 'auto', minConfidence: 0.55, dropTaskInstructions: true },
      report: false, model: '', maxMaterialChars: 12000, timeoutMs: 5000,
      reconcile: { enabled: false, topK: 5, maxNeighborChars: 200 },
    },
    autoMemory: { enabled: autoEnabled, retentionDays: 30, maxPerRun: 2, model: '' },
    write: { enabled: true, reviewMode: 'auto', maxChars: 500, dailyCap: 200 },
    rules: { enabled: true, dir: join(dir, 'rules'), requireGit: false },
    privacy: { redact: true },
    consolidate: { enabled: false },
    embed: { enabled: false },
    identity: { mode: 'fixed', userId: IDENT.userId, roleId: '', workspace: IDENT.workspace },
  }
}

function fakeKeeper(backend) {
  const jobs = []
  const handlers = new Map()
  return {
    jobs,
    handlers,
    register(kind, fn) { handlers.set(kind, fn); return this },
    enqueue(kind, payload = {}) {
      const id = Number(backend.withDb((db) => {
        const ts = Date.now() / 1000
        return db.prepare(`INSERT INTO jobs (kind,state,attempts,payload,created_at,updated_at)
          VALUES (?,'queued',0,?,?,?)`).run(kind, JSON.stringify(payload), ts, ts).lastInsertRowid
      }))
      jobs.push({ id, kind, payload })
      return id
    },
    tick() { return Promise.resolve({ ran: [] }) },
    status() { return { running: 0, queued: jobs.length, failed: 0, jobs: [] } },
  }
}

function llmOf(payload) {
  return {
    async *stream() {
      yield { type: 'text-delta', text: JSON.stringify(payload) }
    },
  }
}

async function setup(t, { autoEnabled = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'whale-auto-e2e-'))
  const config = configOf(dir, { autoEnabled })
  const backend = new LocalBackend({ dataDir: dir, useWorker: false, config, log: () => {} })
  t.after(() => { backend.dispose(); rmSync(dir, { recursive: true, force: true }) })
  const keeper = fakeKeeper(backend)
  installDefaultHandlers(keeper, { store: backend, config, log: () => {}, nowSec: () => Date.now() / 1000 })
  const captureRef = { current: { advance() {}, listSessions() { return [] } } }
  const wrap = installSessionWrap({ effect: (fn) => fn() }, {
    backend, config, keeper, captureRef, log: () => {},
    getLlm: () => llmOf(EPISODE), getSelection: () => ({ provider: 'p', model: 'm' }),
  })
  return { dir, config, backend, keeper, wrap }
}

async function trigger(s, { trigger = 'disposed', hash = 'hash-a' } = {}) {
  const out = await s.wrap.onTrigger({
    sessionId: 'sess-a', trigger, material: MATERIAL, identity: IDENT,
    header: { id: 'sess-a', cwd: '/w' }, hash, now: Date.now() / 1000,
  })
  assert.equal(out.ok, true, JSON.stringify(out))
  const job = s.keeper.jobs.filter((item) => item.kind === 'wrap').at(-1)
  assert.ok(job)
  try {
    return await s.keeper.handlers.get('wrap')(job.payload, { jobId: job.id, log: () => {}, now: () => Date.now() / 1000 })
  } finally {
    // 真 keeper 在 handler resolve 后把 job 置 done；夹具里手动补上，否则 busy 闸会挡住下一次触发。
    s.backend.withDb((db) => db.prepare("UPDATE jobs SET state='done', updated_at=? WHERE id=?")
      .run(Date.now() / 1000, job.id))
  }
}

test('E2E：会话 A 处理文档 → episode；会话 B 自然追问命中并注入', async (t) => {
  const s = await setup(t)
  const result = await trigger(s)
  assert.equal(result.ingested, 1, JSON.stringify(result))

  const episodes = s.backend.withDb((db) => db.prepare("SELECT * FROM nodes WHERE origin='auto-memory'").all())
  assert.equal(episodes.length, 1)
  assert.equal(episodes[0].user_id, IDENT.userId)
  assert.equal(episodes[0].workspace, IDENT.workspace)

  const recall = await s.backend.recall({
    query: '你记得我前几天处理的文档有发现什么严重的问题吗？',
    identity: IDENT,
    maxHits: 5,
    charBudget: 1500,
    intentBudget: true,
    minRel: 0.34,
    injectLevels: ['core', 'important'],
    showSources: false,
    diffusion: false,
  })
  assert.ok(recall.hits >= 1, `必须命中日常记忆：${JSON.stringify(recall)}`)
  assert.match(recall.prefix, /付款条款缺少违约罚则/, '注入前缀必须包含 episode 结论')
  assert.match(recall.prefix, /你想到的旧事/)
})

test('E2E：摘要关键词不足（无「严重/问题」）时，回忆追问按放宽阈值兜底命中', async (t) => {
  const s = await setup(t)
  // 模拟模型只写了对象与「问题」、没写提问里的「文档/发现/严重」等词（rel 0.25，默认门槛挡掉）。
  s.backend.withDb((db) => {
    const text = '2026-12-09 处理《合同评审》：付款条款缺少违约罚则，属高风险问题'
    const ts = Date.now() / 1000
    db.prepare(`INSERT INTO nodes (id,text,text_hash,text_bigrams,level,memory_type,source,status,
      role_id,user_id,workspace,tags,context_note,weight,pinned,layer,hits,vector_state,origin,created_at,updated_at)
      VALUES ('n-poor',?,?,?, 'important','episodic','self','active','',?,?,'[]','',1,0,'fact',0,'none','auto-memory',?,?)`)
      .run(text, contentHash(text), bigrams(text), IDENT.userId, IDENT.workspace, ts, ts)
  })
  const recall = await s.backend.recall({
    query: '你记得我前几天处理的文档有发现什么严重的问题吗？',
    identity: IDENT, maxHits: 5, charBudget: 1500, intentBudget: true,
    minRel: 0.34, injectLevels: ['core', 'important'], showSources: false, diffusion: false,
  })
  assert.equal(recall.relaxed, true, JSON.stringify(recall))
  assert.ok(recall.hits >= 1)
  assert.match(recall.prefix, /付款条款缺少违约罚则/)
})

test('E2E：普通记忆命中但被注入层级滤光时，episodic 兜底仍能召回日常记忆', async (t) => {
  const s = await setup(t)
  s.backend.withDb((db) => {
    const ts = Date.now() / 1000
    const insert = (id, text, level, type, origin) => db.prepare(`INSERT INTO nodes
      (id,text,text_hash,text_bigrams,level,memory_type,source,status,role_id,user_id,workspace,tags,
       context_note,weight,pinned,layer,hits,vector_state,origin,created_at,updated_at)
      VALUES (?,?,?,?,?,?,'self','active','',?,?,'[]','',1,0,'fact',0,'none',?,?,?)`).run(
      id, text, contentHash(text), bigrams(text), level, type, IDENT.userId, IDENT.workspace, origin, ts, ts,
    )
    insert('n-normal', '文档严重问题记录：合同文档严重问题已处理', 'normal', 'semantic', 'panel')
    insert('n-poor', '2026-12-09 处理《合同评审》：付款条款缺少违约罚则，属高风险问题', 'important', 'episodic', 'auto-memory')
  })
  const recall = await s.backend.recall({
    query: '你记得我前几天处理的文档有发现什么严重的问题吗？',
    identity: IDENT, maxHits: 5, charBudget: 1500, intentBudget: true,
    minRel: 0.34, injectLevels: ['core', 'important'], showSources: false, diffusion: false,
  })
  assert.equal(recall.relaxed, true, JSON.stringify(recall))
  assert.match(recall.prefix, /付款条款缺少违约罚则/)
  assert.equal(recall.prefix.includes('严重问题记录'), false, '被层级滤掉的 normal 命中不得因兜底混入')
})

test('E2E：兜底后仍被注入层级滤光时不谎报 relaxed', async (t) => {
  const s = await setup(t)
  s.backend.withDb((db) => {
    const text = '2026-12-09 处理《合同评审》：付款条款缺少违约罚则，属高风险问题'
    const ts = Date.now() / 1000
    db.prepare(`INSERT INTO nodes (id,text,text_hash,text_bigrams,level,memory_type,source,status,
      role_id,user_id,workspace,tags,context_note,weight,pinned,layer,hits,vector_state,origin,created_at,updated_at)
      VALUES ('n-poor',?,?,?, 'important','episodic','self','active','',?,?,'[]','',1,0,'fact',0,'none','auto-memory',?,?)`)
      .run(text, contentHash(text), bigrams(text), IDENT.userId, IDENT.workspace, ts, ts)
  })
  const recall = await s.backend.recall({
    query: '你记得我前几天处理的文档有发现什么严重的问题吗？',
    identity: IDENT, maxHits: 5, charBudget: 1500, intentBudget: true,
    minRel: 0.34, injectLevels: ['normal'], showSources: false, diffusion: false,
  })
  assert.equal(recall.relaxed, false)
  assert.equal(recall.hits, 0)
})

test('E2E：同材料再次触发不重复蒸馏/不重复落库', async (t) => {
  const s = await setup(t)
  await trigger(s)
  const again = await s.wrap.onTrigger({
    sessionId: 'sess-a', trigger: 'disposed', material: MATERIAL, identity: IDENT,
    header: { id: 'sess-a', cwd: '/w' }, hash: 'hash-a', now: Date.now() / 1000,
  })
  assert.equal(again.ok, true)
  assert.equal(again.done, true)
  assert.equal(s.backend.withDb((db) => db.prepare("SELECT count(*) AS n FROM nodes WHERE origin='auto-memory'").get().n), 1)
})

test('E2E：超过 retentionDays 的 episode 由 maintenance 归档（不物理删）', async (t) => {
  const s = await setup(t)
  await trigger(s)
  const old = Date.now() / 1000 - 31 * 86400
  s.backend.withDb((db) => db.prepare("UPDATE nodes SET created_at=? WHERE origin='auto-memory'").run(old))
  const out = await s.keeper.handlers.get('maintenance')()
  assert.equal(out.auto_memory_archived, 1, JSON.stringify(out))
  const row = s.backend.withDb((db) => db.prepare("SELECT id,status FROM nodes WHERE origin='auto-memory'").get())
  assert.equal(row.status, 'archived')
  assert.ok(s.backend.withDb((db) => db.prepare('SELECT 1 FROM nodes WHERE id=?').get(row.id)), '不得物理删')
  const audit = s.backend.withDb((db) => db.prepare(
    "SELECT user_id,role_id,workspace,reason FROM writes WHERE action='ARCHIVE' ORDER BY id DESC LIMIT 1",
  ).get())
  assert.equal(audit.user_id, IDENT.userId, '归档审计必须带身份分区')
  assert.equal(audit.workspace, IDENT.workspace)
  assert.match(audit.reason, /auto_memory_retention/)
})

test('E2E：retentionDays=0 时 maintenance 不归档日常记忆', async (t) => {
  const s = await setup(t)
  await trigger(s)
  s.config.autoMemory.retentionDays = 0
  s.backend.withDb((db) => db.prepare("UPDATE nodes SET created_at=? WHERE origin='auto-memory'").run(Date.now() / 1000 - 999 * 86400))
  const out = await s.keeper.handlers.get('maintenance')()
  assert.equal(out.auto_memory_archived, 0)
  assert.equal(s.backend.withDb((db) => db.prepare("SELECT status FROM nodes WHERE origin='auto-memory'").get().status), 'active')
})

test('E2E：开关关闭时 disposed 不建 run、不调模型、无 episode', async (t) => {
  const s = await setup(t, { autoEnabled: false })
  const out = await s.wrap.onTrigger({
    sessionId: 'sess-a', trigger: 'disposed', material: MATERIAL, identity: IDENT,
    header: { id: 'sess-a', cwd: '/w' }, hash: 'hash-a', now: Date.now() / 1000,
  })
  assert.equal(out.ok, false)
  assert.equal(out.reason, 'auto_cost_not_acknowledged')
  assert.equal(s.backend.withDb((db) => db.prepare('SELECT count(*) AS n FROM wrap_runs').get().n), 0)
  assert.equal(s.backend.withDb((db) => db.prepare("SELECT count(*) AS n FROM nodes WHERE origin='auto-memory'").get().n), 0)
})
