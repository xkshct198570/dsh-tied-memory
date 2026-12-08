/**
 * 职责：hybrid outbox 失败不得静默（B8）——计数读失败返回 null（不是 0）、
 * flush ok:false 进 stats.last_outbox_error、watchdog 在 claim=0 时也打日志（节流）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { HybridBackend, installOutboxWatchdog } from '../../src/core/hybrid.js'

test('B8 outbox 统计读失败：字段 null + error，不伪装成全 0', () => {
  const local = {
    withDb() { throw new Error('no such table: sync_outbox') },
    ready: true,
    stats: async () => ({ totals: {}, health: {} }),
  }
  const backend = new HybridBackend({ local, log: () => {} })
  const box = backend.outbox
  assert.equal(box.queued, null)
  assert.equal(box.running, null)
  assert.equal(box.failed, null)
  assert.match(String(box.error), /sync_outbox/)
})

test('B8 flush ok:false 进 stats.health.sync.last_outbox_error（http 未配置也可见）', async () => {
  const local = {
    withDb: (fn) => fn({ prepare: () => ({ get: () => ({ n: 0, t: null }) }) }),
    ready: true,
    stats: async () => ({ totals: {}, health: {} }),
  }
  const backend = new HybridBackend({ local, http: null, log: () => {} })
  const out = await backend.flushOutbox()
  assert.equal(out.ok, false)
  assert.equal(out.error, 'http_not_configured')
  const st = await backend.stats()
  assert.equal(st.health.sync.last_outbox_error, 'http_not_configured')
  assert.ok(st.health.sync.last_outbox_error_at > 0)
})

test('B8 watchdog：claim=0 的失败也打日志；同错误节流', async (t) => {
  const logs = []
  let calls = 0
  const backend = {
    flushOutbox: async () => { calls += 1; return { ok: false, error: 'http_not_configured', claimed: 0, done: 0, retry: 0, conflict: 0, failed: 0, errors: [] } },
  }
  const ctx = { effect(fn) { return fn() } }
  const wd = installOutboxWatchdog({ backend, ctx, log: (line) => logs.push(String(line)), intervalMs: 10 })
  t.after(() => wd.dispose())
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.ok(calls >= 2, 'watchdog 必须按周期运行')
  const failed = logs.filter((line) => line.includes('outbox flush failed: http_not_configured'))
  assert.equal(failed.length, 1, '同一错误在节流窗口内只打一条，但必须打出来')
})
