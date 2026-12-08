/**
 * 职责：身份跳过必须可判定（B11）——reason 进日志与 identityState.lastSkip，
 * 主会话（有 cwd + host ready）不得被跳过。
 * 依赖：hook 事件 + 假 backend；不读 live 库。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { installHook } from '../../src/host/hook.js'

function fakeCtx() {
  const state = { pre: null, context: null, handlers: {} }
  const ctx = {
    on(ev, fn) { state.handlers[ev] = fn; if (ev === 'agent/pre-step') state.pre = fn; return () => {} },
    systemPrompt: { context(def) { state.context = def; return () => {} } },
    effect(fn) { return fn() },
  }
  return { ctx, state }
}

const BASE = {
  identity: { mode: 'auto', userId: '', roleId: '', workspace: '' },
  recall: { enabled: true, maxHits: 3 },
  rules: { enabled: true, dir: '/tmp/nonexistent-rules-for-test' },
}

test('B11：缺 cwd 的会话跳过时 reason=no_cwd（不是笼统 identity_required）', async () => {
  const { ctx, state } = fakeCtx()
  const logs = []
  const identityState = {}
  installHook(ctx, {
    backend: { async recall() { throw new Error('must not be called') } },
    config: BASE,
    getHostUserId: () => 'host-9',
    getHostIdentityState: () => 'ready',
    identityState,
    log: (line) => logs.push(String(line)),
  })
  await state.pre({
    agent: { session: { id: 's-no-cwd', header: {} } },
    messages: [{ source: { kind: 'user' }, content: [{ type: 'text', text: '问' }] }],
    turn: 1, step: 1,
  }, async () => ({ kind: 'enter' }))
  assert.ok(logs.some((line) => line.includes('reason=no_cwd')), '日志必须带可判定 reason')
  assert.equal(identityState.lastSkip.reason, 'no_cwd')
  assert.equal(identityState.lastSkip.sessionId, 's-no-cwd')
})

test('B11：宿主身份 pending → reason=host_pending；ready 后同一会话正常召回', async () => {
  const { ctx, state } = fakeCtx()
  const logs = []
  const identityState = {}
  let phase = 'pending'
  const recalls = []
  installHook(ctx, {
    backend: { async recall(q) { recalls.push(q); return { prefix: '', hits: 0, recallId: 0 } } },
    config: BASE,
    getHostUserId: () => 'host-9',
    getHostIdentityState: () => phase,
    identityState,
    log: (line) => logs.push(String(line)),
  })
  const pre = () => state.pre({
    agent: { session: { id: 's-pending', header: { cwd: '/home/hy/hy' } } },
    messages: [{ source: { kind: 'user' }, content: [{ type: 'text', text: '网关端口' }] }],
    turn: 1, step: 1,
  }, async () => ({ kind: 'enter' }))
  await pre()
  assert.ok(logs.some((line) => line.includes('reason=host_pending')))
  assert.equal(identityState.lastSkip.reason, 'host_pending')
  assert.equal(recalls.length, 0, 'pending 时不得回落到临时分区')
  phase = 'ready'
  await pre()
  assert.equal(recalls.length, 1, '宿主 ready 后主会话必须恢复召回')
  assert.equal(recalls[0].identity.workspace, '/home/hy/hy')
  assert.equal(recalls[0].identity.userId, 'host-9')
})
