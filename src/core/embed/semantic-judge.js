/**
 * 职责：语义同义判重（付费半）——用本地 embedding 判定「字面零交集但意思重复」的候选。
 * 依赖方向：core/embed → ./store（cosine/deserialize）；不 import writer（由 writer 经门面调用）。
 *
 * 判定口径：只在显式开关（write.semanticJudge='embed'）且写入事件已带 queryVector 时调用；
 * 命中只产 `paraphrase_suspect` 候选（REVIEW），不自动 MERGE、不改正文、不丢数据。
 */
import { cosine, deserializeVector } from './store.js'

/** 语义重复阈值：0.82 偏保守（宁可多转审核，不静默合并）。 */
export const SEMANTIC_DUP_COS = 0.82

/**
 * 从候选里挑余弦最高且过阈值的行。
 * @param {{
 *   db: import('node:sqlite').DatabaseSync,
 *   candidates: object[],
 *   vector: Float32Array,
 *   minCos?: number,
 * }} p
 * @returns {{ row: object, cos: number }|null}
 */
export function pickSemanticCandidate({ db, candidates, vector, minCos = SEMANTIC_DUP_COS }) {
  if (!vector || !Array.isArray(candidates) || candidates.length === 0) return null
  const ids = candidates.map((c) => String(c?.id ?? '')).filter(Boolean)
  if (!ids.length) return null
  const placeholders = ids.map(() => '?').join(',')
  let rows
  try {
    rows = db.prepare(`SELECT id, embedding FROM nodes WHERE id IN (${placeholders})`).all(...ids)
  } catch {
    return null
  }
  const byId = new Map(candidates.map((c) => [String(c.id), c]))
  let best = null
  for (const row of rows) {
    const vec = deserializeVector(row.embedding)
    if (!vec || vec.length !== vector.length) continue
    const cos = cosine(vector, vec)
    if (!Number.isFinite(cos) || cos < minCos) continue
    if (!best || cos > best.cos) best = { row: byId.get(String(row.id)) || row, cos }
  }
  return best
}
