// 职责：模型写工具的每回合限额（成功计数 + 被拒计数两阶段；进程内存态，随会话释放）。
// 依赖方向：只 import 宿主事件（注入的 ctx）与日志；由 host/tools.js 安装/查询；不 import DB/路由。
//
// 口径（B12）：只对**成功写入**计数；身份/参数/价值闸/候选等失败不占额，但单独记 rejected。
// 因此 reserve() 只做读判定不递增，成功/被拒分别由调用方显式记账。

/**
 * 每个会话的 turn 计数槽；turn 变化即清零（不用 turn-stopping：abort/error 时不派发）。
 * @typedef {{ turn: number, success: number, rejected: number }} TurnSlot
 */

/**
 * 安装每回合写限次器。
 *
 * @param {{ ctx: any, log?: (line: string) => void }} deps ctx 只用于监听宿主事件；缺 on 时降级为"不清零"并留日志
 * @returns {{
 *   reserve: (sessionId: string, max: number) => { allowed: boolean, success: number, rejected: number, max: number, remaining: number },
 *   recordSuccess: (sessionId: string) => void,
 *   recordRejected: (sessionId: string, reason?: string) => void,
 *   size: () => number,
 *   dispose: () => void,
 * }}
 */
export function createWriteRateLimiter({ ctx, log = () => {} } = {}) {
  /** @type {Map<string, TurnSlot>} */
  const slots = new Map()
  let disposed = false

  /**
   * 记录 step 所属 turn；turn 变了就从 0 开始。
   * @param {any} payload
   */
  const seed = (payload) => {
    const sessionId = payload?.agent?.session?.id
    if (!sessionId) return
    const turn = Number(payload?.turn)
    if (!Number.isFinite(turn)) return
    const key = String(sessionId)
    const prev = slots.get(key)
    if (!prev || prev.turn !== turn) slots.set(key, { turn, success: 0, rejected: 0 })
  }

  /** 取槽（不存在时给一个不落表的临时槽——读工具/非 turn 上下文不能凭空造计数）。 */
  const slotOf = (sessionId) => slots.get(String(sessionId || ''))

  let offPre = null
  let offDisposed = null
  if (typeof ctx?.on === 'function') {
    offPre = ctx.on('agent/pre-step', async (payload, next) => {
      try {
        if (!disposed) seed(payload)
      } catch (err) {
        // 计数失败不能拦断回合：只是这一轮可能少算一次写，必须留痕而不是静默。
        log(`[whale-memory] tool write limit seed fail-open: ${err?.message || err}`)
      }
      return next()
    })
    offDisposed = ctx.on('agent/disposed', ({ agent } = {}) => {
      const sessionId = agent?.session?.id
      if (sessionId) slots.delete(String(sessionId))
    })
  } else {
    log('[whale-memory] no agent/pre-step listener: tool write limit will not reset per turn')
  }

  const capOf = (max) => (Number.isFinite(Number(max)) && Number(max) >= 1 ? Math.trunc(Number(max)) : 5)

  return {
    /**
     * 写前判定：只读不递增；超限返回 allowed=false 与可行动计数。
     * @param {string} sessionId
     * @param {number} max 每回合成功写上限（≥1）
     */
    reserve(sessionId, max) {
      const cap = capOf(max)
      const slot = slotOf(sessionId) || { turn: -1, success: 0, rejected: 0 }
      const success = Number(slot.success || 0)
      return {
        allowed: success < cap,
        success,
        rejected: Number(slot.rejected || 0),
        max: cap,
        remaining: Math.max(0, cap - success),
      }
    },

    /** 成功写入后记账（只有这一步会占用额度）。 */
    recordSuccess(sessionId) {
      const slot = slotOf(sessionId)
      if (!slot) return
      slot.success = Number(slot.success || 0) + 1
    },

    /** 失败/候选/被闸后记账：不进额度，只用于面板/文案。 */
    recordRejected(sessionId, reason = '') {
      const slot = slotOf(sessionId)
      // 没有槽（非 turn 上下文）时不凭空造：被拒计数只服务 UI 解释，不能污染 next turn 的成功额度。
      if (!slot) return
      slot.rejected = Number(slot.rejected || 0) + 1
      if (reason) log(`[whale-memory] tool write rejected: ${String(reason).slice(0, 60)}`)
    },

    /** 当前跟踪的会话数（测试/诊断用）。 */
    size() {
      return slots.size
    },

    dispose() {
      if (disposed) return
      disposed = true
      slots.clear()
      try { offPre?.() } catch { /* 宿主已卸载：忽略 */ }
      try { offDisposed?.() } catch { /* 同上 */ }
    },
  }
}
