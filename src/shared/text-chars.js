/**
 * 文本字数判据（唯一真源）：注入预算、画像预算、召回审计、注入总账都按**码点**计数。
 *
 * Why 码点而不是 `String.prototype.length`：预算是「模型看到的字符数」，
 * CJK/emoji 按 UTF-16 长度会把一个 emoji 记成 2，同一段文本在规则/画像/召回三处口径不一致，
 * 面板总账就永远差几个字。历史上 `recalls.chars` 用过 UTF-16（0.10.7 起统一为码点）；
 * 对 CJK 两口径逐字相等，只有非 BMP 字符会差 1/个。
 *
 * 依赖方向：shared 纯函数，无 import、无 IO。
 */

/**
 * 码点字数（Budget 口径）：`Array.from` 按码点切分，代理对算 1。
 * @param {unknown} text 任意值；null/undefined 记 0
 * @returns {number} 非负整数
 */
export function charCount(text) {
  if (text === null || text === undefined) return 0
  const value = String(text)
  return value ? Array.from(value).length : 0
}
