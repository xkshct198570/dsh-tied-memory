/**
 * `GET /inject/status` 契约：空态稳定、字段齐全、四段合计、会话过滤、405、远端不给。
 *
 * 为什么锁空态与会话过滤：面板把它当"最近一次注入"直接展示；一旦 500 或拿别的会话数字，
 * 厂长看到的就是假的"本轮用量"。空态必须是 200 + at:null，而不是错误。
 */
import { test, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { createRoutes } from '../../src/host/routes.js'
import { REMOTE_READ_DENY_GET } from '../../src/host/routes/router.js'
import {
  recordNoticeInjection, recordProfileInjection, recordRecallInjection, recordRulesInjection,
  resetInjectionStats,
} from '../../src/host/inject-stats.js'

const config = {
  identity: { mode: 'fixed', userId: 'u1', roleId: '', workspace: '' },
  panel: { allowRemote: false },
  recall: { enabled: true, maxHits: 5, timeoutMs: 1000 },
}
const identityState = {}
const backend = { async stats() { return { totals: {} } } }
let server
let base

before(async () => {
  const handler = createRoutes({ config, backend, identityState })
  server = http.createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${server.address().port}`
})
after(async () => { await new Promise((resolve) => server.close(resolve)) })
afterEach(() => {
  resetInjectionStats()
  identityState.lastRecall = null
})

test('空态：没有最近会话/没有记录 → 200 + at:null，不得 500', async () => {
  const res = await fetch(`${base}/whale-memory/api/inject/status`)
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.equal(body.ok, true)
  assert.equal(body.at, null)
  assert.equal(body.totalChars, 0)
  assert.deepEqual(body.keys, [])
  assert.deepEqual(body.skipped, [])
})

test('有数据：四段字段齐全，totalChars = 四段之和，回传 turn/step', async () => {
  identityState.lastRecall = { sessionId: 's1', workspace: '/work' }
  const ref = { sessionId: 's1', turn: 2, step: 3 }
  recordRulesInjection(ref, { chars: 100, keys: ['rule-a'], skipped: [{ key: 'rule-b', chars: 9 }], mode: 'scope', cached: true })
  recordRecallInjection(ref, { chars: 200, hits: 2 })
  recordProfileInjection(ref, 300)
  recordNoticeInjection(ref, 40)
  const res = await fetch(`${base}/whale-memory/api/inject/status`)
  const body = await res.json()
  assert.equal(res.status, 200)
  assert.equal(body.ok, true)
  assert.equal(typeof body.at, 'number')
  for (const key of ['rulesChars', 'recallChars', 'profileChars', 'noticeChars', 'totalChars', 'sessionId', 'turn', 'step', 'mode', 'cached', 'hits']) {
    assert.ok(Object.prototype.hasOwnProperty.call(body, key), `缺字段 ${key}`)
  }
  assert.equal(body.rulesChars, 100)
  assert.equal(body.recallChars, 200)
  assert.equal(body.profileChars, 300)
  assert.equal(body.noticeChars, 40)
  assert.equal(body.totalChars, 640)
  assert.equal(body.turn, 2)
  assert.equal(body.step, 3)
  assert.deepEqual(body.keys, ['rule-a'])
  assert.deepEqual(body.skipped, [{ key: 'rule-b', chars: 9 }])
  assert.equal(body.cached, true)
})

test('会话过滤：只回 lastRecall 会话；别的会话记录不得冒充本会话', async () => {
  identityState.lastRecall = { sessionId: 's1' }
  recordRulesInjection({ sessionId: 's2', turn: 1, step: 1 }, { chars: 999, mode: 'scope' })
  const res = await fetch(`${base}/whale-memory/api/inject/status`)
  const body = await res.json()
  assert.equal(body.at, null, '只有 s2 的记录时，s1 必须回空态')
  assert.equal(body.totalChars, 0)
})

test('方法：非 GET → 405', async () => {
  const res = await fetch(`${base}/whale-memory/api/inject/status`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
  assert.equal(res.status, 405)
})

test('远端：总账端点不在 allowRemote 白名单（含会话 id 与规则 key）', () => {
  assert.equal(REMOTE_READ_DENY_GET.has('/whale-memory/api/inject/status'), true)
})
