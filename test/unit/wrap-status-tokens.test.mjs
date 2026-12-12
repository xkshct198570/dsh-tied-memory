/**
 * W-01 `/wrap/status` 投影：latest.tokens 有值/无值两态，且 recent[] 同口径。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildWrapStatus } from '../../src/host/session-wrap/status.js'

const base = {
  supported: true, enabled: true, maxRunsPerDay: 6, jobs: 0, rows: [], spool: { files: 0, bytes: 0 },
  capture: null, queue: { size: () => 0, head: () => null }, runsToday: 0,
}

test('latest.tokens：有 usage 给四段与合计；无 usage 为 null', () => {
  const withUsage = buildWrapStatus({
    ...base,
    latest: {
      id: 1, state: 'done', phase: 'done', trigger: 'manual', attempts: 1,
      created_at: 1, updated_at: 2, candidates: 0, rule_proposals: 0, open_loops: 0,
      tokens_in: 100, tokens_out: 20, tokens_cache_read: 7, tokens_cache_write: 3,
    },
  })
  assert.deepEqual(withUsage.latest.tokens, { in: 100, out: 20, cacheRead: 7, cacheWrite: 3, total: 130 })

  const without = buildWrapStatus({
    ...base,
    latest: {
      id: 2, state: 'done', phase: 'done', trigger: 'manual', attempts: 1,
      created_at: 1, updated_at: 2, candidates: 0, rule_proposals: 0, open_loops: 0,
    },
  })
  assert.equal(without.latest.tokens, null)
})
