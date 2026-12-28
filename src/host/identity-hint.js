/**
 * 职责：身份提示的状态读取与 sessionId 归一（会话级优先、无则回落全局）。
 * 依赖方向：纯函数模块，零依赖；index.js service 写侧与 getter 读侧、identity.js 共用同一归一。
 */

/**
 * 身份提示的 sessionId 归一：trim 后为空（缺省/null/空串/仅空白/非法类型）按全局处理。
 * 保持旧的无 sessionId 调用语义（全局提示），调用方无需区分「没传」与「空」。
 * @param {unknown} sessionId
 * @returns {string}
 */
export function normalizeHintSessionId(sessionId) {
  if (typeof sessionId === 'string') return sessionId.trim()
  if (typeof sessionId === 'number' || typeof sessionId === 'bigint') return String(sessionId).trim()
  return ''
}

/**
 * 身份提示读取（唯一实现）：有 sessionId 且存在该会话条目时取会话 hint，否则回落全局 hint。
 * 零参调用返回全局，保持控制面 routes 与旧调用兼容。
 * @param {{ hint?: any, sessionHints?: Map<string, any> } | null | undefined} identityState
 * @param {unknown} [sessionId]
 * @returns {object|null|undefined}
 */
export function identityHintOf(identityState, sessionId) {
  const sid = normalizeHintSessionId(sessionId)
  const hints = identityState && identityState.sessionHints
  if (sid && hints instanceof Map && hints.has(sid)) return hints.get(sid)
  return identityState?.hint
}

/** 会话级 hint 条数上限：有界兜底（超限淘汰最旧并记录，不静默丢身份）。 */
export const MAX_SESSION_HINTS = 2048

/**
 * 写/删单个会话 hint（唯一写侧实现）：null/非对象等同删除该会话条目；
 * 新增条目后按 LRU（Map 插入序）淘汰最旧并记日志。
 * @param {{ hint?: any, sessionHints?: Map<string, any> } | null | undefined} identityState
 * @param {string} sid 已归一的非空 sessionId
 * @param {any} hint
 * @param {(line:string)=>void} [log]
 */
export function setSessionHint(identityState, sid, hint, log = () => {}) {
  if (!identityState || typeof identityState !== 'object' || !sid) return
  if (!(identityState.sessionHints instanceof Map)) identityState.sessionHints = new Map()
  const hints = identityState.sessionHints
  if (hints.has(sid)) hints.delete(sid)
  if (hint && typeof hint === 'object') {
    hints.set(sid, hint)
    while (hints.size > MAX_SESSION_HINTS) {
      const oldest = hints.keys().next().value
      const old = hints.get(oldest)
      hints.delete(oldest)
      try { log(`[whale-memory] session identity hint evicted: session=${oldest} roleId=${String(old?.roleId ?? '')} limit=${MAX_SESSION_HINTS}`) } catch { /* noop */ }
    }
  }
}
