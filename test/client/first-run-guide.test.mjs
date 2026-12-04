import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_CONFIG, loadSlots, treeText } from './render-harness.mjs'

test('首访引导卡：概览页出现三步引导（localStorage 未标记时）', async () => {
  const { slots, mount } = loadSlots({ panel: { ...DEFAULT_CONFIG.panel, tab: 'overview' } })
  const tree = await mount(slots.main, { t: (key) => key, locale: 'zh' })
  const text = treeText(tree)
  assert.match(text, /guide\.title/, '首访概览应出现引导标题')
  assert.match(text, /guide\.step1/, '引导应包含第一步')
})
