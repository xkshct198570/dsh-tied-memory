/**
 * W-01 真宿主 E2E：显式收尾 → 模型返回 usage → run 落 token → /wrap/status 与报告都可见。
 *
 * 这条用例专门锁“执行期 run 快照过期”类死链：报告必须读刷新后的 run，
 * 不能拿开始执行时的旧对象（否则 token 永远写不进报告）。
 */
import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import http from 'node:http'
import { Context } from '@deepseek-ai/cordis'
import { apply } from '../../index.js'
import { openDb, closeDb } from '../../src/core/db.js'

const noopDisposer = () => () => {}

function hostContext() {
  const ctx = new Context()
  const calls = { routes: null }
  ctx.provide('webServer', { host: '127.0.0.1', register(route) { calls.routes = route; return noopDisposer() } })
  ctx.provide('systemPrompt', { section: () => noopDisposer(), context: () => noopDisposer() })
  ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'p-test', model: 'm-test' }) })
  ctx.provide('llm', {
    stream: async function* () {
      yield { type: 'text-delta', text: JSON.stringify({
        summary: '端口改为 4090',
        items: [{ kind: 'lesson', text: '端口改为 4090 并记录', evidence: '端口改成 4090', confidence: 0.9, tags: [] }],
      }) }
      yield { type: 'usage', usage: { inputTokens: 11, outputTokens: 4, cacheReadTokens: 2 } }
    },
  })
  return { ctx, calls }
}

test('W-01 E2E：run token 落到 status 与报告 Markdown', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'whale-token-e2e-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  mock.method(console, 'log', () => {})

  const { ctx, calls } = hostContext()
  apply(ctx, {
    dataDir: home,
    backend: { mode: 'local' },
    identity: { mode: 'fixed', userId: 'u1', roleId: '', workspace: '' },
    recall: { enabled: false },
    write: { enabled: true, reviewMode: 'shadow' },
    rules: { enabled: false },
    wrap: { enabled: true, report: true },
  })
  const server = http.createServer(calls.routes.handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  t.after(async () => { await new Promise((resolve) => server.close(resolve)) })

  const session = { id: 'token-s1', header: { cwd: home } }
  const event = (seq, type, data) => ({ type, seq, time: seq, data })
  const userMsg = (text) => ({ role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } })
  ctx.emit('session/event', session, event(1, 'turn/start', { turn: 1 }))
  ctx.emit('session/event', session, event(2, 'user/message', userMsg('收尾一下：端口改成 4090')))
  ctx.emit('session/event', session, event(3, 'assistant/message', {
    turn: 1, step: 1,
    message: { role: 'assistant', content: [{ type: 'text', text: '好，端口改成 4090。' }], source: { kind: 'model' } },
    stream: [],
  }))
  await ctx.waterfall('agent/pre-step', {
    agent: { session }, messages: [userMsg('收尾一下：端口改成 4090')], signal: new AbortController().signal,
  }, async () => ({ kind: 'enter' }))
  // 显式收尾由 turn-stopping 触发（与真宿主同路径）。
  ctx.emit('agent/turn-stopping', { agent: { session } })

  const db = openDb(home)
  t.after(() => closeDb(db))
  let row = null
  for (let i = 0; i < 120; i += 1) {
    row = db.prepare("SELECT * FROM wrap_runs WHERE session_id='token-s1' ORDER BY id DESC LIMIT 1").get()
    if (row && ['done', 'failed', 'skipped'].includes(String(row.state))) break
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  assert.ok(row, '必须建 run')
  assert.equal(row.state, 'done', `run 必须成功（实际 ${row.state} / ${row.error}）`)
  assert.equal(row.tokens_in, 11)
  assert.equal(row.tokens_out, 4)
  assert.equal(row.tokens_cache_read, 2)

  const status = await (await fetch(base + '/whale-memory/api/wrap/status')).json()
  assert.deepEqual(status.latest.tokens, { in: 11, out: 4, cacheRead: 2, cacheWrite: null, total: 17 })
  assert.deepEqual(status.recent[0].tokens, status.latest.tokens, 'recent 与 latest 同口径')

  assert.ok(row.report_path && existsSync(row.report_path), `报告必须落盘：${row.report_path}`)
  const report = readFileSync(row.report_path, 'utf8')
  assert.match(report, /模型用量: 输入 11 · 输出 4 · 缓存读 2 · 缓存写 0 · 合计 17/)
})
