/**
 * U1 记忆健康体检卡：7 项真实渲染、数字来自 /stats、冲突可跳「写入与关系」。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_CONFIG, loadSlots, treeText, findNode } from './render-harness.mjs'

const stats = {
  ok: true,
  stats: {
    totals: { nodes_total: 10, nodes_active: 8, edges: 3, recalls_today: 0, injected_chars_today: 0 },
    health: {
      fts_aligned: false, fts_rows: 7, fts_bi_rows: 7,
      integrity: { duplicate_active: 1, expired_active: 2, mutex_edges: 3, paraphrase_suspect_pending: 4 },
      vector: null,
      jobs: {
        running: 0, queued: 0, failed: 2, last_error: 'boom',
        recent_failures: [{ id: 1, kind: 'maintenance', state: 'failed', attempts: 2, last_error: 'boom', updated_at: 1 }],
      },
      adoption: { unknown: 0, adopted: 0, unused: 0 },
      schema: { version: 9, unique_hash_index: true, quarantined: false },
    },
    metrics: { values: {}, targets: {} },
    series: [],
    schema_version: 9,
  },
}

async function render() {
  const h = loadSlots({ panel: { ...DEFAULT_CONFIG.panel, tab: 'overview' } }, { stats })
  const tree = await h.mount(h.slots.main, { t: (key) => key, locale: 'zh' })
  return { ...h, tree }
}

test('U1：体检卡七项都渲染，数字与 /stats 一致', async () => {
  const { tree } = await render()
  const text = treeText(tree)
  for (const key of [
    'overview.healthCheck', 'overview.hcDuplicate', 'overview.hcConflict', 'overview.hcExpired',
    'overview.hcVector', 'overview.hcFailed', 'overview.hcFts', 'overview.hcParaphrase',
  ]) {
    assert.ok(text.includes(key), `缺少 ${key}`)
  }
  assert.match(text, /overview\.hcDuplicate\d/, '重复 active 必须显示数字')
  assert.match(text, /overview\.hcConflict\d/, 'mutex 必须显示数字')
  assert.match(text, /overview\.hcFtsMismatch/, 'FTS 不一致必须可见')
  assert.ok(text.includes('overview.hcVectorOff'), 'embed 关闭时显示未启用，不吓人')
  assert.ok(text.includes('overview.hcFailuresShow'), '失败项可展开看错误')
})

test('U1：点「去审阅」切到写入与关系页签', async () => {
  const { tree, rerender, slots } = await render()
  let go = null
  findNode(tree, (node) => {
    if (node.type === 'button' && treeText(node) === 'overview.hcGoReview') go = node
    return false
  })
  assert.ok(go && typeof go.props.onClick === 'function', '必须有去审阅按钮')
  go.props.onClick()
  const after = await rerender(slots.main, { t: (key) => key, locale: 'zh' })
  assert.match(treeText(after), /writes\.pendingTitle/, '必须切到写入与关系页')
})
