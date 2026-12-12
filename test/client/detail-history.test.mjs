/**
 * U4 详情「这条记忆的变化」+ 搜索无结果下一步；真渲染 + fetch 桩。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_CONFIG, loadSlots, treeText, findNode } from './render-harness.mjs'

/** t 桩把插值参数序列化：断言旧值/新值真的传到文案，而不是只渲染键名。 */
const tWithVars = (key, vars) => (vars && typeof vars === 'object' ? key + JSON.stringify(vars) : key)

const extras = {
  nodesList: {
    ok: true, total: 1,
    items: [{ id: 'n1', text: '记忆正文', level: 'normal', type: 'semantic', status: 'active' }],
  },
  nodeDetail: {
    ok: true, edges: [],
    node: {
      id: 'n1', text: '记忆正文', level: 'normal', memory_type: 'semantic', status: 'active',
      source: 'self', tags: '[]', created_at: 1, updated_at: 2, origin: '',
    },
  },
  evolution: {
    ok: true,
    items: [{ id: 1, ts: 1, from_id: 'n1', to_id: 'n1', field: 'text', old_value: '旧正文', new_value: '新正文' }],
  },
}

async function render() {
  const h = loadSlots({ panel: { ...DEFAULT_CONFIG.panel, tab: 'memory' } }, extras)
  const tree = await h.mount(h.slots.main, { t: tWithVars, locale: 'zh' })
  return { ...h, tree }
}

test('U4：详情抽屉渲染「这条记忆的变化」', async () => {
  const { tree, rerender, slots } = await render()
  let row = null
  findNode(tree, (node) => {
    if (node.type === 'tr' && node.props && typeof node.props.onClick === 'function') row = node
    return false
  })
  assert.ok(row, '记忆列表必须有可点行')
  row.props.onClick()
  const after = await rerender(slots.main, { t: tWithVars, locale: 'zh' })
  const text = treeText(after)
  assert.ok(text.includes('detail.history'), '详情必须有变化区块')
  assert.ok(text.includes('detail.historyChange'), '有变化时必须渲染 change 行')
  assert.ok(text.includes('旧正文') && text.includes('新正文'), '旧值/新值必须可见')
})

test('U4：搜索无结果给下一步，不是只有「暂无」', async () => {
  const { tree, rerender, slots } = await render()
  const input = findNode(tree, (node) => node.type === 'input' && node.props.placeholder === 'memory.searchPlaceholder')
  assert.ok(input, '必须有搜索框')
  input.props.onChange({ target: { value: '找不到的词' } })
  // 先渲染一帧让搜索 effect 拿到新 query（300ms 防抖），再等定时器落地。
  await rerender(slots.main, { t: tWithVars, locale: 'zh' })
  await new Promise((resolve) => setTimeout(resolve, 400))
  const after = await rerender(slots.main, { t: tWithVars, locale: 'zh' })
  assert.ok(treeText(after).includes('memory.searchEmptyGuide'), '无结果必须给下一步')
})
