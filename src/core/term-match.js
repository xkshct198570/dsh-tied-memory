// 职责：检索打分词项的「整段命中/部分命中」credit（episodic 意图的 CJK 长片段兜底）；零依赖纯函数；被 core/search.js import。

/**
 * 中文按码点取 2 字窗口（不破坏代理对；只用于覆盖率判定，不写库）。
 * @param {string} text
 * @returns {string[]}
 */
export function cjkBigrams(text) {
  const chars = Array.from(String(text ?? ''))
  const out = []
  for (let i = 0; i + 1 < chars.length; i += 1) out.push(chars[i] + chars[i + 1])
  return out
}

/** 单字是否 CJK（含扩展 A/兼容区；与 queryplan 的 CJK_RUN 同范围）。 */
function isCjkChar(ch) {
  const code = String(ch).codePointAt(0) || 0
  return (code >= 0x3400 && code <= 0x4dbf)
    || (code >= 0x4e00 && code <= 0x9fff)
    || (code >= 0xf900 && code <= 0xfaff)
}

/** 部分匹配的最小 bigram 覆盖率：低于它按"没命中"，避免单字噪声把无关节点拉进 rel。 */
export const PARTIAL_MIN_COVERAGE = 0.3

/**
 * 一个 score term 对节点文本的 credit。
 *
 * 背景（2026-12-09 复核）：queryplan 把中文按虚词断成整段（如「文档有发现」「严重问题」），
 * rel 只认整段 `includes`，分母 `min(terms,4)`；长自然问句里对象词与问题词被切在不同段，
 * 「含结论的 episode 文本」常常只差 0.01 被 `minRel=0.34` 挡掉。部分匹配只对 **episodic 意图的
 * CJK 长片段** 生效：整段命中仍是满权重，未命中时按 bigram 覆盖率给部分 credit（自然小于 1）。
 *
 * @param {{text: string, weight: number}} term 打分词项（来自 search.scoreTerms）
 * @param {string} haystack 已 normalize 的节点文本
 * @param {{intent?: string|null, minCoverage?: number}} [options] intent 非 episodic 时关闭部分匹配
 * @returns {{credit: number, exact: boolean, partial: boolean}} credit=0 表示没命中
 */
export function termCredit(term, haystack, { intent = null, minCoverage = PARTIAL_MIN_COVERAGE } = {}) {
  const text = String(term?.text ?? '')
  const weight = Number(term?.weight)
  const hay = String(haystack ?? '')
  if (!text || !Number.isFinite(weight) || weight <= 0 || !hay) {
    return { credit: 0, exact: false, partial: false }
  }
  if (hay.includes(text)) return { credit: weight, exact: true, partial: false }
  if (intent !== 'episodic') return { credit: 0, exact: false, partial: false }
  const chars = Array.from(text)
  // 只处理 ≥3 字且全 CJK 的片段：ASCII/标识符/IP 不做子串近似，避免把 rdclientax 命中成别的库名。
  if (chars.length < 3 || !chars.every(isCjkChar)) return { credit: 0, exact: false, partial: false }
  const grams = cjkBigrams(text)
  if (grams.length === 0) return { credit: 0, exact: false, partial: false }
  let hit = 0
  for (const gram of grams) if (hay.includes(gram)) hit += 1
  const coverage = hit / grams.length
  if (coverage < Math.max(0, Math.min(1, Number(minCoverage) || PARTIAL_MIN_COVERAGE))) {
    return { credit: 0, exact: false, partial: false }
  }
  return { credit: weight * coverage, exact: false, partial: true }
}
