/**
 * 职责：采纳信号的「按 step 精确归属」回归（B7）。
 *
 * 为什么要锁：assistant-stream 的 chunk 帧不带 turn/step（rc.5 实测），旧实现按会话缓冲，
 * 跨 step 的文本会结算到错误召回；unknown（无回复文本）又会被当成"未采纳"。
 * 这里只用 hook 事件 + 假 backend，断言真实 markRecallUsed 状态码与归属，不碰 live 库。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { installHook } from '../../src/host/hook.js'

const NODE_TEXT = '网关回调端口固定 3982，启动脚本 start-gateway.sh'
const CONFIG = { identity: { mode: 'fixed', userId: 'u1', roleId: '', workspace: '' }, recall: { enabled: true, maxHits: 5, timeoutMs: 1000 } }

/** 最小 ctx：只覆盖 hook 用到的事件/context/effect。 */
function fakeCtx() {
  const state = { pre: null, context: null, handlers: {} }
  const ctx = {
    on(ev, fn) { state.handlers[ev] = fn; if (ev === 'agent/pre-step') state.pre = fn; return () => {} },
    systemPrompt: { context(def) { state.context = def; return () => {} } },
    effect(fn) { return fn() },
  }
  return { ctx, state }
}

function sessionOf(id = 's1', cwd = '/work/ws') {
  return { agent: { session: { id, header: { cwd } } }, messages: [{ source: { kind: 'user' }, content: [{ type: 'text', text: '网关端口' }] }] }
}

test('B7：start 帧把 attemptId 映射到 turn/step，chunk 帧按该步归属结算', async () => {
  const { ctx, state } = fakeCtx()
  const calls = []
  installHook(ctx, {
    backend: {
      async recall() { return { prefix: `- ${NODE_TEXT}`, hits: 1, recallId: 77, injectedNodes: [{ id: 'n1', text: NODE_TEXT }] } },
      markRecallUsed(id, used) { calls.push([id, used]); return { ok: true, updated: 1 } },
    },
    config: CONFIG,
  })
  await state.pre({ ...sessionOf('s1'), turn: 3, step: 2 }, async () => ({ kind: 'enter' }))

  // 真实 rc.5 帧：start 带 attemptId/turn/step，chunk 只带 attemptId（不带 turn/step）。
  state.handlers['agent/assistant-stream']({
    agent: { session: { id: 's1', header: { cwd: '/work/ws' } } },
    frame: { type: 'start', attemptId: 's1:1', turn: 3, step: 2 },
  })
  state.handlers['agent/assistant-stream']({
    agent: { session: { id: 's1', header: { cwd: '/work/ws' } } },
    frame: { type: 'chunk', attemptId: 's1:1', chunk: { type: 'text-delta', text: '用 3982，见 start-gateway.sh' } },
  })
  state.handlers['agent/turn-stopping']({ agent: { session: { id: 's1', header: { cwd: '/work/ws' } } } })

  assert.deepEqual(calls, [[77, 1]], 'chunk 必须按 start 帧的 turn/step 归属到该召回')
})

test('B7：无回复文本（工具步）→ unknown，不写 used；也不进采纳分母', async () => {
  const { ctx, state } = fakeCtx()
  const calls = []
  installHook(ctx, {
    backend: {
      async recall() { return { prefix: `- ${NODE_TEXT}`, hits: 1, recallId: 88, injectedNodes: [{ id: 'n1', text: NODE_TEXT }] } },
      markRecallUsed(id, used) { calls.push([id, used]); return { ok: true, updated: 1 } },
    },
    config: CONFIG,
  })
  await state.pre({ ...sessionOf('s2'), turn: 1, step: 1 }, async () => ({ kind: 'enter' }))
  // 没有 text-delta（纯工具调用步）→ 保持 0（未知）。
  state.handlers['agent/turn-stopping']({ agent: { session: { id: 's2', header: { cwd: '/work/ws' } } } })
  assert.deepEqual(calls, [], '没有文本证据不能写"已判定未采纳"')
})

test('B7：跨 step 的文本不会结算到上一步（缓冲按 session+turn+step 隔离）', async () => {
  const { ctx, state } = fakeCtx()
  const calls = []
  installHook(ctx, {
    backend: {
      async recall() { return { prefix: `- ${NODE_TEXT}`, hits: 1, recallId: 99, injectedNodes: [{ id: 'n1', text: NODE_TEXT }] } },
      markRecallUsed(id, used) { calls.push([id, used]); return { ok: true, updated: 1 } },
    },
    config: CONFIG,
  })
  const pre = (step) => state.pre({ ...sessionOf('s3'), turn: 5, step }, async () => ({ kind: 'enter' }))
  await pre(1)
  // 第 2 步的回复文本在第 2 步开始后才到达：不得回填到第 1 步。
  await pre(2)
  state.handlers['agent/assistant-stream']({
    agent: { session: { id: 's3', header: { cwd: '/work/ws' } } },
    frame: { type: 'start', attemptId: 's3:1', turn: 5, step: 2 },
  })
  state.handlers['agent/assistant-stream']({
    agent: { session: { id: 's3', header: { cwd: '/work/ws' } } },
    frame: { type: 'chunk', attemptId: 's3:1', chunk: { type: 'text-delta', text: NODE_TEXT } },
  })
  state.handlers['agent/turn-stopping']({ agent: { session: { id: 's3', header: { cwd: '/work/ws' } } } })
  // 第 1 步已在 pre(2) 结算：无文本 → 保持 0（unknown），只对第 2 步写 1。
  assert.deepEqual(calls, [[99, 1]], '第 2 步的文本只能结算第 2 步')
})

test('B7：无 turn/step 的兼容路径（测试/老宿主）仍能按会话通配步结算', async () => {
  const { ctx, state } = fakeCtx()
  const calls = []
  installHook(ctx, {
    backend: {
      async recall() { return { prefix: `- ${NODE_TEXT}`, hits: 1, recallId: 111, injectedNodes: [{ id: 'n1', text: NODE_TEXT }] } },
      markRecallUsed(id, used) { calls.push([id, used]); return { ok: true, updated: 1 } },
    },
    config: CONFIG,
  })
  await state.pre(sessionOf('s4'), async () => ({ kind: 'enter' }))
  state.handlers['agent/assistant-stream']({
    agent: { session: { id: 's4', header: { cwd: '/work/ws' } } },
    frame: { type: 'chunk', chunk: { type: 'text-delta', text: NODE_TEXT } },
  })
  state.handlers['agent/turn-stopping']({ agent: { session: { id: 's4', header: { cwd: '/work/ws' } } } })
  assert.deepEqual(calls, [[111, 1]])
})
