/**
 * W-02 面板契约：纯检索测试按当前身份带 workspace，空命中显示身份。
 *
 * 用 render-harness 真渲染 RecallTab；fetch 桩记录 POST body，断言不是只改文案。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_CONFIG, loadSlots, treeText, findNode } from './render-harness.mjs'

function recallConfig(workspace = '') {
  return { ...DEFAULT_CONFIG, identity: { ...DEFAULT_CONFIG.identity, workspace } }
}

/** 找到「检索」按钮（树里可能还有刷新等按钮，按文案精确取）。 */
function findRunButton(tree) {
  return findNode(tree, (node) => node.type === 'button' && treeText(node) === 'recall.runTest')
}

function findWorkspaceInput(tree) {
  return findNode(tree, (node) => node.type === 'input' && node.props.placeholder === 'recall.workspacePlaceholder')
}

async function openRecall(extra, config = recallConfig('ws-cur')) {
  const harness = loadSlots({ panel: { ...DEFAULT_CONFIG.panel, tab: 'recall' }, identity: config.identity }, extra)
  const tree = await harness.mount(harness.slots.main, { t: (key) => key, locale: 'zh' })
  return { ...harness, tree }
}

test('W-02：默认跟随当前身份（workspace=ws-cur），请求显式带 workspace', async () => {
  const calls = []
  const { tree, rerender, slots } = await openRecall({
    calls,
    recallTest: {
      ok: true, mode: 'search-only', count: 0, hits: [], elapsed_ms: 3,
      identity: { userId: 'u1', roleId: '', workspace: 'ws-cur' }, scope: 'partition',
    },
  }, recallConfig('ws-cur'))
  assert.ok(findWorkspaceInput(tree), '召回页必须有工作区输入')
  const queryInput = findNode(tree, (node) => node.type === 'input' && node.props.placeholder === 'recall.testPlaceholder')
  assert.ok(queryInput, '召回页必须有检索词输入')
  queryInput.props.onChange({ target: { value: '记忆' } })
  const tree2 = await rerender(slots.main, { t: (key) => key, locale: 'zh' })
  const run = findRunButton(tree2)
  assert.ok(run && typeof run.props.onClick === 'function', '必须有可点的检索按钮')
  run.props.onClick()
  const tree3 = await rerender(slots.main, { t: (key) => key, locale: 'zh' })
  const post = calls.find((call) => call.method === 'POST' && call.path.endsWith('/recall-test'))
  assert.ok(post, '必须请求 /recall-test')
  const body = JSON.parse(post.body)
  assert.equal(body.workspace, 'ws-cur', '必须显式带当前身份的 workspace')
  assert.equal(body.query, '记忆')
  const text = treeText(tree3)
  assert.match(text, /recall\.testEmptyIdentity/, '空命中必须用身份文案')
  assert.match(text, /ws-cur/, '空命中必须显示当前身份')
  assert.match(text, /recall\.testIdentity/, '结果区必须显示本次检索身份')
})

test('W-02：用户改工作区后请求用改后的值，可一键跟随回当前身份', async () => {
  const calls = []
  const { tree, rerender, slots } = await openRecall({
    calls,
    recallTest: {
      ok: true, mode: 'search-only', count: 1, hits: [{ id: 'n1', text: '命中' }], elapsed_ms: 1,
      identity: { userId: 'u1', roleId: '', workspace: 'ws-a' }, scope: 'partition',
    },
  })
  const wsInput = findWorkspaceInput(tree)
  wsInput.props.onChange({ target: { value: 'ws-a' } })
  const tree2 = await rerender(slots.main, { t: (key) => key, locale: 'zh' })
  const query = findNode(tree2, (node) => node.type === 'input' && node.props.placeholder === 'recall.testPlaceholder')
  query.props.onChange({ target: { value: '项目' } })
  const tree3 = await rerender(slots.main, { t: (key) => key, locale: 'zh' })
  findRunButton(tree3).props.onClick()
  await rerender(slots.main, { t: (key) => key, locale: 'zh' })
  const body = JSON.parse(calls.find((call) => call.path.endsWith('/recall-test')).body)
  assert.equal(body.workspace, 'ws-a', '改过工作区必须用改后的值')

  // 重置按钮出现并可点：点后输入回到当前身份 ws-cur。
  let treeAfter = await rerender(slots.main, { t: (key) => key, locale: 'zh' })
  const reset = findNode(treeAfter, (node) => node.type === 'button' && treeText(node) === 'recall.workspaceReset')
  assert.ok(reset, '改过工作区后必须有「跟随当前身份」按钮')
  reset.props.onClick()
  treeAfter = await rerender(slots.main, { t: (key) => key, locale: 'zh' })
  assert.equal(findWorkspaceInput(treeAfter).props.value, 'ws-cur', '重置后必须回到当前身份')
})
