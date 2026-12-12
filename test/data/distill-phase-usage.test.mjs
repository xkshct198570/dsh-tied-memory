/**
 * W-01 真链路：distillPhase 调模型后必须把 usage 记到本 run（含坏 JSON 重试两次累加），
 * finalize 不得覆盖 token 列。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb, closeDb } from '../../src/core/db.js'
import { createRun, getRun, runTokens, updateRun } from '../../src/core/wrap-runs.js'
import { distillPhase } from '../../src/host/session-wrap/distill.js'

function fresh(t) {
  const dir = mkdtempSync(join(tmpdir(), 'whale-distill-'))
  const db = openDb(dir)
  const run = createRun(db, { sessionId: 's1', materialHash: 'h1', trigger: 'manual', now: 1 }).run
  t.after(() => { closeDb(db); rmSync(dir, { recursive: true, force: true }) })
  return { db, run }
}

function cfg() {
  return {
    provider: '', model: '', maxItems: 8, maxMaterialChars: 12000, timeoutMs: 1000,
    autoMemory: { enabled: false, maxPerRun: 0 }, today: '2026-12-13',
  }
}

function spool() {
  return { trigger: 'manual', identity: {}, material: { turns: [{ role: 'user', text: '端口改成 4090，记一下' }] } }
}

const llmOf = (outputs) => ({
  stream: async function* () {
    const item = outputs.shift()
    if (item.bad) {
      yield { type: 'text-delta', text: 'not json' }
      yield { type: 'usage', usage: { inputTokens: 7, outputTokens: 2 } }
      return
    }
    yield { type: 'text-delta', text: JSON.stringify(item.body) }
    yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } }
  },
})

test('distillPhase：一次成功调用记一次 usage；finalize 不覆盖 token', async (t) => {
  const { db, run } = fresh(t)
  const got = await distillPhase({
    runId: run.id, run, spool: spool(), spoolPath: '/tmp/x', cfg: cfg(),
    withDb: (fn) => fn(db),
    getLlm: () => llmOf([{ body: { summary: '端口 4090', items: [{ kind: 'lesson', text: '端口改为 4090 并记录', evidence: '端口改成 4090', confidence: 0.9, tags: [] }] } }]),
    getSelection: () => ({ provider: 'p', model: 'm' }),
    finalize: (runId, state, patch) => updateRun(db, runId, { state, ...patch, phase: 'distilled' }),
    log: () => {},
  })
  assert.equal(got.distilled.summary, '端口 4090')
  assert.equal(got.distilled.items.length, 1)
  assert.deepEqual(runTokens(getRun(db, run.id)), { in: 10, out: 5, cacheRead: null, cacheWrite: null, total: 15 })
})

test('distillPhase：坏 JSON 重试两次，usage 累加', async (t) => {
  const { db, run } = fresh(t)
  await distillPhase({
    runId: run.id, run, spool: spool(), spoolPath: '/tmp/x', cfg: cfg(),
    withDb: (fn) => fn(db),
    getLlm: () => llmOf([
      { bad: true },
      { body: { summary: '重试成功', items: [{ kind: 'lesson', text: '端口改为 4090 并记录', evidence: '端口改成 4090', confidence: 0.9, tags: [] }] } },
    ]),
    getSelection: () => ({ provider: 'p', model: 'm' }),
    finalize: (runId, state, patch) => updateRun(db, runId, { state, ...patch, phase: 'distilled' }),
    log: () => {},
  })
  assert.deepEqual(runTokens(getRun(db, run.id)), { in: 17, out: 7, cacheRead: null, cacheWrite: null, total: 24 })
})
