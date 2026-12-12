/**
 * W-03 启动补偿 kick 单测：只验证装配契约（调用一次、上限、dispose、失败 fail-open）。
 *
 * 真宿主续跑时间由 test/integration/startup-kick.test.mjs 判；本文件不连 DB。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { installStartupKick } from '../../src/host/startup-kick.js'

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test('installStartupKick：延迟后 drain 一次，参数 max 有界', async () => {
  const calls = []
  const logs = []
  installStartupKick(null, {
    keeper: { drain: async (opts) => { calls.push(opts); return { ran: ['wrap'], failed: 0 } } },
    log: (line) => logs.push(line),
    delayMs: 5,
    max: 3,
  })
  await wait(30)
  assert.equal(calls.length, 1, '必须只 kick 一次')
  assert.deepEqual(calls[0], { max: 3 })
  assert.ok(logs.some((line) => line.includes('startup keeper kick ran=1')), `必须有 kick 日志：${JSON.stringify(logs)}`)
})

test('installStartupKick：dispose 后不再 drain', async () => {
  const calls = []
  const got = installStartupKick(null, {
    keeper: { drain: async () => { calls.push(1); return { ran: [] } } },
    delayMs: 20,
  })
  got.dispose()
  await wait(40)
  assert.equal(calls.length, 0, 'dispose 后 timer 必须被取消')
})

test('installStartupKick：drain 同步抛错不冒泡且日志可见', async () => {
  const logs = []
  installStartupKick(null, {
    keeper: { drain: () => { throw new Error('boom') } },
    log: (line) => logs.push(line),
    delayMs: 1,
  })
  await wait(20)
  assert.ok(logs.some((line) => line.includes('startup keeper kick fail-open') && line.includes('boom')), JSON.stringify(logs))
})

test('installStartupKick：drain 异步 reject 不产生 unhandledRejection', async () => {
  const logs = []
  installStartupKick(null, {
    keeper: { drain: async () => { throw new Error('async-boom') } },
    log: (line) => logs.push(line),
    delayMs: 1,
  })
  await wait(20)
  assert.ok(logs.some((line) => line.includes('fail-open') && line.includes('async-boom')), JSON.stringify(logs))
})

test('installStartupKick：无 drain 能力时静默返回（http 后端/只读 store 不炸）', () => {
  const got = installStartupKick(null, { keeper: {} })
  assert.equal(typeof got.dispose, 'function')
  got.dispose()
})
