/**
 * 职责：向量存储与状态机（`nodes.embedding`/`vector_state` + `vector_meta`）。
 * 依赖方向：core/embed → core/backend/base（identityFilter）；不 import host。
 *
 * 状态机：`none`（未开启）→ `pending`（待回填）→ `ready` / `failed`。
 * 换模型/维度：`vector_meta` 记 `model+dim`，不一致 → 全量 ready 置 pending 重算。
 */
import { identityFilter } from '../../shared/identity-filter.js'

/** 失败重试上限：超过即停在 failed（面板可见），不无限重试烧算力。 */
export const MAX_VECTOR_ATTEMPTS = 3

/**
 * 建 `vector_meta`（幂等；旧库首次打开时补表）。
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function ensureVectorMeta(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS vector_meta (
    node_id   TEXT PRIMARY KEY,
    model     TEXT NOT NULL,
    dim       INTEGER NOT NULL,
    attempts  INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  )`)
  db.exec('CREATE INDEX IF NOT EXISTS idx_vector_meta_model ON vector_meta(model, dim)')
}

/**
 * Float32Array → BLOB（拷贝，避免 Buffer pool 共享可变内存）。
 * @param {Float32Array} vec
 * @returns {Buffer}
 */
export function serializeVector(vec) {
  const copy = new Float32Array(vec.length)
  copy.set(vec)
  return Buffer.from(copy.buffer)
}

/**
 * BLOB → Float32Array；非 4 字节对齐/空值返回 null（坏行不参与余弦）。
 * @param {unknown} blob
 * @returns {Float32Array|null}
 */
export function deserializeVector(blob) {
  if (!blob) return null
  const buf = Buffer.isBuffer(blob) ? blob : Buffer.from(blob)
  if (!buf.length || buf.length % 4 !== 0) return null
  const copy = new Uint8Array(buf.length)
  copy.set(buf)
  return new Float32Array(copy.buffer)
}

/**
 * 余弦相似度（向量按 embedding 模型输出，已近似单位长度；这里仍除范数保证正确）。
 * @param {Float32Array} a
 * @param {Float32Array} b
 * @returns {number} -1..1；维度不一致返回 -1（不可用）
 */
export function cosine(a, b) {
  if (!a || !b || a.length !== b.length || a.length === 0) return -1
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i]
    na += a[i] * a[i]
    nb += b[i] * b[i]
  }
  if (na === 0 || nb === 0) return -1
  return dot / (Math.sqrt(na) * Math.sqrt(nb))
}

/**
 * 取一批待回填节点（active，vector_state in none/pending，且未到失败上限）。
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ limit?: number }} [opts]
 * @returns {Array<{ id:string, text:string }>}
 */
export function pendingRows(db, { limit = 16 } = {}) {
  ensureVectorMeta(db)
  const n = Math.max(1, Math.min(500, Math.trunc(Number(limit) || 16)))
  return db.prepare(`SELECT n.id, n.text
    FROM nodes n
    LEFT JOIN vector_meta m ON m.node_id = n.id
    WHERE n.status='active' AND n.vector_state IN ('none','pending')
      AND COALESCE(m.attempts, 0) < ?
    ORDER BY n.updated_at ASC
    LIMIT ?`).all(MAX_VECTOR_ATTEMPTS, n)
}

/**
 * 取同身份可参与语义召回的行（ready + 有 embedding）。
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ identity?: object|null, limit?: number }} [opts]
 * @returns {Array<{ id:string, embedding:Buffer, level:string, memory_type:string, source:string, created_at:number, last_hit_at:number, context_note:string }>}
 */
export function readyRows(db, { identity = null, limit = 2000 } = {}) {
  const filter = identityFilter(identity)
  const n = Math.max(1, Math.min(10000, Math.trunc(Number(limit) || 2000)))
  return db.prepare(`SELECT id, embedding, level, memory_type, source, created_at, last_hit_at, context_note
    FROM nodes
    WHERE status='active' AND vector_state='ready' AND embedding IS NOT NULL
      AND (origin IS NULL OR origin NOT LIKE 'rule:%')${filter.sql ? ' AND ' + filter.sql : ''}
    LIMIT ?`).all(...filter.params, n)
}

/**
 * 写一批向量（单事务）：nodes 置 ready + vector_meta upsert。
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ model:string, dim:number, items:Array<{id:string, vector:Float32Array}> }} batch
 * @returns {{ written:number }}
 */
export function writeVectors(db, { model, dim, items }) {
  ensureVectorMeta(db)
  let written = 0
  db.exec('BEGIN IMMEDIATE')
  try {
    const upd = db.prepare(`UPDATE nodes SET embedding=?, vector_state='ready' WHERE id=?`)
    const upsert = db.prepare(`INSERT INTO vector_meta (node_id,model,dim,attempts,updated_at)
      VALUES (?,?,?,0,?)
      ON CONFLICT(node_id) DO UPDATE SET model=excluded.model, dim=excluded.dim, attempts=0, updated_at=excluded.updated_at`)
    const ts = Math.floor(Date.now() / 1000)
    for (const it of items) {
      const info = upd.run(serializeVector(it.vector), String(it.id))
      if (Number(info?.changes || 0) === 0) continue
      upsert.run(String(it.id), String(model), Number(dim), ts)
      written += 1
    }
    db.exec('COMMIT')
  } catch (err) {
    try { db.exec('ROLLBACK') } catch { /* noop */ }
    throw err
  }
  return { written }
}

/**
 * 标记失败（attempts+1，状态 failed；到上限后由 pendingRows 跳过）。
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string[]} ids
 */
export function markFailed(db, ids) {
  if (!ids.length) return
  ensureVectorMeta(db)
  const ts = Math.floor(Date.now() / 1000)
  db.exec('BEGIN IMMEDIATE')
  try {
    // attempts+1 后：未到上限仍回 pending（可重试），到上限才 failed（面板可见、不再取批）。
    const bump = db.prepare(`INSERT INTO vector_meta (node_id,model,dim,attempts,updated_at)
      VALUES (?, '', 0, 1, ?)
      ON CONFLICT(node_id) DO UPDATE SET attempts=vector_meta.attempts+1, updated_at=excluded.updated_at`)
    const setState = db.prepare(`UPDATE nodes SET vector_state = CASE
      WHEN COALESCE((SELECT attempts FROM vector_meta WHERE node_id = nodes.id), 0) >= ? THEN 'failed'
      ELSE 'pending' END
      WHERE id=?`)
    for (const id of ids) {
      bump.run(String(id), ts)
      setState.run(MAX_VECTOR_ATTEMPTS, String(id))
    }
    db.exec('COMMIT')
  } catch (err) {
    try { db.exec('ROLLBACK') } catch { /* noop */ }
    throw err
  }
}

/**
 * 显式重试失败项（手动「立即回填」时调用）：attempts 清零 + 状态回 pending。
 * 只在人工动作里用；自动 maintenance 不调用，避免无限重试烧算力。
 * @param {import('node:sqlite').DatabaseSync} db
 * @returns {{ retried:number }}
 */
export function retryFailedVectors(db) {
  ensureVectorMeta(db)
  let retried = 0
  db.exec('BEGIN IMMEDIATE')
  try {
    const info = db.prepare("UPDATE nodes SET vector_state='pending' WHERE status='active' AND vector_state='failed'").run()
    retried = Number(info?.changes || 0)
    db.prepare("UPDATE vector_meta SET attempts=0 WHERE node_id IN (SELECT id FROM nodes WHERE vector_state='pending')").run()
    db.exec('COMMIT')
  } catch (err) {
    try { db.exec('ROLLBACK') } catch { /* noop */ }
    throw err
  }
  return { retried }
}

/**
 * 清指定节点的向量元数据（MERGE 改正文后必须清零 attempts，否则失败过的节点会被永久跳过）。
 * 不 BEGIN：调用方通常已在事务里（writer.process 的 MERGE）。
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string[]} ids
 */
export function resetVectorMetaFor(db, ids) {
  if (!Array.isArray(ids) || ids.length === 0) return
  ensureVectorMeta(db)
  const placeholders = ids.map(() => '?').join(',')
  db.prepare(`DELETE FROM vector_meta WHERE node_id IN (${placeholders})`).run(...ids.map(String))
}

/**
 * 当前库的向量模型/维度（取多数行；空库返回 null）。
 * @param {import('node:sqlite').DatabaseSync} db
 * @returns {{ model:string, dim:number }|null}
 */
export function currentVectorMeta(db) {
  ensureVectorMeta(db)
  const row = db.prepare(`SELECT model, dim, count(*) AS n FROM vector_meta
    GROUP BY model, dim ORDER BY n DESC LIMIT 1`).get()
  if (!row || !row.model) return null
  return { model: String(row.model), dim: Number(row.dim) }
}

/**
 * 换模型/维度：现有 ready/failed 全部置 pending 重算（清 embedding、清 meta）。
 * 判据：`currentVectorMeta` 与目标不一致才调用；同模型不重算。
 * @param {import('node:sqlite').DatabaseSync} db
 * @returns {{ reset:number }}
 */
export function resetVectorsForModel(db) {
  ensureVectorMeta(db)
  let reset = 0
  db.exec('BEGIN IMMEDIATE')
  try {
    const info = db.prepare(`UPDATE nodes SET vector_state='pending', embedding=NULL
      WHERE status='active' AND vector_state IN ('ready','failed')`).run()
    reset += Number(info?.changes || 0)
    db.exec('DELETE FROM vector_meta')
    db.exec('COMMIT')
  } catch (err) {
    try { db.exec('ROLLBACK') } catch { /* noop */ }
    throw err
  }
  return { reset }
}

/**
 * 健康位（/stats 用）：embed 未开启返回 null（不扫全表）；开启时补 meta 表并返回计数。
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {boolean} enabled
 * @returns {{ pending:number, ready:number, failed:number }|null}
 */
export function vectorHealth(db, enabled) {
  if (!enabled) return null
  try {
    ensureVectorMeta(db)
    return vectorCounts(db)
  } catch {
    return null
  }
}

/**
 * 观测计数：pending/ready/failed（面板与 /stats 用）。
 * @param {import('node:sqlite').DatabaseSync} db
 * @returns {{ pending:number, ready:number, failed:number }}
 */
export function vectorCounts(db) {
  ensureVectorMeta(db)
  const one = (sql) => Number(db.prepare(sql).get()?.n || 0)
  return {
    pending: one("SELECT count(*) AS n FROM nodes WHERE status='active' AND vector_state IN ('none','pending')"),
    ready: one("SELECT count(*) AS n FROM nodes WHERE status='active' AND vector_state='ready'"),
    failed: one("SELECT count(*) AS n FROM nodes WHERE status='active' AND vector_state='failed'"),
  }
}
