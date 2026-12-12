/**
 * 启动补偿 kick：keeper 恢复崩溃残留 job 后，主动 drain 一次**到期** job。
 *
 * 为什么独立模块：启动时序属于装配层；keeper 的 10 分钟定时 tick 不应被 boot 特例污染。
 * 触发的问题（W-03）：进程重启后崩溃前 running 的 wrap job 被 keeper 复位为 queued，
 * 但下一次 tick 最长要等 10 分钟才续跑（真机 run=31：02:30 重启、02:40 才开跑）。
 *
 * 约束：
 * - 必须在全部 keeper handler 注册后接线；本模块不知道 handler 有哪些。
 * - 只 drain 已到期 job（`next_at` 在未来的仍等原定时间），不把日报/巩固提前。
 * - dispose 后取消；drain 失败 fail-open 但留日志（铁律 22：失败必须可见）。
 *
 * 依赖方向：host 装配件 → 注入的 keeper/log/ctx；不 import core，不读库。
 */

const DEFAULT_DELAY_MS = 1200
const DEFAULT_MAX = 8

/**
 * 安装一次启动补偿 kick。
 * @param {{ effect?: Function }} ctx cordis 上下文（可选，用于生命周期托管）
 * @param {{ keeper?: { drain?: Function }, log?: (line: string) => void,
 *   delayMs?: number, max?: number }} deps
 * @returns {{ dispose: () => void }}
 */
export function installStartupKick(ctx, { keeper, log = () => {}, delayMs = DEFAULT_DELAY_MS, max = DEFAULT_MAX } = {}) {
  if (!keeper || typeof keeper.drain !== 'function') return { dispose() {} }
  const wait = Math.max(0, Number(delayMs) || DEFAULT_DELAY_MS)
  const cap = Math.max(1, Math.floor(Number(max) || DEFAULT_MAX))
  let disposed = false

  const timer = setTimeout(() => {
    if (disposed) return
    let task
    try {
      task = keeper.drain({ max: cap })
    } catch (err) {
      log(`[whale-memory] startup keeper kick fail-open: ${err?.message || err}`)
      return
    }
    if (task && typeof task.then === 'function') {
      task.then((out) => {
        const ran = Array.isArray(out?.ran) ? out.ran.length : 0
        const failed = Number(out?.failed || 0)
        if (ran > 0 || failed > 0) {
          log(`[whale-memory] startup keeper kick ran=${ran} failed=${failed}`)
        }
      }).catch((err) => {
        log(`[whale-memory] startup keeper kick fail-open: ${err?.message || err}`)
      })
    }
  }, wait)
  if (typeof timer.unref === 'function') timer.unref()

  const dispose = () => {
    disposed = true
    clearTimeout(timer)
  }
  if (typeof ctx?.effect === 'function') ctx.effect(() => () => dispose(), 'whale-memory: keeper startup kick')
  return { dispose }
}
