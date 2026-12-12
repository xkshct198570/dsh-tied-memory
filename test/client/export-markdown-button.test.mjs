/**
 * U3 面板：危险区出现「导出 Markdown」，且链接带当前身份与 .md 文件名。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_CONFIG, loadSlots, walkTree } from './render-harness.mjs'

test('U3：导出 Markdown 按钮存在，href 带身份参数', async () => {
  const config = {
    ...DEFAULT_CONFIG,
    panel: { ...DEFAULT_CONFIG.panel, tab: 'settings' },
    identity: { ...DEFAULT_CONFIG.identity, userId: 'u1', workspace: 'ws-cur' },
  }
  const h = loadSlots(config, {
    openGroups: { 'settings.groupDanger': true },
    // 回环面板：/config 带 identityOverride=true + runtimeIdentity，withIdentity 才会拼参数。
    configBody: { ok: true, config, identityOverride: true, runtimeIdentity: { userId: 'u1', roleId: '', workspace: 'ws-cur' } },
  })
  const tree = await h.mount(h.slots.main, { t: (key) => key, locale: 'zh' })
  let link = null
  walkTree(tree, (node) => {
    if (node.type === 'a' && node.props && String(node.props.href || '').includes('/export/markdown')) link = node
  })
  assert.ok(link, '必须有导出 Markdown 链接')
  assert.match(String(link.props.href), /workspace=ws-cur/)
  assert.equal(link.props.download, 'whale-memory.md')
})
