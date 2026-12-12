/**
 * U2 面板：冲突与取代三类真实渲染；paraphrase 复用审阅（候选不在当前页也不空）；
 * 「看旧条」跨页签直达记忆库详情。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_CONFIG, loadSlots, treeText, findNode } from './render-harness.mjs'

const conflicts = {
  ok: true,
  counts: { mutex: 1, paraphrase: 1, supersede: 1 },
  items: {
    mutex: [{
      id: 1, conf: 0.9, created_at: 1,
      from: { id: 'a', text: 'A 事实：端口 3080', status: 'active' },
      to: { id: 'b', text: 'B 相反：端口 4090', status: 'active' },
    }],
    paraphrase: [{ id: 77, ts: 1, reason: 'paraphrase_suspect:semantic', after_text: '同义改写 A 事实', node_id: 'a', mode: 'shadow' }],
    supersede: [{
      id: 2, conf: 1, created_at: 1,
      from: { id: 'old', text: '旧事实', status: 'superseded' },
      to: { id: 'new', text: '新事实', status: 'active' },
    }],
  },
  truncated: { mutex: false, paraphrase: false, supersede: false },
}

async function render(extra = {}) {
  const h = loadSlots({ panel: { ...DEFAULT_CONFIG.panel, tab: 'writes' } }, { conflicts, ...extra })
  const tree = await h.mount(h.slots.main, { t: (key) => key, locale: 'zh' })
  return { ...h, tree }
}

function findButton(tree, label) {
  return findNode(tree, (node) => node.type === 'button' && treeText(node) === label)
}

test('U2：三类冲突都渲染，文本/count 来自真实响应', async () => {
  const { tree } = await render()
  const text = treeText(tree)
  for (const key of ['conflicts.title', 'conflicts.mutex', 'conflicts.paraphrase', 'conflicts.supersede']) {
    assert.ok(text.includes(key), `缺少 ${key}`)
  }
  assert.ok(text.includes('端口 3080') && text.includes('端口 4090'), 'mutex 两端正文都要显示')
  assert.ok(text.includes('同义改写 A 事实'), '改写候选正文要显示')
  assert.ok(text.includes('旧事实') && text.includes('新事实'), '取代链旧→新都要显示')
})

test('U2：去审阅复用候选卡（冲突项兜底），不新增写动词', async () => {
  const { tree, rerender, slots } = await render()
  const review = findButton(tree, 'conflicts.review')
  assert.ok(review && typeof review.props.onClick === 'function', '必须有去审阅按钮')
  review.props.onClick()
  const after = await rerender(slots.main, { t: (key) => key, locale: 'zh' })
  const text = treeText(after)
  assert.ok(text.includes('writes.reviewFormTitle'), '必须出现既有审阅卡')
  assert.ok(text.includes('同义改写 A 事实'), '审阅卡正文来自冲突项（候选列表为空也不空）')
})

test('U2：看旧条跨页签打开记忆库详情', async () => {
  const calls = []
  const { tree, rerender, slots } = await render({ calls })
  const viewOld = findButton(tree, 'conflicts.viewOld')
  assert.ok(viewOld && typeof viewOld.props.onClick === 'function', '必须有看旧条按钮')
  viewOld.props.onClick()
  const after = await rerender(slots.main, { t: (key) => key, locale: 'zh' })
  assert.ok(calls.some((call) => call.path.includes('/nodes/old')), '必须切到记忆库并请求旧节点详情')
  assert.ok(treeText(after).length > 0)
})
