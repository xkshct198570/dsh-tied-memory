/**
 * 检索：episodic 意图的 CJK 长片段部分匹配（autoMemory 追问闭环的硬依赖）。
 * 非 episodic 意图、ASCII/标识符/IP 必须保持旧口径。
 */
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openDb, closeDb, now } from '../../src/core/db.js'
import { bigrams, contentHash } from '../../src/core/tokenize.js'
import { search } from '../../src/core/search.js'
import { buildPlan } from '../../src/core/queryplan.js'
import { termCredit } from '../../src/core/term-match.js'

const IDENT = { userId: 'u1', roleId: '', workspace: '/w' }
let dir
let db

function addNode(id, text, extra = {}) {
  const ts = now()
  db.prepare(`INSERT INTO nodes
    (id,text,text_hash,text_bigrams,level,memory_type,source,status,
     role_id,user_id,workspace,tags,context_note,weight,pinned,layer,hits,vector_state,origin,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,'active','',?,?,'[]','',1,0,?,0,'none',?,?,?)`).run(
    id, text, contentHash(text), bigrams(text),
    extra.level ?? 'important', extra.type ?? 'episodic', extra.source ?? 'self',
    IDENT.userId, IDENT.workspace, extra.layer ?? 'fact', extra.origin ?? 'auto-memory', ts, ts,
  )
}

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'whale-episodic-match-'))
  db = openDb(dir)
  addNode('n1', '2026-12-09 评审合同文档，发现付款条款缺少违约罚则（严重问题，高风险）')
  addNode('n2', 'rdclientax.dll 报错 0xc000007b', { type: 'procedural', origin: 'session-wrap' })
})

after(() => {
  closeDb(db)
  if (dir) rmSync(dir, { recursive: true, force: true })
})

test('自然追问命中含结论的 episode（原口径 rel=0.50 以下会被门挡）', () => {
  const queries = [
    '你记得我前几天处理的文档有发现什么严重的问题吗？',
    '前几天那份文档的严重问题是什么',
    '上次合同评审发现的严重问题还记得吗',
    '我前几天处理的那份合同有什么问题',
  ]
  for (const query of queries) {
    const plan = buildPlan(query)
    assert.equal(plan.intent, 'episodic', `意图必须识别为 episodic：${query}`)
    const out = search(db, { query, identity: IDENT, minRel: 0.34 })
    assert.equal(out.hits.some((hit) => hit.id === 'n1'), true, `未命中：${query} / ${JSON.stringify(out)}`)
  }
})

test('控制组：同一问句去掉 episodic 线索后不靠部分匹配兜底', () => {
  const query = '文档有发现严重问题是什么'
  const plan = buildPlan(query)
  assert.equal(plan.intent, null)
  const out = search(db, { query, identity: IDENT, minRel: 0.34 })
  assert.equal(out.hits.length, 0, `非 episodic 意图不得启用部分匹配：${JSON.stringify(out.hits)}`)
})

test('标识符/IP 不做部分匹配：episodic 意图下仍按整段命中', () => {
  const hit = search(db, { query: '记得 rdclientax.dll 报错是什么', identity: IDENT, minRel: 0.34 })
  assert.equal(hit.hits.some((row) => row.id === 'n2'), true)
  // 注：标识符的“整段 substring”命中是旧口径（rdclientax.dll 包含 rdclienta），不属于本功能改动；
  // 这里只用纯函数断言 ASCII 不走 bigram 部分匹配，避免把旧行为误当新回归。
  const miss = search(db, { query: '记得 rdclientzzz 报错是什么', identity: IDENT, minRel: 0.34 })
  assert.equal(miss.hits.some((row) => row.id === 'n2'), false, '无关标识符不得靠部分匹配命中')
})

test('termCredit 纯函数：整段/部分/不足覆盖率', () => {
  assert.deepEqual(termCredit({ text: '严重问题', weight: 1 }, '严重问题'), { credit: 1, exact: true, partial: false })
  const partial = termCredit({ text: '文档有发现严重', weight: 1 }, '文档…发现…严重问题', { intent: 'episodic' })
  assert.equal(partial.partial, true)
  assert.ok(partial.credit > 0 && partial.credit < 1)
  assert.equal(termCredit({ text: '文档有发现严重', weight: 1 }, '文档…发现…严重问题', { intent: null }).credit, 0)
  assert.equal(termCredit({ text: 'abcd', weight: 1 }, 'ab', { intent: 'episodic' }).credit, 0, 'ASCII 不做部分匹配')
})
