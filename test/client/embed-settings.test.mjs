/**
 * 语义召回（embed）面板契约：设置页渲染组与字段、概览健康位门控、三语文案完整。
 *
 * 为什么改自 shelved-embed：0.8.3 的封存测试锁「不渲染」（审查 P1-09 假开关）；
 * 补完 S2 后契约反转为「必须渲染且字段齐全」，旧断言失效属于有意变更，不是静默删。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_CONFIG, loadSlots, treeText, findNode } from './render-harness.mjs'

const props = { t: (key) => key, locale: 'zh' }

test('设置页渲染语义召回组：标题/开关/endpoint/model/batch/超时/阈值/批数齐全', async () => {
  const { slots, mount } = loadSlots(
    { panel: { ...DEFAULT_CONFIG.panel, tab: 'settings' } },
    { openGroups: { 'settings.groupEmbed': true } },
  )
  const tree = await mount(slots.main, props)
  const text = treeText(tree)
  assert.match(text, /settings\.groupEmbed/, '组标题必须渲染')
  assert.ok(findNode(tree, (n) => n.props && n.props.id === 'wm-embed-enabled'), '开关必须存在（不再是假开关）')
  for (const id of ['wm-embed-endpoint', 'wm-embed-model', 'wm-embed-batch',
    'wm-embed-timeoutMs', 'wm-embed-queryTimeoutMs', 'wm-embed-minCos', 'wm-embed-backfillBatches']) {
    assert.ok(findNode(tree, (n) => n.props && n.props.id === id), `${id} 必须渲染`)
  }
})

test('概览：无 stats.health.vector 时不显示待处理健康位（embed 关的默认态）', async () => {
  const { slots, mount } = loadSlots({ panel: { ...DEFAULT_CONFIG.panel, tab: 'overview' } })
  const tree = await mount(slots.main, props)
  const text = treeText(tree)
  assert.doesNotMatch(text, /health\.vector/, 'embed 关时 /stats 不返回 vector，不得渲染该位')
  assert.match(text, /health\.job/, '其它健康位仍应渲染')
})

test('三语文案完整：组/开关/地址/模型/超时/阈值/批数/说明', async () => {
  const fs = await import('node:fs')
  const src = fs.readFileSync(new URL('../../lib/client-src/generated/locale.js', import.meta.url), 'utf8')
  for (const key of [
    'settings.groupEmbed', 'settings.embedEnabled', 'settings.embedEndpoint', 'settings.embedModel',
    'settings.embedBatch', 'settings.embedTimeout', 'settings.embedQueryTimeout',
    'settings.embedMinCos', 'settings.embedBackfillBatches', 'settings.embedNote', 'settings.depEmbed',
  ]) {
    assert.ok(src.includes(key), `文案键 ${key} 应存在`)
  }
})
