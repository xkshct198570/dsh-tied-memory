/**
 * 职责：embed 运行健康计数（进程内、零 IO）——查询/预热失败必须可见，禁止静默降级（铁律 22）。
 * 依赖方向：只依赖 shared/config-values；不读库、不写状态、不 import host/backend。
 *
 * 口径：
 * - `total_failures` 累计；`consecutive_failures` 成功后归零（面板据此由红转绿）。
 * - `last_error` 只存可判定 code/短消息（不含正文）；`last_error_at` / `last_ok_at` 秒级。
 * - 查询与预热分开计数：预热失败不该把"召回失败"拉红，但两者都要能看见。
 */

/** 单类计数器的初始形状。 */
function emptyCounter() {
  return {
    attempts: 0,
    ok: 0,
    total_failures: 0,
    consecutive_failures: 0,
    last_error: null,
    last_error_at: null,
    last_ok_at: null,
    last_ms: null,
  }
}

/**
 * 记一次结果。
 * @param {ReturnType<typeof emptyCounter>} counter
 * @param {{ ok: boolean, code?: string, ms?: number, at?: number }} result
 */
function record(counter, { ok, code = '', ms = null, at = Date.now() / 1000 }) {
  counter.attempts += 1
  if (Number.isFinite(Number(ms))) counter.last_ms = Math.max(0, Math.round(Number(ms)))
  if (ok) {
    counter.ok += 1
    counter.consecutive_failures = 0
    counter.last_ok_at = at
    return
  }
  counter.total_failures += 1
  counter.consecutive_failures += 1
  counter.last_error = String(code || 'embed_failed').slice(0, 120)
  counter.last_error_at = at
}

/** 查询与预热两份计数器（进程内单例；测试用 reset 归零）。 */
const queryCounter = emptyCounter()
const warmCounter = emptyCounter()

export const embedHealth = Object.freeze({
  /** 召回查询结果。 */
  recordQuery(result) {
    record(queryCounter, result)
  },
  /** 后台预热结果。 */
  recordWarm(result) {
    record(warmCounter, result)
  },
  /**
   * 只读快照（/stats 用）：null = 从未尝试（面板不渲染红/绿），否则计数与最后错误。
   * @returns {{ query: object|null, warm: object|null }}
   */
  snapshot() {
    return {
      query: queryCounter.attempts > 0 ? { ...queryCounter } : null,
      warm: warmCounter.attempts > 0 ? { ...warmCounter } : null,
    }
  },
  /** 测试/诊断归零。 */
  reset() {
    Object.assign(queryCounter, emptyCounter())
    Object.assign(warmCounter, emptyCounter())
  },
})
