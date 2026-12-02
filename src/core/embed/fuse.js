/**
 * 职责：语义一路与现有检索结果的融合（余弦排序 + 已有命中增量加权 + 纯语义新增）。
 * 依赖方向：core/embed → ./store + ../score；不 import search（避免环）。
 *
 * 融合口径（可解释、可回退）：
 * - 已有命中且语义也命中：`score *= 1 + boost * cos`，只做增量、不替换原判据；
 * - 纯语义新增：`score = cos * gain * mult`（cos 与 FTS 的 rel 同量纲），过 minCos 才收；
 * - `queryVector` 为 null（embed 关/超时）时调用方根本不进本模块，0.8.3 行为不变。
 */
import { cosine, deserializeVector, readyRows } from './store.js'
import { scoreRow } from '../score.js'

/**
 * 把语义召回融合进 hits（原地修改并返回同一数组）。
 * @param {{
 *   hits: object[], db: import('node:sqlite').DatabaseSync, identity?: object|null,
 *   plan: object, nowSec: number, queryVector: Float32Array,
 *   minCos?: number, boost?: number, topN?: number,
 * }} p
 * @returns {object[]} 同一 hits 数组
 */
export function fuseSemantic({ hits, db, identity = null, plan, nowSec, queryVector, minCos = 0.55, boost = 0.5, topN = 50 }) {
  const semMinCos = Math.min(1, Math.max(0, Number(minCos)))
  const semBoost = Number.isFinite(Number(boost)) ? Number(boost) : 0.5
  const semLimit = Math.min(50, Math.max(1, Math.trunc(Number(topN) || 50)))
  const scored = []
  for (const row of readyRows(db, { identity })) {
    const vec = deserializeVector(row.embedding)
    if (!vec || vec.length !== queryVector.length) continue
    const cos = cosine(queryVector, vec)
    if (cos < semMinCos) continue
    scored.push({ row, cos })
  }
  scored.sort((a, b) => b.cos - a.cos)

  // 已有命中：语义同时命中则按 cos 增量加权（不改 rel，不破坏 FTS 可解释性）。
  const semRank = new Map(scored.slice(0, semLimit).map((s, i) => [String(s.row.id), i + 1]))
  for (const h of hits) {
    const r = semRank.get(String(h.id))
    if (!r) continue
    const cos = scored[r - 1].cos
    h.score *= 1 + semBoost * cos
    h.components.vec = Number(cos.toFixed(4))
    h.components.sem_rank = r
  }

  // 纯语义新增：cos 作为 rel 走同一打分函数，避免另造一套 gain。
  const seen = new Set(hits.map((h) => String(h.id)))
  for (let i = 0; i < Math.min(semLimit, scored.length); i += 1) {
    const { row, cos } = scored[i]
    if (seen.has(String(row.id))) continue
    seen.add(String(row.id))
    const rel = Math.min(1, cos)
    const ranked = scoreRow({
      row, plan, nowSec, rel, path: 'semantic',
      extra: { vec: Number(cos.toFixed(4)), sem_rank: i + 1 },
    })
    hits.push({
      id: row.id,
      text: row.text,
      level: row.level,
      type: row.memory_type,
      source: row.source,
      score: ranked.score,
      rel,
      components: ranked.components,
      _lastHitAt: Number(row.last_hit_at ?? 0),
    })
  }
  return hits
}
