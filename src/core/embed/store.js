/**
 * 职责：向量存储与状态机（`nodes.embedding`/`vector_state` + `vector_meta`）。
 * 依赖方向：core/embed → core/backend/base（identityFilter）；不 import host。
 *
 * 状态机：`none`（未开启）→ `pending`（待回填）→ `ready` / `failed`。
 * 换模型/维度：`vector_meta` 记 `model+dim`，不一致 → 全量 ready 置 pending 重算。
 */
import { identityFilter } from '../../shared/identity-filter.js'

/** 失败重试上限：到上限才停在 failed（面板可见），不无限重试烧算力。 */
export const MAX_VECTOR_ATTEMPTS = 8
/**
 * 节点级重试退避（秒）：第 1 次失败后 30s，之后倍增，封顶 30 分钟。
 * 8 次 × 指数退避 ≈ 1 小时自动窗口：临时故障（Ollama 重启/端口配错后改回）能自愈；
 * 窗口外才停在 failed（面板可见，人工「立即回填」仍可清零重试）。
 * @param {number} attempts 已失败次数（≥1）
 * @returns {number}
 */
export function vectorBackoffSeconds(attempts) {
  const n = Math.max(1, Math.floor(Number(attempts) || 1))
  return Math.min(1800, 30 * (2 ** (n - 1)))
}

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
    updated_at INTEGER NOT NULL,
    next_at   INTEGER NOT NULL DEFAULT 0
  )`)
  // 旧库（0.10.1）没有 next_at：幂等补列（加法演进；不升 schema 版本，避免无谓整库迁移）。
  const cols = db.prepare('PRAGMA table_info(vector_meta)').all().map((row) => String(row.name))
  if (!cols.includes('next_at')) {
    db.exec('ALTER TABLE vector_meta ADD COLUMN next_at INTEGER NOT NULL DEFAULT 0')
  }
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
 * @param {{ limit?: number, now?: number }} [opts]
 * @returns {Array<{ id:string, text:string }>}
 */
export function pendingRows(db, { limit = 16, now = Date.now() / 1000 } = {}) {
  ensureVectorMeta(db)
  const n = Math.max(1, Math.min(500, Math.trunc(Number(limit) || 16)))
  const ts = Number.isFinite(Number(now)) ? Number(now) : Date.now() / 1000
  return db.prepare(`SELECT n.id, n.text
    FROM nodes n
    LEFT JOIN vector_meta m ON m.node_id = n.id
    WHERE n.status='active' AND n.vector_state IN ('none','pending')
      AND COALESCE(m.attempts, 0) < ?
      AND COALESCE(m.next_at, 0) <= ?
    ORDER BY n.updated_at ASC
    LIMIT ?`).all(MAX_VECTOR_ATTEMPTS, ts, n)
}

/**
 * 当前「已到退避窗口」的待回填数（catchup 入队判据，与 pendingRows 同一 SQL 条件）。
 * 为什么单独一个函数：pending 包含退避中的节点；只按 pending>0 入队会让 keeper 空跑 done job。
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ now?: number }} [opts]
 * @returns {number}
 */
export function duePendingCount(db, { now = Date.now() / 1000 } = {}) {
  ensureVectorMeta(db)
  const ts = Number.isFinite(Number(now)) ? Number(now) : Date.now() / 1000
  return Number(db.prepare(`SELECT count(*) AS n FROM nodes n
    LEFT JOIN vector_meta m ON m.node_id = n.id
    WHERE n.status='active' AND n.vector_state IN ('none','pending')
      AND COALESCE(m.attempts, 0) < ?
      AND COALESCE(m.next_at, 0) <= ?`).get(MAX_VECTOR_ATTEMPTS, ts)?.n || 0)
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
    // 每个节点独立退避：先读当前 attempts 再按 attempts+1 算 next_at（SQL 里没法调 JS 退避函数）。
    const readAttempts = db.prepare('SELECT attempts FROM vector_meta WHERE node_id = ?')
    const bump = db.prepare(`INSERT INTO vector_meta (node_id,model,dim,attempts,updated_at,next_at)
      VALUES (?, '', 0, 1, ?, ?)
      ON CONFLICT(node_id) DO UPDATE SET attempts=vector_meta.attempts+1, updated_at=excluded.updated_at,
        next_at = excluded.next_at`)
    const setState = db.prepare(`UPDATE nodes SET vector_state = CASE
      WHEN COALESCE((SELECT attempts FROM vector_meta WHERE node_id = nodes.id), 0) >= ? THEN 'failed'
      ELSE 'pending' END
      WHERE id=?`)
    for (const id of ids) {
      const prior = Number(readAttempts.get(String(id))?.attempts || 0)
      bump.run(String(id), ts, ts + vectorBackoffSeconds(prior + 1))
      setState.run(MAX_VECTOR_ATTEMPTS, String(id))
    }
    db.exec('COMMIT')
  } catch (err) {
    try { db.exec('ROLLBACK') } catch { /* noop */ }
    throw err
  }
}

/**
 * 正文改写的唯一向量失效入口（B4）：三条写路径共用，禁止各写一份 SQL。
 *
 * 口径：无论 embed 开关是否打开都清 embedding（开关关时置 'none'，开启时置 'pending'）。
 * 为什么不再按开关跳过：关掉时不清，下次开启会拿旧文本的向量参与召回——旧意思搜得到、新意思搜不到。
 * 不 BEGIN：调用方通常已在事务里（writer.process / review accept）。
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string[]} ids
 * @param {{ enabled?: boolean }} [opts]
 * @returns {number} 失效条数
 */
export function invalidateVectorsFor(db, ids, { enabled = false } = {}) {
  if (!Array.isArray(ids) || ids.length === 0) return 0
  ensureVectorMeta(db)
  const placeholders = ids.map(() => '?').join(',')
  const state = enabled ? 'pending' : 'none'
  const info = db.prepare(`UPDATE nodes SET vector_state=?, embedding=NULL
    WHERE id IN (${placeholders}) AND status='active'`).run(state, ...ids.map(String))
  db.prepare(`DELETE FROM vector_meta WHERE node_id IN (${placeholders})`).run(...ids.map(String))
  return Number(info?.changes || 0)
}

/**
 * 显式重试失败项（手动「立即回填」时调用）：attempts/next_at 清零 + 状态回 pending。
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
    db.prepare("UPDATE vector_meta SET attempts=0, next_at=0 WHERE node_id IN (SELECT id FROM nodes WHERE vector_state='pending')").run()
    db.exec('COMMIT')
  } catch (err) {
    try { db.exec('ROLLBACK') } catch { /* noop */ }
    throw err
  }
  return { retried }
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
