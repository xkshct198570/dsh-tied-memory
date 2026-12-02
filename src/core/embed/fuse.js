/**
 * 职责：语义一路与关键词一路的 RRF 融合（reciprocal rank fusion，k=60）。
 * 依赖方向：core/embed → ./store + ../score；不 import search（避免环）。
 *
 * 口径（与架构书 §5 一致）：
 * - 两路各自 rank：FTS/扩散结果按当前顺序（已按 rel×gain 排序），语义按余弦降序；
 * - `rrf = Σ 1/(K + rank)`，k=60；纯语义新增只有语义项；
 * - 最终 `score = rrf × (K+1) × gain × mult`（乘 K+1 只把量级拉回 0~1，不改排序）；
 * - `queryVector` 为 null（embed 关/超时）时调用方根本不进本模块，0.8.3 行为不变。
 */
import { cosine, deserializeVector, readyRows } from './store.js'
import { scoreRow } from '../score.js'

/** RRF 常数：业界惯例 60；改动即改融合契约。 */
export const RRF_K = 60
/** 语义项权重：<1 保证「纯语义」不压过精确关键词，两路命中(1+w)仍高于单路。 */
export const SEM_WEIGHT = 0.5

/**
 * 把语义一路融合进 hits（原地修改并返回同一数组；排序由调用方统一做）。
 * @param {{
 *   hits: object[], db: import('node:sqlite').DatabaseSync, identity?: object|null,
 *   plan: object, nowSec: number, queryVector: Float32Array,
 *   minCos?: number, topN?: number,
 * }} p
 * @returns {object[]} 同一 hits 数组
 */
export function fuseSemantic({ hits, db, identity = null, plan, nowSec, queryVector, minCos = 0.55, topN = 50 }) {
  const semMinCos = Math.min(1, Math.max(0, Number(minCos)))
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
  const semRank = new Map(scored.slice(0, semLimit).map((s, i) => [String(s.row.id), { rank: i + 1, cos: s.cos }]))
  const norm = RRF_K + 1

  // 已有命中（关键词/扩散）：fts rank = 当前顺序；语义同时命中则加语义项。
  const seen = new Set(hits.map((h) => String(h.id)))
  for (let i = 0; i < hits.length; i += 1) {
    const h = hits[i]
    const sem = semRank.get(String(h.id))
    const rrf = 1 / (RRF_K + i + 1) + (sem ? SEM_WEIGHT / (RRF_K + sem.rank) : 0)
    h.score = rrf * norm * h.components.gain * h.components.mult
    h.components.rrf = Number(rrf.toFixed(6))
    if (sem) {
      h.components.vec = Number(sem.cos.toFixed(4))
      h.components.sem_rank = sem.rank
      h.components.fused = true
    }
  }

  // 纯语义新增：只有语义项；cos 作为 rel 走同一打分函数。
  for (let i = 0; i < Math.min(semLimit, scored.length); i += 1) {
    const { row, cos } = scored[i]
    if (seen.has(String(row.id))) continue
    seen.add(String(row.id))
    const rel = Math.min(1, cos)
    const ranked = scoreRow({
      row, plan, nowSec, rel, path: 'semantic',
      extra: { vec: Number(cos.toFixed(4)), sem_rank: i + 1 },
    })
    const rrf = SEM_WEIGHT / (RRF_K + i + 1)
    hits.push({
      id: row.id,
      text: row.text,
      level: row.level,
      type: row.memory_type,
      source: row.source,
      score: rrf * norm * ranked.components.gain * ranked.components.mult,
      rel,
      components: { ...ranked.components, rrf: Number(rrf.toFixed(6)) },
      _lastHitAt: Number(row.last_hit_at ?? 0),
    })
  }
  return hits
}
