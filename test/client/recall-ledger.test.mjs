/**
 * 召回页注入总账行（P1d）：数字只来自 `/inject/status`，四段/合计/预算/空态都要真渲染。
 *
 * 判据：渲染出的数字必须等于接口 payload（面板不重算口径）；接口不可用/空态只降级不白屏。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_CONFIG, loadSlots, treeText } from './render-harness.mjs'

/** t 桩：保留 key 并把参数摊平，数字/位置才能在树文本里断言（复用真实渲染分支）。 */
function tWithParams(key, params) {
  if (!params || typeof params !== 'object') return key
  const parts = Object.entries(params).map(([name, value]) => `${name}=${value}`).join(',')
  return `${key}(${parts})`
}

async function openRecall(extra) {
  const harness = loadSlots({ panel: { ...DEFAULT_CONFIG.panel, tab: 'recall' } }, extra)
  const tree = await harness.mount(harness.slots.main, { t: tWithParams, locale: 'zh' })
  return { ...harness, tree, text: treeText(tree) }
}

test('总账行：四段与合计按接口原值渲染（含 turn/step/预算）', async () => {
  const { text } = await openRecall({
    injectStatus: {
      ok: true,
      at: 1797107327126,
      sessionId: 's1',
      turn: 32,
      step: 1,
      rulesChars: 319,
      recallChars: 264,
      profileChars: 0,
      noticeChars: 0,
      totalChars: 583,
      keys: [],
      skipped: [],
      mode: 'scope',
      cached: false,
      hits: 1,
    },
  })
  assert.match(text, /recall\.injectLedger/)
  assert.match(text, /319/)
  assert.match(text, /264/)
  assert.match(text, /583/)
  assert.match(text, /recall\.injectLedgerBudget/)
  assert.match(text, /600/, '规则预算来自 rules.injectChars')
  assert.match(text, /1,500|1500/, '召回预算来自 recall.charBudget')
  assert.match(text, /recall\.injectLedgerMeta/)
  assert.match(text, /32/)
  assert.doesNotMatch(text, /recall\.injectLedgerEmpty/)
})

test('总账行：提示字数 >0 时补一句（提示单列，不混进规则）', async () => {
  const { text } = await openRecall({
    injectStatus: {
      ok: true, at: 1797107327126, sessionId: 's1', turn: 2, step: 1,
      rulesChars: 319, recallChars: 100, profileChars: 0, noticeChars: 45, totalChars: 464,
    },
  })
  assert.match(text, /recall\.injectLedgerNotice/)
  assert.match(text, /45/)
})

test('空态：at=null 显示"本次会话还没有注入记录"，不得报错/白屏', async () => {
  const { text } = await openRecall({
    injectStatus: {
      ok: true, at: null, sessionId: 's1', turn: null, step: null,
      rulesChars: 0, recallChars: 0, profileChars: 0, noticeChars: 0, totalChars: 0,
    },
  })
  assert.match(text, /recall\.injectLedgerEmpty/)
  assert.doesNotMatch(text, /recall\.injectLedgerUnavailable/)
})

test('接口返回异常体：只降级（空态/不可用），召回页其他区块仍渲染', async () => {
  const { text } = await openRecall({ injectStatus: { ok: false, error: 'not_found' } })
  assert.ok(
    /recall\.injectLedger(Unavailable|Empty)/.test(text),
    `总账异常体必须降级成空态或不可用文案：${text.slice(0, 240)}`,
  )
  assert.match(text, /recall\.recent/, '召回页其他区块不得因总账失败而不渲染')
})
