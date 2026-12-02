/**
 * 向量存储/状态机单测：回填批、写 BLOB、失败计数、换模型重置、序列化往返、余弦。
 * 用临时 DSH_HOME 目录建真库（schema v8），断言库表真实产物（铁律 4）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeDb, openDb } from '../../src/core/db.js'
import { insertNodeRow } from '../../src/core/writer/process.js'
import {
  MAX_VECTOR_ATTEMPTS, cosine, currentVectorMeta, deserializeVector, ensureVectorMeta,
  markFailed, pendingRows, resetVectorMetaFor, resetVectorsForModel, serializeVector, vectorCounts, writeVectors,
} from '../../src/core/embed/store.js'

function freshDb(t) {
  const dir = mkdtempSync(join(tmpdir(), 'whale-embed-'))
  const db = openDb(dir)
  t.after(() => { try { closeDb(db) } catch { /* already closed */ } rmSync(dir, { recursive: true, force: true }) })
  return db
}

let seq = 0
function node(db, text, vectorState = 'pending') {
  seq += 1
  return insertNodeRow(db, { identity: { userId: 'u1', roleId: '', workspace: 'w1' }, source: 'self', origin: 'test' }, text, {
    ts: 1000 + seq, validAt: 1000 + seq, source: 'self', origin: 'test',
    level: 'normal', memoryType: 'semantic', layer: 'fact', expiredAt: null, vectorState,
  })
}

test('pending→write→ready：BLOB 可反序列化，meta 记模型/维度', (t) => {
  const db = freshDb(t)
  ensureVectorMeta(db)
  const id = node(db, '语义节点一')
  assert.deepEqual(pendingRows(db, { limit: 16 }).map((r) => r.id), [id])

  const { written } = writeVectors(db, { model: 'm1', dim: 3, items: [{ id, vector: new Float32Array([0.1, 0.2, 0.3]) }] })
  assert.equal(written, 1)
  const row = db.prepare('SELECT embedding, vector_state FROM nodes WHERE id=?').get(id)
  assert.equal(row.vector_state, 'ready')
  const vec = deserializeVector(row.embedding)
  assert.deepEqual(Array.from(vec), [Math.fround(0.1), Math.fround(0.2), Math.fround(0.3)])
  assert.deepEqual(currentVectorMeta(db), { model: 'm1', dim: 3 })
  assert.deepEqual(vectorCounts(db), { pending: 0, ready: 1, failed: 0 })
})

test('序列化往返逐位一致', () => {
  const vec = new Float32Array([1.5, -2.25, 0, 3.125])
  const back = deserializeVector(serializeVector(vec))
  assert.deepEqual(Array.from(back), Array.from(vec))
  assert.equal(deserializeVector(Buffer.from([1, 2, 3])), null)
})

test('余弦：同向 1、正交 0、维度不一致 -1', () => {
  assert.equal(cosine(new Float32Array([1, 0]), new Float32Array([2, 0])), 1)
  assert.equal(cosine(new Float32Array([1, 0]), new Float32Array([0, 2])), 0)
  assert.equal(cosine(new Float32Array([1, 0]), new Float32Array([1, 0, 0])), -1)
})

test('失败标记：attempts+1，到上限后不再取批', (t) => {
  const db = freshDb(t)
  ensureVectorMeta(db)
  const id = node(db, '会失败的节点')
  for (let i = 1; i <= MAX_VECTOR_ATTEMPTS; i += 1) {
    markFailed(db, [id])
    const rows = pendingRows(db, { limit: 16 })
    assert.equal(rows.some((r) => r.id === id), i < MAX_VECTOR_ATTEMPTS, `attempt ${i}`)
  }
  const meta = db.prepare('SELECT attempts FROM vector_meta WHERE node_id=?').get(id)
  assert.equal(Number(meta.attempts), MAX_VECTOR_ATTEMPTS)
  assert.equal(db.prepare('SELECT vector_state FROM nodes WHERE id=?').get(id).vector_state, 'failed')
})

test('resetVectorMetaFor：清 attempts 后失败节点重新进 pending 批（MERGE 重算路径）', (t) => {
  const db = freshDb(t)
  ensureVectorMeta(db)
  const id = node(db, '失败后改正文的节点')
  for (let i = 0; i < MAX_VECTOR_ATTEMPTS; i += 1) markFailed(db, [id])
  assert.equal(pendingRows(db, { limit: 16 }).some((r) => r.id === id), false, '到上限后应跳过')
  resetVectorMetaFor(db, [id])
  db.prepare("UPDATE nodes SET vector_state='pending' WHERE id=?").run(id)
  assert.equal(pendingRows(db, { limit: 16 }).some((r) => r.id === id), true, '清零 attempts 后应重新可回填')
})

test('换模型重置：ready/failed 全部回 pending，meta 清空', (t) => {
  const db = freshDb(t)
  ensureVectorMeta(db)
  const a = node(db, '节点A')
  const b = node(db, '节点B')
  writeVectors(db, { model: 'old', dim: 2, items: [{ id: a, vector: new Float32Array([1, 0]) }, { id: b, vector: new Float32Array([0, 1]) }] })
  const { reset } = resetVectorsForModel(db)
  assert.equal(reset, 2)
  assert.deepEqual(currentVectorMeta(db), null)
  assert.deepEqual(vectorCounts(db), { pending: 2, ready: 0, failed: 0 })
  assert.equal(db.prepare('SELECT count(*) AS n FROM nodes WHERE embedding IS NOT NULL').get().n, 0)
})
