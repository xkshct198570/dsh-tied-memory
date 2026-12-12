/**
 * W-01 收尾卡用量：有 tokens 显示四段数字；无 tokens 显示 `—（未上报）` 而不是 0。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_CONFIG, loadSlots, treeText } from './render-harness.mjs'

function wrapStatus(tokens) {
  return {
    ok: true, supported: true, enabled: true, runsToday: 1, maxRunsPerDay: 6, jobs: 0,
    auto: { enabled: false, idleMinutes: 10, acknowledged: false },
    latest: {
      id: 7, state: 'done', trigger: 'explicit', phase: 'done', attempts: 1,
      createdAt: 1763900000, updatedAt: 1763900060,
      candidates: 2, ruleProposals: 1, openLoops: 0,
      switchReady: { ready: true, blockers: [], warnings: [] }, error: '', reportAvailable: false,
      tokens,
    },
    recent: [], spool: { files: 0, bytes: 0 }, lastSkip: null, lastManual: null, capture: null,
  }
}

/** t 桩把插值参数序列化进文本：断言数字真的传到了文案，而不是只渲染了键名。 */
const tWithVars = (key, vars) => (vars && typeof vars === 'object' ? key + JSON.stringify(vars) : key)

async function render(status) {
  const h = loadSlots({ panel: { ...DEFAULT_CONFIG.panel, tab: 'overview' } }, { wrapStatus: status })
  const tree = await h.mount(h.slots.main, { t: tWithVars, locale: 'zh' })
  return treeText(tree)
}

test('W-01 收尾卡：有 usage 渲染输入/输出/缓存/合计', async () => {
  const text = await render(wrapStatus({ in: 1234, out: 56, cacheRead: 8000, cacheWrite: 0, total: 9290 }))
  assert.match(text, /overview\.wrapUsage/)
  assert.match(text, /"in":"1,?234"/)
  assert.match(text, /"cache":"8,?000"/)
  assert.match(text, /"total":"9,?290"/)
  assert.ok(!text.includes('overview.wrapUsageUnknown'), '有 usage 不得显示未知')
})

test('W-01 收尾卡：无 usage 显示未上报，不出现 0 当结果', async () => {
  const text = await render(wrapStatus(null))
  assert.match(text, /overview\.wrapUsageUnknown/)
})
