/**
 * 注入总账对账（真链路：hook + profile 同一 fake ctx、同一步 waterfall）。
 *
 * 判据（架构书 §1/§8）：四段字数等于**实际 provider 文本**的码点数，合计=四段和；
 * hook context 的文本必须与"规则前缀 + 召回前缀 + 提示行"逐字节一致（升级不改变注入内容）。
 * 不允许只测 200/只测 mock：这里读的就是 DSH 会拼进 system-reminder 的那两段文本。
 */
import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installHook, CONTEXT_NAME } from '../../src/host/hook.js'
import { installProfileContext, PROFILE_CONTEXT_NAME } from '../../src/host/profile-context.js'
import { lastInjection, resetInjectionStats } from '../../src/host/inject-stats.js'
import { charCount } from '../../src/shared/text-chars.js'
import { writeRule } from '../../src/core/rule-store.js'

afterEach(() => resetInjectionStats())

/** 多监听器 fake ctx：按注册顺序 compose waterfall（与 DSH 的 next() 语义一致）。 */
function fakeCtx() {
  const handlers = {}
  const contexts = {}
  const ctx = {
    on(event, fn) {
      if (!handlers[event]) handlers[event] = []
      handlers[event].push(fn)
      return () => { handlers[event] = handlers[event].filter((item) => item !== fn) }
    },
    systemPrompt: {
      context(def) {
        contexts[def.name] = def
        return () => { delete contexts[def.name] }
      },
    },
    effect(fn) { return fn() },
    get() { return null },
  }
  /** @param {any} payload @returns {Promise<any>} */
  const runPre = async (payload) => {
    const list = handlers['agent/pre-step'] || []
    const call = (index) => (index >= list.length
      ? Promise.resolve({ kind: 'enter' })
      : list[index](payload, () => call(index + 1)))
    return call(0)
  }
  return { ctx, contexts, runPre }
}

function freshRules(t) {
  const home = mkdtempSync(join(tmpdir(), 'whale-ledger-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const rulesDir = join(home, 'rules')
  mkdirSync(rulesDir, { recursive: true })
  writeRule(rulesDir, {
    front: {
      key: 'rule-audit-log', type: 'rule', number: 1, priority: 'P1', scope: 'workspace:/work/ws',
      role: '', modality: 'must', action: '', object: '', conditions: [], exceptions: [],
      status: 'active', merged_into: '', superseded_by: '', created: '2026-12-13', updated: '2026-12-13',
      version: 1, origin: 'unit',
    },
    text: '必须保留审计日志；出错先查日志再改代码。',
  }, { git: false })
  return rulesDir
}

function configOf(rulesDir) {
  return {
    identity: { mode: 'fixed', userId: 'u1', roleId: '', workspace: '' },
    recall: { enabled: true, maxHits: 5, timeoutMs: 1000, charBudget: 1500 },
    rules: { enabled: true, dir: rulesDir, askMode: 'off', llm: false },
  }
}

function payloadOf(text, turn, step) {
  return {
    agent: { session: { id: 's1', header: { cwd: '/work/ws' } } },
    turn,
    step,
    messages: text ? [{ source: { kind: 'user' }, content: [{ type: 'text', text }] }] : [],
  }
}

function profileBackend() {
  return {
    async profileLayers() {
      return {
        user: [{ id: 'n1', text: '偏好：先给结论再给证据。', layer: 'user' }],
        lesson: [{ id: 'n2', text: '教训：动库前先备份。', layer: 'lesson' }],
        fact: [{ id: 'n3', text: '事实：DSH 只由厂长重启。', layer: 'fact' }],
      }
    },
  }
}

function contextText(contexts, name) {
  return contexts[name].text({ scope: { session: { id: 's1' } } })
}

test('对账：首轮两步 + 次轮一步，四段字数等于两段 provider 文本的实际码点', async (t) => {
  const rulesDir = freshRules(t)
  const config = configOf(rulesDir)
  const { ctx, contexts, runPre } = fakeCtx()
  const recallPrefix = '【你想到的旧事】\n- [important/self] 某条旧事。'
  const hook = installHook(ctx, {
    backend: { async recall() { return { prefix: recallPrefix, hits: 1 } } },
    config,
  })
  const profile = installProfileContext({
    ctx, backend: profileBackend(), log: () => {},
    getIdentityCfg: () => config.identity,
    getIdentityHint: () => null,
    getHostUserId: () => 'u1',
  })
  t.after(() => { hook.dispose(); profile.dispose() })

  // turn 1 / step 1：规则 + 召回 + 画像
  await runPre(payloadOf('聊聊今天的安排', 1, 1))
  const hookText1 = contextText(contexts, CONTEXT_NAME)
  const profileText1 = contextText(contexts, PROFILE_CONTEXT_NAME)
  const ledger1 = lastInjection({ sessionId: 's1' })
  const ruleLine = '【规则·workspace:/work/ws】必须保留审计日志；出错先查日志再改代码。'
  assert.equal(hookText1, `${ruleLine}\n${recallPrefix}`, '注入内容必须与"规则+召回"逐字节一致')
  assert.equal(ledger1.rulesChars, charCount(ruleLine))
  assert.equal(ledger1.recallChars, charCount(recallPrefix))
  assert.equal(ledger1.profileChars, charCount(profileText1))
  assert.equal(ledger1.noticeChars, 0)
  assert.equal(ledger1.totalChars, ledger1.rulesChars + ledger1.recallChars + ledger1.profileChars)

  // turn 1 / step 2（工具步：没有新用户消息 → 不召回；规则吃缓存；画像仍在）
  await runPre(payloadOf('', 1, 2))
  const hookText2 = contextText(contexts, CONTEXT_NAME)
  const ledger2 = lastInjection({ sessionId: 's1' })
  assert.equal(hookText2, ruleLine, '工具步只注入规则，不得带上一轮召回')
  assert.equal(ledger2.recallChars, 0)
  assert.equal(ledger2.profileChars, charCount(profileText1), '首轮每一步都在注入画像')
  assert.equal(ledger2.totalChars, ledger2.rulesChars + ledger2.profileChars)

  // turn 2 / step 1：画像已 retire → 0；召回照常
  await runPre(payloadOf('再问一件事', 2, 1))
  const ledger3 = lastInjection({ sessionId: 's1' })
  assert.equal(ledger3.turn, 2)
  assert.equal(ledger3.profileChars, 0, '次轮起画像不再注入，总账必须记 0')
  assert.equal(ledger3.recallChars, charCount(recallPrefix))
  assert.equal(ledger3.totalChars, ledger3.rulesChars + ledger3.recallChars)
  assert.equal(contextText(contexts, PROFILE_CONTEXT_NAME), '', '次轮 provider 文本为空')
})

test('提示行入账：规则类问句的提案询问与规则/召回同段注入，noticeChars 对得上', async (t) => {
  const rulesDir = freshRules(t)
  const config = configOf(rulesDir)
  config.rules.askMode = 'panel+chat'
  const { ctx, contexts, runPre } = fakeCtx()
  const hook = installHook(ctx, {
    backend: { async recall() { return { prefix: '', hits: 0 } } },
    config,
    log: () => {},
  })
  t.after(() => hook.dispose())

  await runPre(payloadOf('以后都别删源文件', 1, 1))
  const hookText = contextText(contexts, CONTEXT_NAME)
  const askLine = hookText.split('\n').find((line) => line.startsWith('【规则候选】'))
  assert.ok(askLine, `提案询问行必须在本步注入文本里：${JSON.stringify(hookText)}`)
  const ledger = lastInjection({ sessionId: 's1' })
  assert.equal(ledger.noticeChars, charCount(askLine), '提示行字数必须与注入文本一致')
  assert.equal(ledger.totalChars, ledger.rulesChars + ledger.noticeChars)
  assert.ok(hookText.startsWith('【规则·'), '规则在前，提示在末尾')
})
