/**
 * 写入页审核弹层：候选「接受」与冲突「去审阅」必须打开视口内的固定弹层；
 * 失败原因留在弹层里，成功收起并给视口内回执（不再渲染在长候选列表末尾的屏外）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_CONFIG, loadSlots, treeText, findNode } from './render-harness.mjs'

const props = { t: (key) => key, locale: 'zh' }
const candidate = { id: 42, ts: 1, after_text: '候选正文：端口 3080', origin: 'session-wrap', reason: 'candidate' }

async function render(extra = {}) {
  const h = loadSlots(
    { panel: { ...DEFAULT_CONFIG.panel, tab: 'writes' } },
    { writes: { ok: true, items: [candidate] }, ...extra },
  )
  const tree = await h.mount(h.slots.main, props)
  return { ...h, tree }
}

function findButton(tree, label) {
  return findNode(tree, (node) => node.type === 'button' && treeText(node) === label)
}

function findDialog(tree) {
  return findNode(tree, (node) => node.type === 'aside' && node.props && node.props.role === 'dialog')
}

function findFixedDialog(tree) {
  return findNode(tree, (node) => node.type === 'div' && node.props && node.props.style
    && node.props.style.position === 'fixed' && Boolean(findDialog(node)))
}

test('点候选「接受」打开视口内固定审核弹层，正文来自候选', async () => {
  const { tree, rerender, slots } = await render()
  const accept = findButton(tree, 'writes.accept')
  assert.ok(accept && typeof accept.props.onClick === 'function', '候选行必须有接受按钮')
  accept.props.onClick()
  const after = await rerender(slots.main, props)
  const dialog = findDialog(after)
  assert.ok(dialog, '必须出现 role=dialog 的审核弹层')
  assert.ok(findFixedDialog(after), '弹层必须挂在 position:fixed 遮罩里，不能落在长列表末尾的屏外')
  assert.equal(dialog.props['aria-modal'], 'true')
  assert.ok(treeText(dialog).includes('writes.reviewFormTitle'), '弹层必须显示审核标题')
  assert.ok(treeText(dialog).includes(candidate.after_text), '弹层必须显示候选正文')
})

test('冲突卡「去审阅」也打开固定弹层', async () => {
  const conflicts = {
    ok: true,
    counts: { mutex: 0, paraphrase: 1, supersede: 0 },
    items: {
      mutex: [], supersede: [],
      paraphrase: [{ id: 77, ts: 1, reason: 'paraphrase_suspect', after_text: '同义改写候选', node_id: 'a' }],
    },
    truncated: { mutex: false, paraphrase: false, supersede: false },
  }
  const { tree, rerender, slots } = await render({ conflicts })
  const review = findButton(tree, 'conflicts.review')
  assert.ok(review && typeof review.props.onClick === 'function', '冲突项必须有去审阅按钮')
  review.props.onClick()
  const after = await rerender(slots.main, props)
  assert.ok(findFixedDialog(after), '去审阅必须打开固定审核弹层')
  assert.ok(treeText(after).includes('同义改写候选'), '弹层正文来自冲突项')
})

test('提交失败时弹层保留并把错误显示在弹层内', async () => {
  const { tree, rerender, slots } = await render({
    reviewPost: { status: 400, body: { ok: false, error: 'invalid_review' } },
  })
  findButton(tree, 'writes.accept').props.onClick()
  const opened = await rerender(slots.main, props)
  const submit = findButton(opened, 'writes.confirmReview')
  assert.ok(submit, '弹层必须有提交审核按钮')
  await submit.props.onClick()
  const after = await rerender(slots.main, props)
  const dialog = findDialog(after)
  assert.ok(dialog, '失败后弹层必须保留')
  const alert = findNode(dialog, (node) => node.props && node.props.role === 'alert')
  assert.ok(alert, '失败原因必须在弹层内以 alert 呈现')
  assert.match(treeText(alert), /invalid_review/, '必须带稳定错误码')
})

test('提交成功收起弹层并在视口内显示成功回执', async () => {
  const calls = []
  const { tree, rerender, slots } = await render({ calls })
  findButton(tree, 'writes.accept').props.onClick()
  const opened = await rerender(slots.main, props)
  await findButton(opened, 'writes.confirmReview').props.onClick()
  const after = await rerender(slots.main, props)
  assert.equal(findDialog(after), null, '成功后弹层必须收起')
  assert.ok(calls.some((call) => call.method === 'POST' && call.path.endsWith('/write/review')), '必须真的提交审核')
  const toast = findNode(after, (node) => node.props && node.props.role === 'status')
  assert.ok(toast, '成功后必须有 role=status 的回执')
  assert.match(treeText(toast), /writes\.reviewDone/)
})
