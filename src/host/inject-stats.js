/**
 * 注入总账（进程内、按步单槽）：规则 / 召回 / 画像 / 规则提示 四段字数 + 规则跳过事实。
 *
 * Why 按步而不是按轮：pre-step 每步都会重建注入文本，步与步的注入块不同（工具步无用户消息→无召回；
 * 画像只在首轮每步都在）。按轮求和会把「一次请求实际带了多少字」算错，也没法和日志里的注入口对账。
 *
 * Why 进程内单槽：注入是运行时事实，磁盘上没有任何痕迹；health 黄灯与面板总账读的就是「最近一步」。
 * 槽有界（64 步）只保留最近事实，不做历史统计——历史统计属于 `recalls`/`metrics`，不在这里复制。
 *
 * 边界：无 IO、无配置、无模型调用；调用方只传「本步引用 + 本段实际拼进字符串的字数（码点）」。
 * 依赖方向：host → shared/text-chars（调用方算字数）；本模块不 import 其它 host/core 模块。
 */

/** 有界槽容量：长会话/多会话只保留最近 64 步的注入事实。 */
const MAX_STEPS = 64

/** @typedef {{sessionId:string, turn:number|null, step:number|null}} StepRef */

/**
 * @typedef {{
 *   at:number, sessionId:string, turn:number|null, step:number|null,
 *   rulesChars:number, recallChars:number, profileChars:number, noticeChars:number,
 *   keys:string[], skipped:Array<{key:string,chars:number}>, mode:string, cached:boolean, hits:number,
 * }} InjectionEntry
 */

/** 内部槽：额外带单调序号，`lastInjection` 按序号取最近（同毫秒写入也能定序）。 */
/** @type {Map<string, InjectionEntry & {seq:number}>} */
const steps = new Map()
let seqCounter = 0

/**
 * 归一一步引用：缺省字段落匿名位（测试/无会话调用不会互相串）。
 * @param {{sessionId?:string, turn?:number|null, step?:number|null}} [ref]
 * @returns {StepRef}
 */
export function stepRef(ref = {}) {
  const turn = ref && ref.turn !== null && ref.turn !== undefined && Number.isFinite(Number(ref.turn))
    ? Number(ref.turn) : null
  const step = ref && ref.step !== null && ref.step !== undefined && Number.isFinite(Number(ref.step))
    ? Number(ref.step) : null
  return {
    sessionId: ref && ref.sessionId !== undefined && ref.sessionId !== null ? String(ref.sessionId) : '',
    turn,
    step,
  }
}

/** @param {StepRef} ref @returns {string} */
function keyOf(ref) {
  return `${ref.sessionId || '#'}\u0000${ref.turn === null ? '#' : ref.turn}\u0000${ref.step === null ? '#' : ref.step}`
}

/**
 * 取（或建）本步槽：重复写同一段是覆盖，不是累加。
 * @param {StepRef} ref @returns {InjectionEntry & {seq:number}}
 */
function ensure(ref) {
  const key = keyOf(ref)
  const hit = steps.get(key)
  if (hit) {
    hit.at = Date.now()
    // LRU：同一步的后续记录（hook 先建槽、profile 后补记）必须把它挪到队尾，
    // 否则"最老一步"按首次写入排序，正在更新的步可能先被淘汰，`lastInjection` 就丢掉活事实。
    steps.delete(key)
    steps.set(key, hit)
    return hit
  }
  const entry = {
    at: Date.now(),
    sessionId: ref.sessionId,
    turn: ref.turn,
    step: ref.step,
    rulesChars: 0,
    recallChars: 0,
    profileChars: 0,
    noticeChars: 0,
    keys: [],
    skipped: [],
    mode: '',
    cached: false,
    hits: 0,
    seq: ++seqCounter,
  }
  steps.set(key, entry)
  while (steps.size > MAX_STEPS) {
    const oldest = steps.keys().next().value
    if (oldest === undefined) break
    steps.delete(oldest)
  }
  return entry
}

/**
 * 记录本步的规则注入（hook 的 `getRulesPrefix`）：缓存命中也要记，`skipped` 才是当前事实。
 * @param {StepRef|string|null} ref 步引用（字符串按 sessionId 归一）
 * @param {{keys?:string[], skipped?:Array<{key:string,chars:number}>,
 *   chars?:number, mode?:string, cached?:boolean}} [stats]
 * @returns {void}
 */
export function recordRulesInjection(ref, stats = {}) {
  const entry = ensure(stepRef(typeof ref === 'string' ? { sessionId: ref } : ref || {}))
  entry.keys = Array.isArray(stats.keys) ? stats.keys.slice() : []
  entry.skipped = Array.isArray(stats.skipped) ? stats.skipped.map((item) => ({ ...item })) : []
  entry.rulesChars = numberOrZero(stats.chars)
  entry.mode = String(stats.mode || '')
  entry.cached = Boolean(stats.cached)
}

/**
 * 记录本步的召回注入（`backend.recall` 返回的实际前缀字数）。
 * @param {StepRef|string|null} ref @param {{chars?:number, hits?:number}} [stats]
 * @returns {void}
 */
export function recordRecallInjection(ref, stats = {}) {
  const entry = ensure(stepRef(typeof ref === 'string' ? { sessionId: ref } : ref || {}))
  entry.recallChars = numberOrZero(stats.chars)
  entry.hits = numberOrZero(stats.hits)
}

/**
 * 记录本步实际生效的画像字数（`profile-context` 只在 entry.active 时调用）。
 * @param {StepRef|string|null} ref @param {number} chars @returns {void}
 */
export function recordProfileInjection(ref, chars) {
  const entry = ensure(stepRef(typeof ref === 'string' ? { sessionId: ref } : ref || {}))
  entry.profileChars = numberOrZero(chars)
}

/**
 * 记录本步的规则提示行字数（`【规则候选】`/`【规则已收录】`/`【规则待人工处理】`）。
 * @param {StepRef|string|null} ref @param {number} chars @returns {void}
 */
export function recordNoticeInjection(ref, chars) {
  const entry = ensure(stepRef(typeof ref === 'string' ? { sessionId: ref } : ref || {}))
  entry.noticeChars = numberOrZero(chars)
}

/** @param {unknown} value @returns {number} */
function numberOrZero(value) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
}

/**
 * 本步快照（副本）：四段 + 合计 + 规则事实。数组深拷贝，改返回值不影响槽。
 * @param {InjectionEntry & {seq:number}} entry
 * @returns {InjectionEntry & {totalChars:number}}
 */
function snapshotOf(entry) {
  const rulesChars = entry.rulesChars
  const recallChars = entry.recallChars
  const profileChars = entry.profileChars
  const noticeChars = entry.noticeChars
  return {
    at: entry.at,
    sessionId: entry.sessionId,
    turn: entry.turn,
    step: entry.step,
    rulesChars,
    recallChars,
    profileChars,
    noticeChars,
    totalChars: rulesChars + recallChars + profileChars + noticeChars,
    keys: entry.keys.slice(),
    skipped: entry.skipped.map((item) => ({ ...item })),
    mode: entry.mode,
    cached: entry.cached,
    hits: entry.hits,
  }
}

/**
 * 最近的注入事实。
 * - 不传：全局最近一步（health 黄灯用）。
 * - `{sessionId}`：该会话最近一步（面板/路由用；没有该会话记录返回 null，不借别的会话数字）。
 * @param {{sessionId?:string}} [filter]
 * @returns {(InjectionEntry & {totalChars:number})|null}
 */
export function lastInjection(filter = null) {
  const wanted = filter && typeof filter === 'object' && filter.sessionId !== undefined && filter.sessionId !== null
    ? String(filter.sessionId) : null
  let best = null
  for (const entry of steps.values()) {
    if (wanted !== null && entry.sessionId !== wanted) continue
    if (!best || entry.seq > best.seq) best = entry
  }
  return best ? snapshotOf(best) : null
}

/** 测试/dispose 用：清空所有槽。 */
export function resetInjectionStats() {
  steps.clear()
  seqCounter = 0
}
