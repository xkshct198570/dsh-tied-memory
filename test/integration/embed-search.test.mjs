/**
 * 语义融合集成测试：queryVector 只在显式传入时生效；纯语义新增、余弦阈值、维度不匹配跳过。
 * 用临时真库 + 真实 search()，断言 hits 产物（铁律 4）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeDb, openDb } from '../../src/core/db.js'
import { search } from '../../src/core/search.js'
import { insertNodeRow } from '../../src/core/writer/process.js'
import { writeVectors } from '../../src/core/embed/store.js'

function freshDb(t) {
  const dir = mkdtempSync(join(tmpdir(), 'whale-fuse-'))
  const db = openDb(dir)
  t.after(() => { try { closeDb(db) } catch { /* already closed */ } rmSync(dir, { recursive: true, force: true }) })
  return db
}

let seq = 0
function node(db, text, vectorState = 'pending') {
  seq += 1
  return insertNodeRow(db, { identity: { userId: 'u1', roleId: '', workspace: 'w1' }, source: 'self', origin: 'test' }, text, {
    ts: 1000 + seq, validAt: 1000 + seq, source: 'self', origin: 'test',
    level: 'normal', memoryType: 'semantic', layer: null, expiredAt: null, vectorState,
  })
}

test('无 queryVector：语义 ready 节点不因向量进结果（0.8.3 行为）', (t) => {
  const db = freshDb(t)
  const lit = node(db, '门禁失败不得发布')
  const sem = node(db, '流水线红灯时不要上线')
  writeVectors(db, { model: 'm', dim: 2, items: [{ id: sem, vector: new Float32Array([1, 0]) }] })
  const out = search(db, { query: '门禁失败', limit: 5, minRel: 0 })
  assert.ok(out.hits.some((h) => h.id === lit))
  assert.ok(!out.hits.some((h) => h.id === sem))
})

test('有 queryVector：纯语义节点进结果并标 path=semantic/vec', (t) => {
  const db = freshDb(t)
  const sem = node(db, '流水线红灯时不要上线')
  writeVectors(db, { model: 'm', dim: 2, items: [{ id: sem, vector: new Float32Array([1, 0]) }] })
  const out = search(db, {
    query: '门禁', limit: 5, minRel: 0,
    queryVector: new Float32Array([1, 0]), embedMinCos: 0.55,
  })
  const hit = out.hits.find((h) => h.id === sem)
  assert.ok(hit, 'semantic node should be recalled')
  assert.equal(hit.components.path, 'semantic')
  assert.ok(hit.components.vec > 0.9)
})

test('余弦低于 embedMinCos 的节点不进', (t) => {
  const db = freshDb(t)
  const sem = node(db, '完全无关的旧事')
  writeVectors(db, { model: 'm', dim: 2, items: [{ id: sem, vector: new Float32Array([0, 1]) }] })
  const out = search(db, {
    query: '门禁', limit: 5, minRel: 0,
    queryVector: new Float32Array([1, 0]), embedMinCos: 0.9,
  })
  assert.ok(!out.hits.some((h) => h.id === sem))
})

test('已命中节点语义加权：score 变大且 vec 有值', (t) => {
  const db = freshDb(t)
  const lit = node(db, '门禁失败不得发布')
  writeVectors(db, { model: 'm', dim: 2, items: [{ id: lit, vector: new Float32Array([1, 0]) }] })
  const plain = search(db, { query: '门禁失败', limit: 5, minRel: 0 }).hits.find((h) => h.id === lit)
  const fused = search(db, {
    query: '门禁失败', limit: 5, minRel: 0,
    queryVector: new Float32Array([1, 0]), embedMinCos: 0.5,
  }).hits.find((h) => h.id === lit)
  assert.ok(fused.score > plain.score)
  assert.ok(fused.components.vec > 0.9)
})

test('维度不匹配的向量被跳过，不抛错', (t) => {
  const db = freshDb(t)
  const sem = node(db, '维度不同的节点')
  writeVectors(db, { model: 'm', dim: 3, items: [{ id: sem, vector: new Float32Array([1, 0, 0]) }] })
  const out = search(db, {
    query: '门禁', limit: 5, minRel: 0,
    queryVector: new Float32Array([1, 0]), embedMinCos: 0.1,
  })
  assert.ok(Array.isArray(out.hits))
})
