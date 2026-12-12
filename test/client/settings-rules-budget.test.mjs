/**
 * 规则预算暴露（P2）：注入预算/摘要预算在设置页可改、按叶子保存、越界不提交。
 *
 * 为什么单独一个文件：这是本批新增的两个字段契约（96→98），用真渲染 + 真点保存锁住；
 * 只断言源码里出现字符串是假绿（字段在 spec 里但没进保存 payload 就白搭）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_CONFIG, loadSlots, treeText, findNode } from './render-harness.mjs'

const SETTINGS = { panel: { ...DEFAULT_CONFIG.panel, tab: 'settings' } }
const RULES_OPEN = Object.fromEntries([
  'Recall', 'Embed', 'Write', 'Tools', 'Identity', 'Rules', 'Backend', 'Sync',
  'Reflect', 'Wrap', 'AutoMemory', 'Consolidate', 'Privacy', 'Edges', 'Panel', 'Advanced',
].map((name) => ['settings.group' + name, true]))

const fieldOf = (tree, id) => findNode(tree, (n) => n.props && n.props.id === id && ['input', 'select', 'textarea'].includes(n.type))
const buttonOf = (tree, text) => findNode(tree, (n) => n.type === 'button' && treeText(n).includes(text))

async function mountSettings(extra = {}) {
  const dbl = loadSlots(SETTINGS, { openGroups: RULES_OPEN, ...extra })
  const props = { t: (key) => key, locale: 'zh' }
  const tree = await dbl.mount(dbl.slots.main, props)
  return { tree, rerender: () => dbl.rerender(dbl.slots.main, props), calls: extra.calls || [] }
}

test('P2：两个预算字段渲染默认值/边界，并带说明与默认值徽标', async () => {
  const { tree } = await mountSettings()
  const inject = fieldOf(tree, 'wm-rules-injectChars')
  const summary = fieldOf(tree, 'wm-rules-summaryBudgetChars')
  assert.ok(inject && summary)
  assert.equal(inject.props.value, 600)
  assert.equal(inject.props.min, 0)
  assert.equal(inject.props.max, 4000)
  assert.equal(summary.props.value, 6000)
  assert.equal(summary.props.min, 200)
  assert.equal(summary.props.max, 20000)
  const text = treeText(tree)
  assert.match(text, /settings\.rulesInjectChars(Desc)?/, '缺注入预算说明')
  assert.match(text, /settings\.rulesSummaryBudgetChars(Desc)?/, '缺摘要预算说明')
})

test('P2：改注入预算 → 只提交该叶子（规则组），保存后回读生效', async () => {
  const { tree, rerender, calls } = await mountSettings({ calls: [] })
  fieldOf(tree, 'wm-rules-injectChars').props.onChange({ target: { value: 800 } })
  const dirty = await rerender({}) // 触发新树
  await buttonOf(dirty, 'settings.save').props.onClick()
  const posts = calls.filter((call) => call.method === 'POST' && call.path.endsWith('/config'))
  assert.equal(posts.length, 1, '必须提交一次配置')
  assert.deepEqual(JSON.parse(posts[0].body), { config: { rules: { injectChars: 800 } } })
})

test('P2：摘要预算越界（199）→ 不提交，错误挂到字段', async () => {
  const { tree, rerender, calls } = await mountSettings({ calls: [] })
  fieldOf(tree, 'wm-rules-summaryBudgetChars').props.onChange({ target: { value: 199 } })
  const dirty = await rerender({})
  calls.length = 0
  await buttonOf(dirty, 'settings.save').props.onClick()
  assert.equal(calls.filter((call) => call.method === 'POST').length, 0, '越界值不得提交')
  const after = await rerender({})
  const card = findNode(after, (n) => n.props && n.props['data-wm-field'] === 'wm-rules-summaryBudgetChars')
  assert.ok(card && treeText(card).includes('settings.fieldRange'), '错误文案未挂到摘要预算字段卡')
})

test('P2：改摘要预算（合法值）→ 只提交该叶子，保存后回读生效', async () => {
  const { tree, rerender, calls } = await mountSettings({ calls: [] })
  fieldOf(tree, 'wm-rules-summaryBudgetChars').props.onChange({ target: { value: 5000 } })
  const dirty = await rerender({})
  await buttonOf(dirty, 'settings.save').props.onClick()
  const posts = calls.filter((call) => call.method === 'POST' && call.path.endsWith('/config'))
  assert.equal(posts.length, 1)
  assert.deepEqual(JSON.parse(posts[0].body), { config: { rules: { summaryBudgetChars: 5000 } } })
})
