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
  invalidateVectorsFor, markFailed, pendingRows, resetVectorsForModel, serializeVector,
  vectorBackoffSeconds, vectorCounts, writeVectors,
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

test('失败标记：attempts+1、节点级退避窗口，到上限才 failed 且不再取批', (t) => {
  const db = freshDb(t)
  ensureVectorMeta(db)
  const id = node(db, '会失败的节点')
  const far = 2_000_000_000 // 退避已到的未来时刻
  for (let i = 1; i <= MAX_VECTOR_ATTEMPTS; i += 1) {
    markFailed(db, [id])
    const rows = pendingRows(db, { limit: 16, now: far })
    assert.equal(rows.some((r) => r.id === id), i < MAX_VECTOR_ATTEMPTS, `attempt ${i}`)
  }
  const meta = db.prepare('SELECT attempts, next_at FROM vector_meta WHERE node_id=?').get(id)
  assert.equal(Number(meta.attempts), MAX_VECTOR_ATTEMPTS)
  assert.equal(db.prepare('SELECT vector_state FROM nodes WHERE id=?').get(id).vector_state, 'failed')
  // 退避未到：同一节点不会立刻被重取（避免 60s catch-up 打穿坏端点）。
  assert.ok(Number(meta.next_at) > 0)
})

test('节点退避：首败 30s，按 2 倍增长并封顶 1800s', () => {
  assert.equal(vectorBackoffSeconds(1), 30)
  assert.equal(vectorBackoffSeconds(2), 60)
  assert.equal(vectorBackoffSeconds(5), 480)
  assert.equal(vectorBackoffSeconds(9), 1800)
})

test('invalidateVectorsFor：改写正文后清旧向量；开关关置 none、开置 pending（B4）', (t) => {
  const db = freshDb(t)
  ensureVectorMeta(db)
  const id = node(db, '失败后改正文的节点')
  for (let i = 0; i < MAX_VECTOR_ATTEMPTS; i += 1) markFailed(db, [id])
  assert.equal(pendingRows(db, { limit: 16, now: 2_000_000_000 }).some((r) => r.id === id), false, '到上限后应跳过')
  // 开关关：只清数据面（none），不留旧向量；再次开启时不会拿旧文本向量。
  assert.equal(invalidateVectorsFor(db, [id], { enabled: false }), 1)
  assert.equal(db.prepare('SELECT vector_state, embedding FROM nodes WHERE id=?').get(id).vector_state, 'none')
  assert.equal(db.prepare('SELECT count(*) AS n FROM vector_meta WHERE node_id=?').get(id).n, 0)
  // 开关开：pending，且立刻重新进回填批（attempts 已清零）。
  assert.equal(invalidateVectorsFor(db, [id], { enabled: true }), 1)
  assert.equal(db.prepare('SELECT vector_state FROM nodes WHERE id=?').get(id).vector_state, 'pending')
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
