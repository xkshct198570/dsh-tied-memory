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
