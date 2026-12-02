/**
 * 语义同义判重（S3）单测：候选挑选 + decideWrite 只产审核候选、不自动合并。
 * 用临时真库 + 真 decideWrite，断言 action/reason 与正文不变（铁律 4）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeDb, openDb } from '../../src/core/db.js'
import { insertNodeRow } from '../../src/core/writer/process.js'
import { decideWrite } from '../../src/core/writer/decide.js'
import { pickSemanticCandidate } from '../../src/core/embed/semantic-judge.js'
import { writeVectors } from '../../src/core/embed/store.js'

function freshDb(t) {
  const dir = mkdtempSync(join(tmpdir(), 'whale-sjudge-'))
  const db = openDb(dir)
  t.after(() => { try { closeDb(db) } catch { /* closed */ } rmSync(dir, { recursive: true, force: true }) })
  return db
}

const IDENT = { userId: 'u1', roleId: '', workspace: 'w1' }
let seq = 0
function node(db, text) {
  seq += 1
  return insertNodeRow(db, { identity: IDENT, source: 'self', origin: 'test' }, text, {
    ts: 1000 + seq, validAt: 1000 + seq, source: 'self', origin: 'test',
    level: 'normal', memoryType: 'semantic', layer: null, expiredAt: null, vectorState: 'pending',
  })
}

function event(text, vector, extra = {}) {
  return {
    identity: IDENT, text, source: 'self', origin: 'test', level: 'normal',
    memory_type: 'semantic', tags: [], at: Date.now(),
    __semanticVector: vector ? new Float32Array(vector) : undefined,
    ...extra,
  }
}

test('pickSemanticCandidate：过阈值取最高余弦；维度不一致跳过', (t) => {
  const db = freshDb(t)
  const a = node(db, '流水线红灯时不要上线')
  const b = node(db, '完全无关的另一条')
  writeVectors(db, { model: 'm', dim: 2, items: [
    { id: a, vector: new Float32Array([1, 0]) },
    { id: b, vector: new Float32Array([0, 1]) },
  ] })
  const candidates = [{ id: a, text: '流水线红灯时不要上线' }, { id: b, text: '完全无关的另一条' }]
  const hit = pickSemanticCandidate({ db, candidates, vector: new Float32Array([1, 0]) })
  assert.equal(hit.row.id, a)
  assert.ok(hit.cos > 0.99)
  assert.equal(pickSemanticCandidate({ db, candidates, vector: new Float32Array([1, 0]), minCos: 1.0001 }), null)
  assert.equal(pickSemanticCandidate({ db, candidates, vector: new Float32Array([1, 0, 0]) }), null, '维度不一致不命中')
})

test('decideWrite：开关开 + 向量命中 → REVIEW paraphrase_suspect:semantic，不写正文', (t) => {
  const db = freshDb(t)
  const a = node(db, '流水线红灯时不要上线')
  writeVectors(db, { model: 'm', dim: 2, items: [{ id: a, vector: new Float32Array([1, 0]) }] })
  const incoming = '提交前必须跑完整套检查'
  const decision = decideWrite(db, event(incoming, [1, 0]), { semanticJudge: 'embed', reviewMode: 'auto' })
  assert.ok(['REVIEW', 'CANDIDATE'].includes(decision.action), `action=${decision.action}`)
  assert.match(String(decision.reason), /paraphrase_suspect:semantic/, 'reason 必须标语义同义')
  assert.equal(String(decision.targetId), a)
  // 节点正文未被改写（只产候选）。
  assert.equal(String(db.prepare('SELECT text FROM nodes WHERE id=?').get(a).text), '流水线红灯时不要上线')
})

test('decideWrite：开关关 → 不因向量触发语义审核', (t) => {
  const db = freshDb(t)
  const a = node(db, '流水线红灯时不要上线')
  writeVectors(db, { model: 'm', dim: 2, items: [{ id: a, vector: new Float32Array([1, 0]) }] })
  const decision = decideWrite(db, event('提交前必须跑完整套检查', [1, 0]), { semanticJudge: 'off', reviewMode: 'auto' })
  assert.notEqual(decision.reason, 'paraphrase_suspect:semantic')
})
