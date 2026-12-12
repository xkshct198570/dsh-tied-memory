/**
 * W-01 采集端：collectModelText 必须收 `chunk.type==='usage'`，且未上报时为 null。
 * 真机契约：DSH 0.2.2-rc.5 在 finish 前发 usage，字段 inputTokens/outputTokens/cache*。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { collectModelText } from '../../src/host/session-wrap/distill.js'

const selection = { provider: 'p-test', model: 'm-test' }

test('collectModelText：收到 usage 并归一（缓存列分开）', async () => {
  const llm = {
    stream: async function* () {
      yield { type: 'text-delta', text: '{"items":[]}' }
      yield { type: 'usage', usage: { inputTokens: 123, outputTokens: 45, cacheReadTokens: 900, cacheWriteTokens: 7 } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
  const got = await collectModelText(llm, selection, 'prompt')
  assert.equal(got.ok, true)
  assert.equal(got.text, '{"items":[]}')
  assert.deepEqual(got.usage, { in: 123, out: 45, cacheRead: 900, cacheWrite: 7 })
})

test('collectModelText：无 usage 时 usage=null（不造 0）', async () => {
  const llm = {
    stream: async function* () {
      yield { type: 'text-delta', text: 'x' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
  const got = await collectModelText(llm, selection, 'prompt')
  assert.equal(got.ok, true)
  assert.equal(got.usage, null)
})

test('collectModelText：usage 全空字段也归一为 null', async () => {
  const llm = {
    stream: async function* () {
      yield { type: 'usage', usage: {} }
      yield { type: 'text-delta', text: 'y' }
    },
  }
  const got = await collectModelText(llm, selection, 'prompt')
  assert.equal(got.usage, null)
})

test('collectModelText：模型调用失败不返回伪 usage', async () => {
  const llm = { stream: () => { throw new Error('boom') } }
  const got = await collectModelText(llm, selection, 'prompt')
  assert.equal(got.ok, false)
  assert.equal(got.usage, undefined)
})

test('W-01 链路：collectModelText 的归一 usage 能直接进 addRunUsage（不被二次归零）', async (t) => {
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { openDb, closeDb } = await import('../../src/core/db.js')
  const { addRunUsage, createRun, runTokens, getRun } = await import('../../src/core/wrap-runs.js')
  const dir = mkdtempSync(join(tmpdir(), 'whale-usage-chain-'))
  const db = openDb(dir)
  t.after(() => { closeDb(db); rmSync(dir, { recursive: true, force: true }) })
  const run = createRun(db, { sessionId: 's', materialHash: 'h', trigger: 'manual', now: 1 }).run
  const llm = {
    stream: async function* () {
      yield { type: 'text-delta', text: '{}' }
      yield { type: 'usage', usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 7 } }
    },
  }
  const got = await collectModelText(llm, selection, 'p')
  const saved = addRunUsage(db, run.id, got.usage)
  assert.equal(saved.ok, true, '归一的 usage 必须能被记账端接受')
  assert.deepEqual(runTokens(getRun(db, run.id)), { in: 100, out: 20, cacheRead: 7, cacheWrite: null, total: 127 })
})
