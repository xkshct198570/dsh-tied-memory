/**
 * 职责：锁定鲸忆身份提示的会话级契约（服务写入/清除、getter 优先级、身份判据透传、采集/搜索落会话身份）。
 * 依赖方向：contract 测试 → index.js 服务 + host/identity + session-capture/search-feed（只用公开入口与轻量 fake）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createWhaleMemoryService } from '../../index.js'
import { sessionIdentityOf } from '../../src/host/identity.js'
import { identityHintOf, MAX_SESSION_HINTS } from '../../src/host/identity-hint.js'
import { installSessionCapture } from '../../src/host/session-capture.js'
import { installSearchFeed } from '../../src/host/search-feed.js'

/** 与 index.js 同一接线：service 写 identityState，getter 走 identityHintOf，身份走 sessionIdentityOf。 */
function setup() {
  const identityState = { hint: null, sessionHints: new Map() }
  const provided = {}
  const svc = createWhaleMemoryService({
    ctx: { provide(name, service) { provided[name] = service } },
    backendRef: { current: null },
    identityState,
    log: () => {},
  })
  const getIdentityCfg = () => ({ mode: 'fixed', userId: 'u1', roleId: '', workspace: '' })
  const getIdentityHint = (sessionId) => identityHintOf(identityState, sessionId)
  const deps = { getIdentityCfg, getIdentityHint, getHostUserId: () => '', getHostIdentityState: () => 'absent' }
  const ident = (sessionId, cwd = '/tmp/ws') => sessionIdentityOf({
    header: { cwd },
    ...(sessionId === undefined ? {} : { sessionId }),
    ...deps,
  })
  return { identityState, svc, getIdentityHint, deps, ident }
}

test('会话 hint 优先于全局；无会话 hint 回落全局；零参 getter 取全局', () => {
  const { svc, getIdentityHint, ident } = setup()
  svc.setIdentityHint({ roleId: 'global-role' })
  svc.setIdentityHint({ roleId: 'session-role' }, { sessionId: 's1' })

  assert.equal(ident('s1').ok, true)
  assert.equal(ident('s1').identity.roleId, 'session-role')
  assert.equal(ident('s2').identity.roleId, 'global-role', '无会话 hint 必须回落全局')
  assert.equal(ident(undefined).identity.roleId, 'global-role', '无 sessionId 按全局')
  assert.equal(ident('  s1  ').identity.roleId, 'session-role', 'sessionId 两侧空白按 trim 处理')
  assert.equal(ident('').identity.roleId, 'global-role', '空 sessionId 按全局')
  assert.deepEqual(getIdentityHint(), { roleId: 'global-role' })
  assert.deepEqual(getIdentityHint('s1'), { roleId: 'session-role' })
  assert.deepEqual(getIdentityHint('s2'), { roleId: 'global-role' })
})

test('两并发会话 roleId 各归各、互不覆盖（Web 空 / QQ aluna）', () => {
  const { svc, ident } = setup()
  svc.setIdentityHint({ roleId: 'aluna' }, { sessionId: 'qq-1' })
  svc.setIdentityHint({ roleId: '' }, { sessionId: 'web-1' })

  // 交错读取：任何一次读取都不得改变另一会话的身份。
  assert.equal(ident('qq-1').identity.roleId, 'aluna')
  assert.equal(ident('web-1').identity.roleId, '')
  assert.equal(ident('qq-1').identity.roleId, 'aluna')
  // 全局未被写入；其余未命中的会话仍取 Config 默认 roleId。
  assert.equal(ident('other').identity.roleId, '')
})

test('clear session 只清该会话并回落全局；clear 全局不影响会话 hint', () => {
  const { svc, ident, identityState } = setup()
  svc.setIdentityHint({ roleId: 'global-role' })
  svc.setIdentityHint({ roleId: 'aluna' }, { sessionId: 'sA' })
  svc.setIdentityHint({ roleId: 'yiyi' }, { sessionId: 'sB' })

  svc.clearIdentityHint({ sessionId: 'sA' })
  assert.equal(ident('sA').identity.roleId, 'global-role', '清了会话 hint 后回落全局')
  assert.equal(ident('sB').identity.roleId, 'yiyi', '其他会话不受影响')
  assert.deepEqual(identityState.hint, { roleId: 'global-role' })

  svc.clearIdentityHint()
  assert.equal(identityState.hint, null)
  assert.equal(ident('sB').identity.roleId, 'yiyi', '清全局不得动会话 hint')
  assert.equal(ident('sA').identity.roleId, '', '全局也清后按 Config 默认')

  // 会话 hint 设 null 等同删除该会话条目，而不是压住全局。
  svc.setIdentityHint({ roleId: 'global-2' })
  svc.setIdentityHint(null, { sessionId: 'sB' })
  assert.equal(ident('sB').identity.roleId, 'global-2')
})

test('旧 setIdentityHint(hint)/clearIdentityHint() 全局语义不变，identityState.hint 字段保留', () => {
  const { svc, identityState, getIdentityHint } = setup()
  svc.setIdentityHint({ userId: 'u2' })
  assert.deepEqual(identityState.hint, { userId: 'u2' })
  assert.deepEqual(getIdentityHint(), { userId: 'u2' })
  assert.deepEqual(getIdentityHint('any-session'), { userId: 'u2' })
  svc.clearIdentityHint()
  assert.equal(identityState.hint, null)

  // 非对象 hint 按旧行为归一为 null；空/仅空白 sessionId 明确按全局处理。
  svc.setIdentityHint('not-an-object')
  assert.equal(identityState.hint, null)
  svc.setIdentityHint({ roleId: 'g' }, { sessionId: '   ' })
  assert.deepEqual(identityState.hint, { roleId: 'g' })
  svc.clearIdentityHint({ sessionId: '  ' })
  assert.equal(identityState.hint, null)
  assert.equal(identityState.sessionHints.size, 0)
})

test('sessionIdentityOf 把 sessionId 传给 getter；无 sessionId 仍零参调用', () => {
  const calls = []
  const deps = {
    getIdentityCfg: () => ({ mode: 'fixed', userId: 'u1', roleId: '', workspace: '' }),
    getIdentityHint: (...args) => {
      calls.push(args)
      return args[0] === 'sA' ? { roleId: 'aluna' } : null
    },
    getHostUserId: () => '',
    getHostIdentityState: () => 'absent',
  }
  const withSid = sessionIdentityOf({ header: { cwd: '/tmp/ws' }, sessionId: 'sA', ...deps })
  assert.equal(withSid.ok, true)
  assert.equal(withSid.identity.roleId, 'aluna')
  assert.deepEqual(calls[0], ['sA'])

  const noSid = sessionIdentityOf({ header: { cwd: '/tmp/ws' }, ...deps })
  assert.equal(noSid.ok, true)
  assert.equal(calls[1].length, 0, '无 sessionId 必须零参调用 getIdentityHint')
  const emptySid = sessionIdentityOf({ header: { cwd: '/tmp/ws' }, sessionId: '  ', ...deps })
  assert.equal(emptySid.ok, true)
  assert.equal(calls[2].length, 0, '空 sessionId 同样零参调用')
})

test('采集 flush 把会话 id 传给 getIdentity，两会话各拿各的 identity', async () => {
  const handlers = new Map()
  const ctx = {
    on(event, fn) { handlers.set(event, fn); return () => handlers.delete(event) },
    effect(fn) { return fn() },
  }
  const identityCalls = []
  const triggers = []
  const capture = installSessionCapture(ctx, {
    config: { wrap: { enabled: true, explicit: true, idle: true, disposed: true, autoCostAck: true, idleMinutes: 10 }, privacy: { redact: true } },
    log: () => {},
    getIdentity: (header, sessionId) => {
      identityCalls.push({ cwd: header?.cwd, sessionId })
      return {
        ok: true,
        identity: { userId: 'u1', roleId: sessionId === 'sA' ? 'aluna' : '', workspace: header?.cwd || '/w' },
      }
    },
    onTrigger: async (input) => { triggers.push(input); return { ok: true, runId: triggers.length } },
    canTriggerAuto: () => ({ ok: true }),
    now: () => 1_000_000,
  })
  const addTurn = (session, text) => {
    const ev = (seq, type, data) => ({ type, seq, time: seq, data })
    handlers.get('session/event')(session, ev(1, 'turn/start', { turn: 1 }))
    handlers.get('session/event')(session, ev(2, 'user/message', { role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } }))
    handlers.get('session/event')(session, ev(3, 'assistant/message', {
      turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: `回复 ${text}` }], source: { kind: 'model' } }, stream: [],
    }))
    handlers.get('session/event')(session, ev(4, 'turn/end', { turn: 1, reason: { kind: 'completed' } }))
  }
  const sA = { id: 'sA', header: { cwd: '/w/a' } }
  const sB = { id: 'sB', header: { cwd: '/w/b' } }
  addTurn(sA, '收尾A')
  addTurn(sB, '收尾B')
  await capture.flush('sA', 'manual')
  await capture.flush('sB', 'manual')

  assert.deepEqual(identityCalls.map((c) => c.sessionId), ['sA', 'sB'])
  assert.equal(triggers.length, 2)
  assert.equal(triggers[0].sessionId, 'sA')
  assert.equal(triggers[0].identity.roleId, 'aluna')
  assert.equal(triggers[1].sessionId, 'sB')
  assert.equal(triggers[1].identity.roleId, '')
  assert.notEqual(triggers[0].identity.roleId, triggers[1].identity.roleId, '采集/收尾不得串身份')
})

test('搜索反哺按 exec.agent.session.id 取会话 hint 落各自分区', async () => {
  const handlers = {}
  const ctx = {
    on(event, fn) { handlers[event] = fn; return () => {} },
    effect(fn) { return fn() },
  }
  const writes = []
  const { svc, getIdentityHint } = setup()
  svc.setIdentityHint({ roleId: 'aluna' }, { sessionId: 'qq-1' })
  svc.setIdentityHint({ roleId: '' }, { sessionId: 'web-1' })
  installSearchFeed(ctx, {
    backend: { async write(input) { writes.push(input); return { ok: true, id: `n${writes.length}` } } },
    config: {
      identity: { mode: 'fixed', userId: 'u1', roleId: '', workspace: 'web' },
      write: { enabled: true, searchFeed: true, searchTtlHours: 24 },
    },
    getIdentityCfg: () => ({ mode: 'fixed', userId: 'u1', roleId: '', workspace: 'web' }),
    getIdentityHint,
    getHostUserId: () => '',
    getHostIdentityState: () => 'absent',
  })
  const execOf = (id, query) => ({
    name: 'web_search', callId: `c-${id}`, arguments: { query },
    agent: { session: { id, header: { cwd: `/w/${id}` } } },
  })
  handlers['tools/result'](execOf('qq-1', '潮州天气'), { value: { answer: '多云' } })
  handlers['tools/result'](execOf('web-1', '潮州美食'), { value: { answer: '牛肉丸' } })
  await new Promise((resolve) => setTimeout(resolve, 15))

  assert.equal(writes.length, 2)
  assert.equal(writes[0].identity.roleId, 'aluna')
  assert.equal(writes[1].identity.roleId, '')
  assert.notEqual(writes[0].identity.roleId, writes[1].identity.roleId)
})

test('service 显式声明会话级能力标志（persona-hub 跨版本保护）', () => {
  const { svc } = setup()
  assert.equal(svc.supportsSessionIdentityHint, true)
})

test('会话 hint 有界：超过 2048 条淘汰最旧并记日志，不静默丢身份', () => {
  const lines = []
  const identityState = { hint: { roleId: 'global-role' }, sessionHints: new Map() }
  const svc = createWhaleMemoryService({
    ctx: { provide() {} }, backendRef: { current: null }, identityState,
    log: (l) => lines.push(l),
  })
  for (let i = 0; i < MAX_SESSION_HINTS + 1; i += 1) {
    svc.setIdentityHint({ roleId: `r${i}` }, { sessionId: `s${i}` })
  }
  assert.equal(identityState.sessionHints.size, MAX_SESSION_HINTS)
  assert.equal(identityState.sessionHints.has('s0'), false, '最旧会话 hint 被淘汰')
  assert.equal(identityState.sessionHints.has('s1'), true)
  assert.equal(identityState.sessionHints.has(`s${MAX_SESSION_HINTS}`), true)
  assert.ok(lines.some((l) => l.includes('session identity hint evicted: session=s0')), '淘汰必须有可判定日志')
  assert.equal(identityHintOf(identityState, 's0').roleId, 'global-role', '被淘汰会话回落全局')
})
