/**
 * 注入总账纯函数契约：四段覆盖写、合计、会话过滤、有界淘汰、快照副本。
 *
 * 为什么锁这些：面板/路由/health 都读同一份槽；任何"累加而不是覆盖""返回内部引用"
 * 的退化都会让总账与注入块对不上，而且不会抛错——只会静默显示错数字。
 */
import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import {
  lastInjection,
  recordNoticeInjection,
  recordProfileInjection,
  recordRecallInjection,
  recordRulesInjection,
  resetInjectionStats,
  stepRef,
} from '../../src/host/inject-stats.js'

afterEach(() => resetInjectionStats())

test('四段合计：规则/召回/画像/提示各记一段，totalChars 在读取时求和', () => {
  const ref = stepRef({ sessionId: 's1', turn: 1, step: 2 })
  recordRulesInjection(ref, { chars: 100, keys: ['rule-a'], mode: 'scope', cached: false })
  recordRecallInjection(ref, { chars: 200, hits: 3 })
  recordProfileInjection(ref, 300)
  recordNoticeInjection(ref, 40)
  const got = lastInjection({ sessionId: 's1' })
  assert.ok(got)
  assert.deepEqual(
    [got.rulesChars, got.recallChars, got.profileChars, got.noticeChars, got.totalChars],
    [100, 200, 300, 40, 640],
  )
  assert.equal(got.turn, 1)
  assert.equal(got.step, 2)
  assert.deepEqual(got.keys, ['rule-a'])
  assert.equal(got.mode, 'scope')
  assert.equal(got.hits, 3)
})

test('同一段重复记录是覆盖而不是累加（每步只记本步事实）', () => {
  const ref = stepRef({ sessionId: 's1', turn: 1, step: 1 })
  recordRulesInjection(ref, { chars: 50, keys: ['a'], mode: 'scope' })
  recordRulesInjection(ref, { chars: 70, keys: ['b'], mode: 'scope' })
  recordRecallInjection(ref, { chars: 10, hits: 1 })
  recordRecallInjection(ref, { chars: 12, hits: 2 })
  const got = lastInjection({ sessionId: 's1' })
  assert.equal(got.rulesChars, 70)
  assert.equal(got.recallChars, 12)
  assert.equal(got.totalChars, 82)
  assert.deepEqual(got.keys, ['b'])
})

test('缺省段记 0：只记规则时其余三段为 0，不得 NaN', () => {
  recordRulesInjection({ sessionId: 's2', turn: 3, step: 1 }, { chars: 9, mode: 'global', cached: true })
  const got = lastInjection({ sessionId: 's2' })
  assert.equal(got.rulesChars, 9)
  assert.equal(got.recallChars, 0)
  assert.equal(got.profileChars, 0)
  assert.equal(got.noticeChars, 0)
  assert.equal(got.totalChars, 9)
  assert.equal(got.cached, true)
})

test('会话过滤：面板只拿本会话最近一步，不借别的会话数字', () => {
  recordRecallInjection({ sessionId: 'other', turn: 1, step: 1 }, { chars: 999, hits: 9 })
  const mine = { sessionId: 'mine', turn: 1, step: 1 }
  recordRulesInjection(mine, { chars: 30, mode: 'scope' })
  const got = lastInjection({ sessionId: 'mine' })
  assert.equal(got.rulesChars, 30, '必须忽略 other 会话的更大数字')
  assert.equal(got.recallChars, 0)
  assert.equal(lastInjection({ sessionId: 'missing' }), null)
})

test('快照是副本：改返回值的数组不影响槽内事实', () => {
  recordRulesInjection({ sessionId: 's3', turn: 1, step: 1 }, { chars: 5, keys: ['k'], skipped: [{ key: 'x', chars: 1 }], mode: 'scope' })
  const first = lastInjection({ sessionId: 's3' })
  first.keys.push('hacked')
  first.skipped.push({ key: 'hacked', chars: 0 })
  first.rulesChars = 999
  const second = lastInjection({ sessionId: 's3' })
  assert.deepEqual(second.keys, ['k'])
  assert.deepEqual(second.skipped, [{ key: 'x', chars: 1 }])
  assert.equal(second.rulesChars, 5)
})

test('有界槽：最老一步被淘汰（A 会话只一步，随后 64 步撑满容量后 A 不可见）', () => {
  recordRecallInjection({ sessionId: 'oldest', turn: 1, step: 1 }, { chars: 1, hits: 1 })
  for (let i = 0; i < 64; i += 1) {
    recordRecallInjection({ sessionId: 'fresh', turn: 1, step: i + 1 }, { chars: 2, hits: 0 })
  }
  assert.equal(lastInjection({ sessionId: 'oldest' }), null, '容量 64：第 65 步写入时最老一步必须被淘汰')
  assert.equal(lastInjection({ sessionId: 'fresh' }).step, 64)
})

test('有界槽按最近写入淘汰：同一步后续记录刷新位置，不先淘汰正在更新的步', () => {
  const live = { sessionId: 'live', turn: 1, step: 1 }
  recordRulesInjection(live, { chars: 5, mode: 'scope' })
  for (let i = 0; i < 63; i += 1) {
    recordRecallInjection({ sessionId: 'fresh', turn: 1, step: i + 1 }, { chars: 2, hits: 0 })
  }
  // hook 建槽后 profile 再补记同一步：A 必须挪到队尾（最近写入）。
  recordProfileInjection(live, 7)
  recordRecallInjection({ sessionId: 'overflow', turn: 1, step: 1 }, { chars: 2, hits: 0 })
  const kept = lastInjection({ sessionId: 'live' })
  assert.ok(kept, '正在更新的步不得先被淘汰')
  assert.equal(kept.profileChars, 7)
})

test('未知/空引用落匿名槽；reset 清空', () => {
  recordRulesInjection(null, { chars: 3, mode: 'none' })
  const anon = lastInjection()
  assert.equal(anon.sessionId, '')
  assert.equal(anon.rulesChars, 3)
  resetInjectionStats()
  assert.equal(lastInjection(), null)
})
