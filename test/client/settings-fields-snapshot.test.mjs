/**
 * 设置页字段表征测试：重构（spec 驱动）前后必须逐项一致。
 *
 * 为什么先锁再改：95-settings-02.js 的 96 个字段现在由 96 段重复的 builder 调用堆出来，
 * 要拆成 `SETTINGS_FIELDS` spec（渲染/校验/搜索/恢复共读一份）。这类结构重写最怕“搬家丢字段/
 * 换错 label/丢了 placeholder 或 bounds”——肉眼比对不可靠，先用快照把旧行为钉死。
 *
 * 快照来源：`test/fixtures/settings-fields-baseline.json`，由同一份 double 实测生成。
 * 0.10.6 前是 16 组 / 96 字段；0.10.7 新增规则注入预算与摘要预算两项（96→98，见下）。
 *
 * 0.10.7 变更记录：新增 `wm-rules-injectChars`（rules.injectChars，0–4000，默认 600）与
 * `wm-rules-summaryBudgetChars`（rules.summaryBudgetChars，200–20000，默认 6000）。
 * 旧断言 `96` 失效的原因是它锁的是 0.10.5 重构前字段集，不含本批暴露的两个既有预算字段；
 * 字段契约其余 96 项逐项不变，所以只追加、不改旧项。
 * 判据：id/标签/值/禁用/占位/边界/步进/选项/描述关联/组内文案键顺序，逐项 deepEqual。
 * 允许的变化：只有“确实要改字段契约”时。改快照必须同时写清改哪条、为什么、旧断言为何失效。
 *
 * 注意：本文件只比对字段契约，不比对组顺序与折叠态（那是 settings-ia.test.mjs 的职责）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_CONFIG, loadSlots, treeText } from './render-harness.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const BASELINE = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures/settings-fields-baseline.json'), 'utf8'))

/** 元信息徽标文案：不属于字段契约（本批刻意降噪，见施工计划 §1.3 A7）。 */
const META_KEYS = new Set([
  'settings.defaultValue', 'settings.defaultOn', 'settings.defaultOff', 'settings.defaultEmpty',
  'settings.badgeGeneral', 'settings.badgeLocal', 'settings.badgeNeedsConfig', 'settings.recommend',
  'settings.effectInstant', 'settings.effectReload', 'settings.effectDaily', 'settings.depUnmet',
])
/** 新 UI 外壳文案（已改/恢复默认/匹配数/搜索）：不是字段说明，不进快照。 */
const CHROME_KEYS = new Set([
  'settings.changed', 'settings.resetField', 'settings.changedCount', 'settings.matchCount',
  'settings.groupSummary', 'settings.searchPlaceholder', 'settings.searchLabel', 'settings.searchClear',
  'settings.searchEmpty',
])

/** 找某组的折叠内容区（GroupCard 渲染的 div，id 由 titleKey 拼出）。 */
function findGroupBody(tree, titleKey) {
  let hit = null
  walk(tree, (n) => { if (!hit && n.props && n.props.id === 'settings-group-' + titleKey + '-body') hit = n })
  return hit
}

function walk(node, fn) {
  if (!node || node === false) return
  if (Array.isArray(node)) { node.forEach((n) => walk(n, fn)); return }
  fn(node)
  if (node.children) node.children.forEach((n) => walk(n, fn))
}

/** 从组卡内容区抽字段契约（与快照生成器同口径）。 */
function collectFields(body) {
  const out = []
  walk(body, (n) => {
    if (!n.type || !['input', 'select', 'textarea'].includes(n.type)) return
    const id = String(n.props.id || '')
    if (!id.startsWith('wm-')) return
    const options = n.type === 'select'
      ? (n.children || []).filter((c) => c && c.type === 'option').map((c) => ({ value: c.props.value, text: treeText(c) }))
      : undefined
    out.push({
      id,
      tag: n.type,
      type: n.props.type || '',
      value: n.props.type === 'checkbox' ? Boolean(n.props.checked) : n.props.value,
      disabled: n.props.disabled === true,
      placeholder: n.props.placeholder || '',
      min: n.props.min === undefined ? null : n.props.min,
      max: n.props.max === undefined ? null : n.props.max,
      step: n.props.step === undefined ? null : n.props.step,
      describedBy: n.props['aria-describedby'] || null,
      ...(options ? { options } : {}),
    })
  })
  return out
}

/** 文本叶子（DOM 顺序）：treeText 会把所有叶子直接拼成一串，定位不到“哪条是 label”。 */
function textLeaves(node, out = []) {
  if (node === null || node === undefined || node === false) return out
  if (Array.isArray(node)) { node.forEach((n) => textLeaves(n, out)); return out }
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out }
  if (node.text !== undefined) { out.push(String(node.text)); return out }
  for (const child of node.children || []) textLeaves(child, out)
  return out
}

/** 组内文案键顺序（label/desc/note），用来锁“字段说明没被搬家丢掉”。 */
function collectCopyKeys(body) {
  return textLeaves(body)
    .map((s) => s.trim())
    .filter((s) => /^[a-z][A-Za-z0-9]*\.[A-Za-z0-9][A-Za-z0-9.]*$/.test(s))
    .filter((s) => !META_KEYS.has(s) && !CHROME_KEYS.has(s))
}

test('设置页字段契约：16 组 98 字段与快照逐项一致（含标签/边界/选项/说明）', async () => {
  const openGroups = Object.fromEntries(BASELINE.groups.map((group) => [group.key, true]))
  const { slots, mount } = loadSlots(
    { panel: { ...DEFAULT_CONFIG.panel, tab: 'settings' } },
    { openGroups },
  )
  const tree = await mount(slots.main, { t: (key) => key, locale: 'zh' })

  const seen = []
  for (const expected of BASELINE.groups) {
    const body = findGroupBody(tree, expected.key)
    assert.ok(body, `${expected.key} 的组内容区不见了（id=settings-group-${expected.key}-body）`)
    const fields = collectFields(body)
    assert.deepEqual(fields, expected.fields, `${expected.key} 字段契约漂移（id/值/边界/选项/禁用/占位）`)
    assert.deepEqual(collectCopyKeys(body), expected.copyKeys, `${expected.key} 组内文案键顺序漂移（说明/备注丢了或换了）`)
    seen.push(...fields.map((f) => f.id))
  }
  assert.equal(seen.length, 98, '字段总数必须是 98（0.10.7 起含两个预算字段；增删必须改快照并写理由）')
  assert.equal(new Set(seen).size, 98, '字段 id 重复（同一个 id 渲染了两张卡）')
})
