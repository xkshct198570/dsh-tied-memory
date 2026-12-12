/**
 * 设置页信息架构行为用例（S2）：默认收起+摘要、三档顺序、搜索、组索引、脏标记、
 * 放弃改动、字段错误定位、危险项二次确认、保存不切页签。
 *
 * 为什么用渲染树而不是源码字符串：这些结论都是“用户看到什么/点了发生什么”，
 * 只有把 SettingsTab 真渲染一次、真点按钮、真读 props 才能锁住（铁律 4：禁止只测字符串）。
 * 双件边界：无 DOM/无浏览器像素，交互通过组件 props.onChange/onClick 驱动（与旧用例同口径）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_CONFIG, loadSlots, treeText, findNode, walkTree } from './render-harness.mjs'

const SETTINGS = { panel: { ...DEFAULT_CONFIG.panel, tab: 'settings' } }
const ALL_GROUPS = Object.fromEntries([
  'Recall', 'Embed', 'Write', 'Tools', 'Identity', 'Rules', 'Backend', 'Sync',
  'Reflect', 'Wrap', 'AutoMemory', 'Consolidate', 'Privacy', 'Edges', 'Panel', 'Advanced',
].map((name) => ['settings.group' + name, true]))

/** 按 id 找控件（input/select/textarea）。 */
const fieldOf = (tree, id) => findNode(tree, (n) => n.props && n.props.id === id && ['input', 'select', 'textarea'].includes(n.type))
/** 找文本匹配的按钮。 */
const buttonOf = (tree, text) => findNode(tree, (n) => n.type === 'button' && treeText(n).includes(text))
/** 组内容区是否存在（折叠态＝不存在）。 */
const groupBody = (tree, titleKey) => findNode(tree, (n) => n.props && n.props.id === 'settings-group-' + titleKey + '-body')
/** 挂载整个面板（设置页已在 tab=settings）：返回当前树 + 稳定的 rerender。 */
const mountSettings = async (config, extra = {}) => {
  // 交互类用例默认全展开（字段要能点到）；要验“收起态”的用例显式传 openGroups: {}。
  const dbl = loadSlots(config || SETTINGS, { openGroups: ALL_GROUPS, ...extra })
  const props = { t: (key) => key, locale: 'zh' }
  const tree = await dbl.mount(dbl.slots.main, props)
  return { tree, rerender: () => dbl.rerender(dbl.slots.main, props), calls: extra.calls || [] }
}

test('S2 默认全收起：16 组不渲染内容区，但收起态给出一行摘要', async () => {
  const { tree, rerender } = await mountSettings(SETTINGS, { openGroups: {} })
  for (const titleKey of Object.keys(ALL_GROUPS)) {
    assert.equal(groupBody(tree, titleKey), null, `${titleKey} 默认应收起（内容区不应存在）`)
  }
  const text = treeText(tree)
  for (const group of ['recall', 'write', 'wrap', 'autoMemory', 'embed', 'rules', 'reflect', 'consolidate',
    'identity', 'tools', 'edges', 'privacy', 'backend', 'sync', 'panel', 'advanced']) {
    assert.ok(text.includes('settings.summary.' + group), `收起态缺 ${group} 组摘要`)
  }
  // 摘要是参数化文案：t 双件返回键名，参数不进树；这里只锁“每组都有摘要行”和 recall 组的具体键。
  assert.ok(text.includes('settings.summary.recall'), '缺 recall 摘要键')
  // 展开后内容区出现（受控折叠）。
  const chip = buttonOf(tree, 'settings.groupRecall')
  chip.props.onClick()
  const next = await rerender()
  assert.ok(groupBody(next, 'settings.groupRecall'), '索引/展开后内容区未出现')
  assert.ok(fieldOf(next, 'wm-recall-maxHits'), '展开后字段未渲染')
})

test('S2 三档顺序：日常 → 进阶 → 系统，档位标题与组顺序都来自 SETTINGS_TIERS', async () => {
  const { tree } = await mountSettings(SETTINGS, { openGroups: {} })
  const text = treeText(tree)
  const daily = text.indexOf('settings.tierDaily')
  const advanced = text.indexOf('settings.tierAdvanced')
  const system = text.indexOf('settings.tierSystem')
  assert.ok(daily >= 0 && advanced > daily && system > advanced, '三档标题顺序错')
  // 组索引 chips 会先于档位把 16 个组名平铺一遍；顺序断言必须只看档位区块内部。
  const tiers = [
    ['settings.tierDaily', ['settings.groupRecall', 'settings.groupWrite', 'settings.groupWrap', 'settings.groupAutoMemory']],
    ['settings.tierAdvanced', ['settings.groupEmbed', 'settings.groupRules', 'settings.groupReflect', 'settings.groupConsolidate',
      'settings.groupIdentity', 'settings.groupTools', 'settings.groupEdges', 'settings.groupPrivacy']],
    ['settings.tierSystem', ['settings.groupBackend', 'settings.groupSync', 'settings.groupPanel', 'settings.groupAdvanced']],
  ]
  const tierAt = (key) => text.indexOf(key)
  for (const [index, [tierKey, groups]] of tiers.entries()) {
    const start = tierAt(tierKey)
    const end = index + 1 < tiers.length ? tierAt(tiers[index + 1][0]) : text.indexOf('settings.groupDanger')
    assert.ok(start >= 0 && end > start, `${tierKey} 区块边界异常`)
    const block = text.slice(start, end)
    let last = -1
    for (const key of groups) {
      const at = block.indexOf(key)
      assert.ok(at > last, `${key} 不在 ${tierKey} 区块的正确位置`)
      last = at
    }
  }
})

test('S2 组索引：16 个 chip，点一下展开该组', async () => {
  const { tree, rerender } = await mountSettings()
  const chips = []
  walkTree(tree, (n) => {
    if (n.type === 'button' && n.props && typeof n.props.onClick === 'function') {
      const label = treeText(n)
      if (/^settings\.group[A-Za-z]+$/.test(label)) chips.push(label)
    }
  })
  assert.equal(chips.length, 16, `组索引应有 16 个，实际 ${chips.length}`)
  const target = findNode(tree, (n) => n.type === 'button' && treeText(n) === 'settings.groupPrivacy')
  target.props.onClick()
  const next = await rerender()
  assert.ok(groupBody(next, 'settings.groupPrivacy'), '点索引后隐私组未展开')
})

test('S2 搜索：命中组强制展开、只留命中字段、无命中给空态', async () => {
  const { tree, rerender } = await mountSettings(SETTINGS, { openGroups: {} })
  const input = fieldOf(tree, 'wm-settings-search')
  assert.ok(input, '缺搜索框')
  input.props.onChange({ target: { value: 'AutoMemory' } })
  const next = await rerender()
  // 组名命中 → 该组整组展开，其他组隐藏。
  assert.ok(groupBody(next, 'settings.groupAutoMemory'), '搜索未展开命中组')
  assert.equal(groupBody(next, 'settings.groupSync'), null, '搜索未隐藏无关组')
  assert.ok(treeText(next).includes('settings.matchCount'), '缺命中计数')
  // 搜索态组头不给折叠按钮（强制展开时点 "Collapse" 不生效，会像坏了）。
  const toggleDuringSearch = findNode(next, (n) => n.type === 'button' && n.props['aria-controls'] === 'settings-group-settings.groupAutoMemory-body')
  assert.equal(toggleDuringSearch, null, '搜索态仍渲染折叠按钮')
  // 字段说明命中（'Daily write cap' 的键在 desc 里）→ 只留该字段。
  fieldOf(next, 'wm-settings-search').props.onChange({ target: { value: 'dailyCap' } })
  const narrowed = await rerender()
  assert.ok(groupBody(narrowed, 'settings.groupWrite'), '字段命中未展开写组')
  assert.ok(fieldOf(narrowed, 'wm-write-dailyCap'), '命中字段未渲染')
  assert.equal(fieldOf(narrowed, 'wm-write-maxChars'), null, '未命中字段应被过滤')
  // 无命中 → 空态提示。
  fieldOf(narrowed, 'wm-settings-search').props.onChange({ target: { value: 'zzz-no-such-setting' } })
  const empty = await rerender()
  assert.ok(treeText(empty).includes('settings.searchEmpty'), '无命中缺空态')
})

test('S2 脏标记：改一项 → 底栏计数+组头「已改」+字段级「已改/恢复默认」；放弃可还原', async () => {
  const { tree, rerender } = await mountSettings()
  const input = fieldOf(tree, 'wm-recall-maxHits')
  input.props.onChange({ target: { value: 7 } })
  const dirty = await rerender()
  const text = treeText(dirty)
  assert.ok(text.includes('settings.unsavedCount'), '缺未保存计数')
  assert.ok(text.includes('settings.changedCount'), '组头缺「已改 N 项」')
  assert.ok(text.includes('settings.changed'), '字段缺「已改」标记')
  assert.ok(text.includes('settings.resetField'), '字段缺「恢复默认」')
  // 编辑后点「恢复默认」：值回默认（5），不再视为已改。
  const reset = findNode(dirty, (n) => n.type === 'button' && treeText(n).includes('settings.resetField'))
  reset.props.onClick()
  const restored = await rerender()
  assert.equal(fieldOf(restored, 'wm-recall-maxHits').props.value, 5, '恢复默认未生效')
  assert.ok(treeText(restored).includes('settings.noChanges'), '恢复默认后底栏仍显示已改')
  // 放弃改动：draft 回到服务端基线。
  fieldOf(restored, 'wm-recall-maxHits').props.onChange({ target: { value: 9 } })
  const again = await rerender()
  const discard = findNode(again, (n) => n.type === 'button' && treeText(n).includes('settings.discard'))
  assert.ok(discard, '缺「放弃改动」按钮')
  discard.props.onClick()
  const clean = await rerender()
  assert.equal(fieldOf(clean, 'wm-recall-maxHits').props.value, 5, '放弃改动未还原')
})

test('S2 范围校验失败：不提交、底栏报错、错误指到字段并展开所属组', async () => {
  const { tree, rerender, calls } = await mountSettings(SETTINGS)
  fieldOf(tree, 'wm-recall-maxHits').props.onChange({ target: { value: 999 } })
  const dirty = await rerender()
  calls.length = 0
  const save = buttonOf(dirty, 'settings.save')
  await save.props.onClick()
  const after = await rerender()
  const posts = calls.filter((call) => call.method === 'POST')
  assert.equal(posts.length, 0, '越界值不得提交')
  const text = treeText(after)
  assert.ok(text.includes('settings.saveFailed'), '缺保存失败回执')
  assert.ok(text.includes('invalid_value'), '失败码缺失')
  assert.ok(text.includes('settings.fieldRange'), '缺范围文案')
  assert.ok(text.includes('settings.goToField'), '缺「去修」入口')
  // 错误字段所属组必须展开，错误文案挂在字段卡上。
  assert.ok(groupBody(after, 'settings.groupRecall'), '错误字段所属组未展开')
  const card = findNode(after, (n) => n.props && n.props['data-wm-field'] === 'wm-recall-maxHits')
  assert.ok(card && treeText(card).includes('settings.fieldRange'), '错误文案未挂到字段卡')
})

test('S2 危险确认：保留天数 0→正数必须先确认；取消则不提交', async () => {
  const first = await mountSettings(SETTINGS, { calls: [], confirm: () => false })
  fieldOf(first.tree, 'wm-privacy-retentionDays').props.onChange({ target: { value: 30 } })
  const dirty = await first.rerender()
  first.calls.length = 0
  await buttonOf(dirty, 'settings.save').props.onClick()
  assert.equal(first.calls.filter((c) => c.method === 'POST').length, 0, '取消确认后仍提交了危险改动')

  // 同意才提交，且只提交 privacy.retentionDays 一个叶子。
  const ok = await mountSettings(SETTINGS, { calls: [], confirm: () => true })
  fieldOf(ok.tree, 'wm-privacy-retentionDays').props.onChange({ target: { value: 30 } })
  const dirty2 = await ok.rerender()
  await buttonOf(dirty2, 'settings.save').props.onClick()
  const posts = ok.calls.filter((call) => call.method === 'POST' && call.path.endsWith('/config'))
  assert.equal(posts.length, 1, '同意后应提交一次')
  assert.deepEqual(JSON.parse(posts[0].body), { config: { privacy: { retentionDays: 30 } } })
})

test('S2 保存不切页签：改普通项保存后仍在设置页；只有改「默认页签」才切走', async () => {
  const selectedTab = (tree) => {
    let found = null
    walkTree(tree, (n) => {
      if (n.type !== 'button' || n.props.role !== 'tab') return
      if (n.props['aria-selected'] === 'true') found = treeText(n)
    })
    return found
  }
  const first = await mountSettings()
  assert.equal(selectedTab(first.tree), 'tab.settings', '前置：面板应停在设置页')
  fieldOf(first.tree, 'wm-recall-maxHits').props.onChange({ target: { value: 7 } })
  const dirty = await first.rerender()
  await buttonOf(dirty, 'settings.save').props.onClick()
  const after = await first.rerender()
  assert.equal(selectedTab(after), 'tab.settings', '保存普通项后不应跳页签（S0 审计 A1）')
  assert.ok(treeText(after).includes('settings.saved'), '缺保存成功回执')

  // 改默认页签为 memory → 保存后应当切到记忆库。
  const second = await mountSettings()
  fieldOf(second.tree, 'wm-panel-tab').props.onChange({ target: { value: 'memory' } })
  const dirtyTab = await second.rerender()
  await buttonOf(dirtyTab, 'settings.save').props.onClick()
  const afterTab = await second.rerender()
  assert.equal(selectedTab(afterTab), 'tab.memory', '改了默认页签后应切到该页签')
})
