/**
 * 职责：向量回填 job（`vector` kind 的实现）——取 pending 批 → embed → 写 BLOB/状态机。
 * 依赖方向：core/embed → core/embed/store + provider；不触 FTS、不改召回。
 *
 * 失败语义：单批失败标 `failed` 并返回可判定 error（job 仍 done，面板计数可见），
 * 不抛异常反复重试烧算力；到 `MAX_VECTOR_ATTEMPTS` 后 pendingRows 自动跳过。
 * 换模型/维度：`vector_meta` 与目标不一致 → 全量置 pending 重算（一次，不循环）。
 */
import { embedConfig, embedTexts } from './provider.js'
import {
  currentVectorMeta,
  duePendingCount,
  ensureVectorMeta,
  markFailed,
  pendingRows,
  resetVectorsForModel,
  vectorCounts,
  writeVectors,
} from './store.js'

/**
 * 跑回填：最多 `maxBatches` 批（每批 `embed.batch`），直到无 pending。
 * @param {{
 *   store: { withDb: (fn:(db:any)=>any)=>any },
 *   config?: object,
 *   log?: (msg:string)=>void,
 *   maxBatches?: number,
 * }} deps
 * @returns {Promise<{ skipped?:string, scanned:number, embedded:number, failed:number, reset:number, remaining:number, error?:string }>}
 */
export async function runVectorBackfill({ store, config = {}, log = () => {}, maxBatches = 8 }) {
  const cfg = embedConfig(config)
  if (!cfg.enabled) return { skipped: 'disabled', scanned: 0, embedded: 0, failed: 0, reset: 0, remaining: 0 }
  if (!cfg.endpoint || !cfg.model) {
    log('[whale-memory] vector backfill skipped: endpoint/model empty')
    return { skipped: 'not_configured', scanned: 0, embedded: 0, failed: 0, reset: 0, remaining: 0 }
  }

  let scanned = 0
  let embedded = 0
  let failed = 0
  let reset = 0
  const batches = Math.max(1, Math.min(64, Math.trunc(Number(maxBatches) || 8)))

  for (let i = 0; i < batches; i += 1) {
    const taken = store.withDb((db) => {
      ensureVectorMeta(db)
      return { rows: pendingRows(db, { limit: cfg.batch, now: Date.now() / 1000 }), meta: currentVectorMeta(db) }
    })
    if (!taken.rows.length) break

    // 换模型：meta 记的是旧模型 → 全量重算；本批下一轮自然重取。
    if (taken.meta && taken.meta.model !== cfg.model) {
      const { reset: n } = store.withDb((db) => resetVectorsForModel(db))
      reset += n
      log(`[whale-memory] vector model changed ${taken.meta.model} -> ${cfg.model}; reset=${n}`)
      continue
    }

    scanned += taken.rows.length
    let result
    try {
      result = await embedTexts(config, taken.rows.map((r) => r.text))
    } catch (err) {
      store.withDb((db) => markFailed(db, taken.rows.map((r) => r.id)))
      failed += taken.rows.length
      const code = String(err?.code || 'embed_failed')
      log(`[whale-memory] vector backfill batch failed: ${code}`)
      // B5：整批失败且仍有可重试行时**抛出**，让 keeper 走 failed/退避（stats「最近失败」可见）；
      // 只有本批节点全部到上限、再无 pending 时才算"这条 job 已无事可做"。
      const remaining = remainingPending(store)
      if (remaining > 0) throw vectorJobError(code, { scanned, embedded, failed, reset, remaining })
      return { scanned, embedded, failed, reset, remaining, error: code }
    }

    // 维度变化（模型名没变但输出维度变了）：清 meta 重算，不在旧维度上写脏数据。
    if (taken.meta && taken.meta.dim !== result.dim) {
      const { reset: n } = store.withDb((db) => resetVectorsForModel(db))
      reset += n
      log(`[whale-memory] vector dim changed ${taken.meta.dim} -> ${result.dim}; reset=${n}`)
      continue
    }

    let written
    try {
      written = store.withDb((db) => writeVectors(db, {
        model: result.model,
        dim: result.dim,
        items: taken.rows.map((r, idx) => ({ id: r.id, vector: result.vectors[idx] })),
      }))
    } catch (err) {
      store.withDb((db) => markFailed(db, taken.rows.map((r) => r.id)))
      failed += taken.rows.length
      log(`[whale-memory] vector write failed: ${err?.message || err}`)
      const remaining = remainingPending(store)
      if (remaining > 0) throw vectorJobError('vector_write_failed', { scanned, embedded, failed, reset, remaining })
      return { scanned, embedded, failed, reset, remaining, error: 'vector_write_failed' }
    }
    embedded += written.written
    // 本批有节点被并发删除时 written < rows.length：少写不算失败，下一轮不会重取。
  }

  const remaining = remainingPending(store)
  if (scanned > 0) log(`[whale-memory] vector backfill scanned=${scanned} embedded=${embedded} failed=${failed} reset=${reset} remaining=${remaining}`)
  return { scanned, embedded, failed, reset, remaining }
}

/**
 * maintenance 入队助手：只在显式开启、确有 pending、队列无在飞 vector 时入队（本地模型零 API 费）。
 * @param {{ enqueue: (kind:string, payload:object)=>number }} keeper
 * @param {{ store: { withDb:(fn:(db:any)=>any)=>any }, config?: object, log?: (msg:string)=>void }} deps
 * @returns {boolean} 是否入队
 */
export function maybeEnqueueBackfill(keeper, { store, config = {}, log = () => {} }) {
  const cfg = embedConfig(config)
  if (!cfg.enabled) return false
  try {
    // 只统计「已到退避窗口」的待回填：全是退避中时入队只会产生一条空跑 done job，
    // 还会把 keeper 的 last_error 清掉，让 B5 的失败在 /stats 消失。
    const due = store.withDb((db) => {
      ensureVectorMeta(db)
      return duePendingCount(db, { now: Date.now() / 1000 })
    })
    if (due <= 0) return false
    const inflight = store.withDb((db) => Number(db.prepare(
      "SELECT count(*) AS n FROM jobs WHERE kind='vector' AND state IN ('queued','running')").get()?.n || 0))
    if (inflight > 0) return false
    keeper.enqueue('vector', { reason: 'maintenance' })
    return true
  } catch (err) {
    log(`[whale-memory] vector enqueue skipped: ${err?.message || err}`)
    return false
  }
}

/**
 * 可判定失败：带 code 与本次批处理统计，keeper 的 last_error/stats 能直接显示原因。
 * @param {string} code
 * @param {{ scanned:number, embedded:number, failed:number, reset:number, remaining:number }} stats
 * @returns {Error & { code:string, stats:object }}
 */
function vectorJobError(code, stats) {
  const err = new Error(`vector_job_failed:${code}`)
  err.code = code
  err.stats = stats
  return err
}

/**
 * 剩余待回填数（面板/日志用；读失败返回 -1，不假装 0）。
 * @param {{ withDb: (fn:(db:any)=>any)=>any }} store
 * @returns {number}
 */
function remainingPending(store) {
  try {
    return store.withDb((db) => vectorCounts(db).pending)
  } catch {
    return -1
  }
}
