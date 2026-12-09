/**
 * Session Wrap × autoMemory 编排（S4）：关闭零自动触发；开启一次 run 产 episode；
 * 每次上限；规则仍只 proposal 且 rules 目录不变；显式收尾不产 episode。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openDb, closeDb } from '../../src/core/db.js'
import { installSessionWrap } from '../../src/host/session-wrap.js'
import { getRun } from '../../src/core/wrap-runs.js'
import { processEvent } from '../../src/core/writer.js'

const IDENT = { userId: 'u1', roleId: '', workspace: '/w' }
const MATERIAL = {
  turns: [
    { role: 'user', text: '帮我评审一下这份合同文档，付款条款有没有风险？', turn: 1, seq: 1 },
    { role: 'assistant', text: '评审完成：付款条款缺少违约罚则，属于严重问题、高风险。', turn: 1, seq: 2 },
  ],
  seqTo: 2,
  chars: 60,
}

function fresh(t) {
  const dir = mkdtempSync(join(tmpdir(), 'whale-auto-wrap-'))
  const db = openDb(dir)
  t.after(() => { closeDb(db); rmSync(dir, { recursive: true, force: true }) })
  return { dir, db }
}

function configOf(dir, { autoEnabled = false, wrap = {} } = {}) {
  return {
    dataDir: dir,
    wrap: {
      enabled: true, explicit: true, idle: false, disposed: false, autoCostAck: false,
      idleMinutes: 10, maxItems: 8, spoolTtlHours: 1, maxRunsPerDay: 4,
      ingest: { mode: 'auto', minConfidence: 0.55, dropTaskInstructions: true },
      report: false, model: '', maxMaterialChars: 12000, timeoutMs: 5000,
      reconcile: { enabled: false, topK: 5, maxNeighborChars: 200 },
      ...wrap,
    },
    autoMemory: { enabled: autoEnabled, retentionDays: 30, maxPerRun: 2, model: '' },
    write: { enabled: true, reviewMode: 'auto' },
    rules: { enabled: true, dir: join(dir, 'rules'), requireGit: false },
    privacy: { redact: true },
    consolidate: { enabled: false },
  }
}

function fakeBackend(db, dir) {
  return {
    dbFile: join(dir, 'memory.db'),
    withDb: (fn) => fn(db),
    async write(q) {
      const res = processEvent(db, {
        traceId: q.traceId, source: q.source, identity: q.identity, text: q.text, tags: q.tags,
        origin: q.origin, level: q.level, memory_type: q.memory_type, layer: q.layer,
        __ingest: q.ingestPolicy,
      }, { write: { reviewMode: 'auto' } })
      return {
        ok: res.ok, id: res.id, action: res.action, error: res.reason,
        reason: res.reason, candidate: res.action === 'CANDIDATE', duplicate: Boolean(res.duplicate),
      }
    },
  }
}

function fakeKeeper(db) {
  const jobs = []
  const handlers = new Map()
  return {
    jobs,
    handlers,
    register(kind, fn) { handlers.set(kind, fn); return this },
    enqueue(kind, payload = {}) {
      const ts = Date.now() / 1000
      const id = Number(db.prepare(`INSERT INTO jobs (kind,state,attempts,payload,created_at,updated_at)
        VALUES (?,'queued',0,?,?,?)`).run(kind, JSON.stringify(payload), ts, ts).lastInsertRowid)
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

function setup(t, { autoEnabled = false, llm = null, wrapOverrides = {} } = {}) {
  const { dir, db } = fresh(t)
  const config = configOf(dir, { autoEnabled, wrap: wrapOverrides })
  const backend = fakeBackend(db, dir)
  const keeper = fakeKeeper(db)
  const captureRef = { current: { advance() {}, listSessions() { return [] } } }
  const wrap = installSessionWrap({ effect: (fn) => fn() }, {
    backend, config, keeper, captureRef, log: () => {},
    getLlm: () => llm, getSelection: () => ({ provider: 'p', model: 'm' }),
  })
  return { dir, db, config, backend, keeper, wrap }
}

async function queue(s, { trigger = 'disposed', material = MATERIAL } = {}) {
  const out = await s.wrap.onTrigger({
    sessionId: 's-auto', trigger, material, identity: IDENT,
    header: { id: 's-auto', cwd: '/w' }, hash: `hash-${trigger}`, now: Date.now() / 1000,
  })
  return out
}

async function runQueued(s, out) {
  const job = s.keeper.jobs.find((item) => item.kind === 'wrap' && item.payload.runId === out.runId)
  assert.ok(job, 'wrap job 必须入队')
  return s.keeper.handlers.get('wrap')(job.payload, { jobId: job.id, log: () => {}, now: () => Date.now() / 1000 })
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

test('开关关：disposed 不触发、零 run、零 auto-memory 节点', async (t) => {
  const s = setup(t, { llm: llmOf(EPISODE) })
  const out = await queue(s)
  assert.equal(out.ok, false)
  assert.equal(out.reason, 'auto_cost_not_acknowledged')
  assert.equal(s.db.prepare('SELECT count(*) AS n FROM wrap_runs').get().n, 0)
  assert.equal(s.db.prepare("SELECT count(*) AS n FROM nodes WHERE origin='auto-memory'").get().n, 0)
})

test('开关开：wrap.ingest.mode=review 时 episode 仍直接入库（日常记忆不是价值闸回退对象）', async (t) => {
  const s = setup(t, { autoEnabled: true, llm: llmOf(EPISODE) })
  s.config.wrap.ingest.mode = 'review'
  const out = await queue(s)
  const result = await runQueued(s, out)
  assert.equal(result.ingested, 1, JSON.stringify(result))
  assert.equal(s.db.prepare("SELECT count(*) AS n FROM nodes WHERE origin='auto-memory'").get().n, 1)
})

test('开关开：disposed 一次 run → ≤maxPerRun 条 episode 落库', async (t) => {
  const s = setup(t, { autoEnabled: true, llm: llmOf(EPISODE) })
  const out = await queue(s)
  assert.equal(out.ok, true, JSON.stringify(out))
  const result = await runQueued(s, out)
  assert.equal(result.ingested, 1, JSON.stringify(result))
  const nodes = s.db.prepare("SELECT * FROM nodes WHERE origin='auto-memory'").all()
  assert.equal(nodes.length, 1)
  assert.equal(nodes[0].level, 'important')
  assert.equal(nodes[0].memory_type, 'episodic')
  assert.match(nodes[0].text, /付款条款缺少违约罚则/)
  const run = s.db.prepare('SELECT * FROM wrap_runs WHERE id=?').get(out.runId)
  assert.equal(run.state, 'done')
})

test('每次上限：模型多写 episode 时只落 maxPerRun 条', async (t) => {
  const many = {
    summary: '多条例行',
    items: [
      EPISODE.items[0],
      { ...EPISODE.items[0], text: '2026-12-09 评审合同文档，发现付款条款缺少违约罚则的问题乙' },
      { ...EPISODE.items[0], text: '2026-12-09 评审合同文档，发现付款条款缺少违约罚则的问题丙' },
    ],
  }
  const s = setup(t, { autoEnabled: true, llm: llmOf(many) })
  const out = await queue(s)
  await runQueued(s, out)
  assert.equal(s.db.prepare("SELECT count(*) AS n FROM nodes WHERE origin='auto-memory'").get().n, 2)
})

test('disposed 撞上正在跑的 wrap：不丢材料，排进队列', async (t) => {
  const s = setup(t, { autoEnabled: true, llm: llmOf(EPISODE) })
  // 造一条正在跑的 wrap job → autoGate=busy
  s.db.prepare(`INSERT INTO jobs (kind,state,attempts,payload,created_at,updated_at)
    VALUES ('wrap','running',1,'{}',?,?)`).run(Date.now() / 1000, Date.now() / 1000)
  const out = await queue(s)
  assert.equal(out.ok, true, JSON.stringify(out))
  assert.equal(out.queued, true)
  assert.equal(out.state, 'queued', '忙时应排队而不是丢弃')
})

test('状态：autoMemory 开启并落库后 /wrap/status 暴露 enabled/today，且按身份分区计数', async (t) => {
  const s = setup(t, { autoEnabled: true, llm: llmOf(EPISODE) })
  const out = await queue(s)
  await runQueued(s, out)
  const mine = s.wrap.status({ identity: IDENT })
  assert.equal(mine.ok, true)
  assert.equal(mine.autoMemory.enabled, true)
  assert.equal(mine.autoMemory.today, 1)
  const other = s.wrap.status({ identity: { userId: 'u2', roleId: '', workspace: '/other' } })
  assert.equal(other.autoMemory.today, 0, '不得把别人分区的日常记忆算进今日条数')
})

test('wrap.enabled=false：autoMemory 打开也不触发（依赖收尾总开关）', async (t) => {
  const s = setup(t, { autoEnabled: true, llm: llmOf(EPISODE) })
  s.config.wrap.enabled = false
  const out = await queue(s)
  assert.equal(out.ok, false)
  assert.equal(out.reason, 'wrap_disabled')
  assert.equal(s.db.prepare('SELECT count(*) AS n FROM wrap_runs').get().n, 0)
})

test('开关开 + 显式收尾：不产 episode（episode 只属于自动触发）', async (t) => {
  const s = setup(t, { autoEnabled: true, llm: llmOf(EPISODE) })
  const out = await queue(s, { trigger: 'explicit' })
  assert.equal(out.ok, true, JSON.stringify(out))
  const result = await runQueued(s, out)
  assert.equal(result.skipped, 'no_items', JSON.stringify(result))
  assert.equal(s.db.prepare("SELECT count(*) AS n FROM nodes WHERE origin='auto-memory'").get().n, 0)
})

test('autoMemory.model 非空时覆盖 wrap.model（自动触发一路）', async (t) => {
  const seen = []
  const llm = {
    async *stream({ model }) {
      seen.push(model)
      yield { type: 'text-delta', text: JSON.stringify(EPISODE) }
    },
  }
  const s = setup(t, { autoEnabled: true, llm })
  s.config.wrap.model = 'wrap-model'
  s.config.autoMemory.model = 'daily-model'
  const out = await queue(s)
  await runQueued(s, out)
  assert.deepEqual(seen, ['daily-model'])
  assert.equal(s.db.prepare("SELECT count(*) AS n FROM nodes WHERE origin='auto-memory'").get().n, 1)
})

test('disposed 忙时排队的 run 不会被队列守护误标 session_disposed', async (t) => {
  const s = setup(t, { autoEnabled: true, llm: llmOf(EPISODE) })
  // 让启动对账定时器先跑完（默认 1.5s），否则它会按设计清空队列。
  await new Promise((resolve) => setTimeout(resolve, 1700))
  s.db.prepare(`INSERT INTO jobs (kind,state,attempts,payload,created_at,updated_at)
    VALUES ('wrap','running',1,'{}',?,?)`).run(Date.now() / 1000, Date.now() / 1000)
  const out = await queue(s)
  assert.equal(out.state, 'queued')
  // 队列守护 2s 一跳：disposed 会话已不在 capture 表里，但不得因此被清掉。
  await new Promise((resolve) => setTimeout(resolve, 2400))
  const run = getRun(s.db, out.runId)
  assert.equal(run.state, 'queued', `排队项被误清：${run.error}`)
})

test('摘要兜底：自动触发但模型没写 episode 时，用 summary 补 1 条日常记忆', async (t) => {
  const noEpisode = {
    summary: '排查 autoMemory 未生效：配置为 false，已开启并落盘',
    items: [{ kind: 'lesson', text: '配置开关改完必须点保存', evidence: '帮我评审一下这份合同文档', confidence: 0.9, tags: [] }],
  }
  const s = setup(t, { autoEnabled: true, llm: llmOf(noEpisode) })
  const out = await queue(s)
  const result = await runQueued(s, out)
  assert.equal(result.ingested, 2, JSON.stringify(result))
  const nodes = s.db.prepare("SELECT text,level,memory_type,source,origin FROM nodes WHERE origin='auto-memory'").all()
  assert.equal(nodes.length, 1)
  assert.match(nodes[0].text, /^\d{4}-\d{2}-\d{2} 排查 automemory/i)
  assert.equal(nodes[0].level, 'important')
  assert.equal(nodes[0].memory_type, 'episodic')
})

test('规则仍只 proposal：rules 目录字节不变、panel 待确认可见', async (t) => {
  const rulesDir = join(mkdtempSync(join(tmpdir(), 'whale-rules-')), 'rules')
  t.after(() => rmSync(rulesDir, { recursive: true, force: true }))
  const rulePayload = {
    summary: '规则候选',
    items: [{
      kind: 'rule', text: '以后所有评审必须先看付款条款', evidence: '以后所有评审必须先看付款条款',
      confidence: 0.9, tags: ['规则'],
    }],
  }
  // llm 在 setup 后按引用取：直接替换 s 的 getLlm 不可行，改用新 setup。
  const s2 = setup(t, { autoEnabled: true, llm: llmOf(rulePayload) })
  s2.config.rules.dir = rulesDir
  const ruleFiles = () => (existsSync(rulesDir) ? readdirSync(rulesDir).filter((name) => name.endsWith('.md')).sort() : [])
  const before = ruleFiles()
  const ruleMaterial = {
    turns: [
      { role: 'user', text: '以后所有评审必须先看付款条款。', turn: 1, seq: 1 },
      { role: 'assistant', text: '记下了，以后所有评审必须先看付款条款。', turn: 1, seq: 2 },
    ],
    seqTo: 2,
    chars: 40,
  }
  const out = await queue(s2, { material: ruleMaterial })
  const result = await runQueued(s2, out)
  assert.equal(result.ruleProposals, 1, JSON.stringify(result))
  const after = ruleFiles()
  assert.deepEqual(after, before, 'autoMemory 不得自动写规则仓')
})

test('显式收尾不产 episode：开关关时 episode 在蒸馏校验层被丢弃', async (t) => {
  const s = setup(t, { autoEnabled: false, llm: llmOf(EPISODE) })
  const out = await queue(s, { trigger: 'explicit' })
  assert.equal(out.ok, true, JSON.stringify(out))
  const result = await runQueued(s, out)
  assert.equal(result.skipped, 'no_items')
  const run = getRun(s.db, out.runId)
  assert.equal(run.state, 'skipped')
  assert.equal(s.db.prepare("SELECT count(*) AS n FROM nodes WHERE origin='auto-memory'").get().n, 0)
})

// ---- 并发/容量复审回归（2026-12-10 S8） ----

test('并发：同会话仍有排队项时收到不同材料 → session_queue_full 且不建幽灵 run', async (t) => {
  const s = setup(t, { autoEnabled: true, llm: llmOf(EPISODE) })
  const now = Date.now() / 1000
  // 另一个 wrap job 占住 pump，第一份材料只能停在内存队列（还没开跑）。
  s.db.prepare(`INSERT INTO jobs (kind,state,attempts,payload,created_at,updated_at)
    VALUES ('wrap','running',1,'{}',?,?)`).run(now, now)
  const first = await s.wrap.onTrigger({
    sessionId: 's-auto', trigger: 'manual', material: MATERIAL, identity: IDENT,
    header: { id: 's-auto', cwd: '/w' }, hash: 'hash-A', now,
  })
  assert.equal(first.ok, true)
  assert.equal(first.queued, true)

  const second = await s.wrap.onTrigger({
    sessionId: 's-auto', trigger: 'disposed', material: { ...MATERIAL, seqTo: 9 }, identity: IDENT,
    header: { id: 's-auto', cwd: '/w' }, hash: 'hash-B', now: now + 1,
  })
  assert.equal(second.ok, false, '被拒的触发不得假装已排队')
  assert.equal(second.reason, 'session_queue_full')
  const runs = s.db.prepare('SELECT id,material_hash,state FROM wrap_runs ORDER BY id').all()
  assert.equal(runs.length, 1, '不得为被拒材料插一条无 spool/job 的 run')
  assert.equal(runs[0].material_hash, 'hash-A')
  assert.deepEqual(readdirSync(join(s.dir, 'spool/session-wrap')), [`run-${first.runId}-hash-A.json`])
  assert.equal(s.wrap.status().lastSkip.reason, 'session_queue_full')
  // A 开跑后仍能正常落 episode；B 材料没有被吞，队列腾空后可再次排队。
  s.db.prepare("UPDATE jobs SET state='done' WHERE state='running'").run()
  s.wrap.pumpQueue()
  const aJob = s.keeper.jobs.find((item) => item.kind === 'wrap' && item.payload.runId === first.runId)
  assert.ok(aJob)
  await s.keeper.handlers.get('wrap')(aJob.payload, { jobId: aJob.id, log: () => {}, now: () => Date.now() / 1000 })
  const aRun = getRun(s.db, first.runId)
  assert.equal(aRun.state, 'skipped', '排队中的 A 必须能开跑并收敛（manual 不产 episode）')
  assert.equal(aRun.error, 'no_items')
  s.db.prepare("UPDATE jobs SET state='done' WHERE id=?").run(aJob.id)
  const retry = await s.wrap.onTrigger({
    sessionId: 's-auto', trigger: 'disposed', material: { ...MATERIAL, seqTo: 9 }, identity: IDENT,
    header: { id: 's-auto', cwd: '/w' }, hash: 'hash-B', now: now + 2,
  })
  assert.equal(retry.ok, true, 'A 完成后 B 材料必须还能再触发')
  assert.equal(retry.queued, true)
})

test('并发：队列满拒绝 → run 收为 failed/queue_rejected，不写 spool，lastSkip 可见', async (t) => {
  const s = setup(t, { autoEnabled: true, llm: llmOf(EPISODE), wrapOverrides: { maxQueued: 1 } })
  const now = Date.now() / 1000
  s.db.prepare(`INSERT INTO jobs (kind,state,attempts,payload,created_at,updated_at)
    VALUES ('wrap','running',1,'{}',?,?)`).run(now, now)
  const first = await s.wrap.onTrigger({
    sessionId: 's-one', trigger: 'manual', material: MATERIAL, identity: IDENT,
    header: { id: 's-one', cwd: '/w' }, hash: 'hash-1', now,
  })
  assert.equal(first.queued, true)
  const second = await s.wrap.onTrigger({
    sessionId: 's-two', trigger: 'manual', material: MATERIAL, identity: IDENT,
    header: { id: 's-two', cwd: '/w' }, hash: 'hash-2', now,
  })
  assert.equal(second.ok, false)
  assert.equal(second.reason, 'busy_queue_full')
  const rejected = s.db.prepare("SELECT id,state,error FROM wrap_runs WHERE session_id='s-two'").get()
  assert.ok(rejected, '被拒的 run 行必须存在（可判定失败，不是幽灵 queued）')
  assert.equal(rejected.state, 'failed')
  assert.equal(rejected.error, 'queue_rejected:busy_queue_full')
  assert.deepEqual(readdirSync(join(s.dir, 'spool/session-wrap')), [`run-${first.runId}-hash-1.json`], '被拒材料不得先落 spool')
  assert.equal(s.wrap.status().lastSkip.reason, 'busy_queue_full')
})

test('并发：自动触发撞队列满 → 同样收口 failed/queue_rejected，不写 spool', async (t) => {
  const s = setup(t, { autoEnabled: true, llm: llmOf(EPISODE), wrapOverrides: { maxQueued: 1 } })
  const now = Date.now() / 1000
  s.db.prepare(`INSERT INTO jobs (kind,state,attempts,payload,created_at,updated_at)
    VALUES ('wrap','running',1,'{}',?,?)`).run(now, now)
  await s.wrap.onTrigger({
    sessionId: 's-one', trigger: 'manual', material: MATERIAL, identity: IDENT,
    header: { id: 's-one', cwd: '/w' }, hash: 'hash-1', now,
  })
  const auto = await s.wrap.onTrigger({
    sessionId: 's-two', trigger: 'disposed', material: MATERIAL, identity: IDENT,
    header: { id: 's-two', cwd: '/w' }, hash: 'hash-2', now,
  })
  assert.equal(auto.ok, false)
  assert.equal(auto.reason, 'busy_queue_full')
  const rejected = s.db.prepare("SELECT id,state,error FROM wrap_runs WHERE session_id='s-two'").get()
  assert.equal(rejected.state, 'failed')
  assert.equal(rejected.error, 'queue_rejected:busy_queue_full')
  assert.equal(existsSync(join(s.dir, 'spool/session-wrap', `run-${rejected.id}-hash-2.json`)), false, '自动触发也不得先写 spool')
})

test('并发：execute 抛预期外异常 → run 收口 failed（不停在 queued/running）', async (t) => {
  const s = setup(t, { autoEnabled: true, llm: llmOf(EPISODE) })
  const now = Date.now() / 1000
  const out = await s.wrap.onTrigger({
    sessionId: 's-auto', trigger: 'disposed', material: MATERIAL, identity: IDENT,
    header: { id: 's-auto', cwd: '/w' }, hash: 'hash-E', now,
  })
  assert.equal(out.ok, true)
  const job = s.keeper.jobs.filter((item) => item.kind === 'wrap' && item.payload.runId === out.runId).at(-1)
  assert.ok(job)
  // 让 execute 在读配置时抛错（发生在 markRunAttempt 之前，run 仍是 queued）。
  const realWrap = s.config.wrap
  Object.defineProperty(s.config, 'wrap', {
    configurable: true,
    get() { throw new Error('boom_cfg') },
  })
  await assert.rejects(
    () => s.keeper.handlers.get('wrap')(job.payload, { jobId: job.id, log: () => {}, now: () => Date.now() / 1000 }),
    /boom_cfg/,
  )
  Object.defineProperty(s.config, 'wrap', { configurable: true, writable: true, value: realWrap })
  const run = getRun(s.db, out.runId)
  assert.equal(run.state, 'failed', '预期外异常不得把 run 留在 queued/running')
  assert.match(run.error, /^exception:boom_cfg/)
})
test('并发：队列满时手动重试 skipped 行 → 保留终态原因/attempts（不 reset 改写）', async (t) => {
  const s = setup(t, { autoEnabled: true, llm: llmOf(EPISODE), wrapOverrides: { maxQueued: 1 } })
  const now = Date.now() / 1000
  s.db.prepare(`INSERT INTO wrap_runs (session_id,material_hash,state,trigger,user_id,role_id,workspace,
    attempts,error,created_at,updated_at) VALUES ('s-term','h-term','skipped','idle','u1','','/w',1,'no_model',?,?)`)
    .run(now, now)
  s.db.prepare(`INSERT INTO jobs (kind,state,attempts,payload,created_at,updated_at)
    VALUES ('wrap','running',1,'{}',?,?)`).run(now, now)
  const other = await s.wrap.onTrigger({
    sessionId: 's-other', trigger: 'manual', material: MATERIAL, identity: IDENT,
    header: { id: 's-other', cwd: '/w' }, hash: 'h-other', now,
  })
  assert.equal(other.queued, true)
  const retry = await s.wrap.onTrigger({
    sessionId: 's-term', trigger: 'manual', material: { ...MATERIAL, seqTo: 7 }, identity: IDENT,
    header: { id: 's-term', cwd: '/w' }, hash: 'h-term', now,
  })
  assert.equal(retry.ok, false)
  assert.equal(retry.reason, 'busy_queue_full')
  const row = s.db.prepare("SELECT state,error,attempts FROM wrap_runs WHERE session_id='s-term'").get()
  assert.deepEqual({ ...row }, { state: 'skipped', error: 'no_model', attempts: 1 }, '终态证据不得被容量拒绝改写')
})
