/**
 * W-03 真宿主续跑：种一条崩溃残留的 running consolidate job，装载插件后 ≤10s 必须跑完。
 *
 * 判据来自 W-03：重启后不再等 keeper 10 分钟 tick。这里用默认 handler（不调模型、不联网）
 * 证明启动补偿真的执行了到期 job，而不是只在日志里说 kick 了。
 */
import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { apply } from '../../index.js'
import { closeDb, openDb } from '../../src/core/db.js'

const noopDisposer = () => () => {}

function hostContext() {
  const ctx = new Context()
  ctx.provide('webServer', { register: () => noopDisposer() })
  ctx.provide('systemPrompt', {
    section: () => noopDisposer(),
    context: () => noopDisposer(),
  })
  return ctx
}

function configOf(home) {
  return {
    backend: { mode: 'local' },
    dataDir: home,
    identity: { mode: 'auto' },
    recall: { enabled: false },
    rules: { enabled: false, dir: join(home, 'rules') },
    consolidate: { enabled: false },
    wrap: { enabled: false },
  }
}

/** 读 jobs 状态；插件在同进程持有 WAL 写连接，读连接可见已提交行。 */
function jobState(home, id) {
  const db = openDb(home, { readOnly: true })
  try {
    return db.prepare('SELECT state, attempts, last_error FROM jobs WHERE id=?').get(id) || null
  } finally {
    closeDb(db)
  }
}

test('W-03：重启后崩溃残留 running job 在 10s 内续跑到 done', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'whale-kick-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  mock.method(console, 'log', () => {})

  // 造“上个进程死时 running”的 job；openDb 会建 schema。
  const seed = openDb(home)
  const ts = Date.now() / 1000
  const info = seed.prepare("INSERT INTO jobs (kind,state,attempts,payload,created_at,updated_at) VALUES ('consolidate','running',1,'{}',?,?)")
    .run(ts, ts)
  const jobId = Number(info.lastInsertRowid)
  closeDb(seed)
  assert.equal(jobState(home, jobId)?.state, 'running')

  const ctx = hostContext()
  apply(ctx, configOf(home))

  // 等待续跑：上限 10s，每 100ms 读一次。
  const startedAt = Date.now()
  let state = 'running'
  while (Date.now() - startedAt < 10_000) {
    state = String(jobState(home, jobId)?.state || 'missing')
    if (state === 'done') break
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  const elapsed = Date.now() - startedAt
  assert.equal(state, 'done', `running job 必须在 10s 内续跑到 done（实际 ${state} / ${elapsed}ms）`)
  assert.ok(elapsed <= 10_000, `续跑耗时 ${elapsed}ms 超过 10s`)
})
