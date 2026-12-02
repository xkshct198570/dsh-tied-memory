/**
 * 职责：检索统一打分（FTS / 扩散 / 语义三路共用）。禁止各模块再写一套 gain 公式。
 * 依赖方向：零依赖叶模块；core/search 与 core/embed/fuse 只 import 本模块。
 */

/** 等级权重。 */
export const LEVEL = { core: 10, important: 3, normal: 1 }
/** 来源权重。 */
export const SOURCE = { owner: 1.0, self: 0.8, group: 0.6, web: 0.5, tool: 0.5, import: 0.7 }
/** 记忆类型权重。 */
export const TYPE = { procedural: 1.2, semantic: 1.0, episodic: 0.9, mixed: 1.0 }

/** gain 归一化分母（与 0.8.3 口径一致，改动即改检索契约）。 */
export const LOG2_13 = Math.log2(13)

/**
 * @param {string} level
 * @returns {number}
 */
export function levelRank(level) {
  return LEVEL[level] ?? LEVEL.normal
}

/**
 * 统一打分。
 * @param {{
 *   row: object, plan: object, nowSec: number, rel: number,
 *   path?: string, noteBoost?: boolean, extra?: object,
 * }} p
 * @returns {{ score: number, components: object }}
 */
export function scoreRow({ row, plan, nowSec, rel, path = 'L1', noteBoost = true, extra = {} }) {
  const level = levelRank(row.level)
  const source = SOURCE[row.source] ?? 0.5
  const type = TYPE[row.memory_type] ?? 1
  const ageDays = Math.max(0, (nowSec - Number(row.created_at || 0)) / 86400)
  const decay = Math.pow(0.5, ageDays / 90)
  // context_note 只做检索加权（+5%），永不进注入正文（架构书 §7.2）。
  const noteBoostFactor = noteBoost && String(row.context_note || '') ? 1.05 : 1
  const effWeight = level * source * type * decay * noteBoostFactor
  const gain = 0.5 + (0.5 * Math.log2(1 + Math.min(effWeight, 12))) / LOG2_13
  const mult = plan.intent && plan.intent === row.memory_type ? 1.5 : 1
  return {
    score: rel * mult * gain,
    components: { rel, mult, gain, effWeight, vec: 0, path: String(path || 'L1'), ...extra },
  }
}
