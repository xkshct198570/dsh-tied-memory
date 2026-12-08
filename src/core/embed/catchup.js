/**
 * 职责：向量回填短周期触发（B2）——不再等启动/24h maintenance。
 * 依赖方向：core/embed → ./backfill + keeper 句柄（由 index.js 注入，不 import keeper 模块）。
 *
 * 为什么周期 60s 且入队后立刻 tick：keeper 自身定时器是 10min；只 enqueue 不 kick，
 * 新写入的 pending 仍可能等 10min。maybeEnqueueBackfill 已带 pending>0 + 在飞去重，
 * 连续 tick 不会堆 job。
 */
import { maybeEnqueueBackfill } from './backfill.js'

/** 短周期：新记忆最迟 ~1min 内进入语义回填（受 keeper 单飞/水位闸）。 */
export const VECTOR_CATCHUP_INTERVAL_MS = 60_000

/**
 * 安装短周期回填触发。
 *
 * @param {{
 *   ctx?: { effect?: (fn: () => () => void, label?: string) => any } | null,
 *   keeper: { enqueue: Function, tick?: Function },
 *   store: { withDb: (fn:(db:any)=>any)=>any },
 *   config: object|Function,
 *   log?: (line:string)=>void,
 *   intervalMs?: number,
 * }} deps
 * @returns {{ installed: boolean, kick: () => boolean, dispose: () => void }}
 */
export function installVectorCatchup({
  ctx = null, keeper, store, config, log = () => {}, intervalMs = VECTOR_CATCHUP_INTERVAL_MS,
} = {}) {
  const configNow = () => (typeof config === 'function' ? config() : config)
  const period = Number.isFinite(Number(intervalMs)) && Number(intervalMs) >= 1000 ? Number(intervalMs) : VECTOR_CATCHUP_INTERVAL_MS
  let disposed = false
  let timer = null

  /** 需要时入队一次并立刻踢一脚 keeper（单飞：忙时让路，不空转）。 */
  const kick = () => {
    if (disposed) return false
    try {
      const queued = maybeEnqueueBackfill(keeper, { store, config: configNow(), log })
      if (!queued) return false
      if (typeof keeper?.tick === 'function') {
        Promise.resolve(keeper.tick()).catch((err) => log(`[whale-memory] vector catchup tick fail-open: ${err?.message || err}`))
      }
      return true
    } catch (err) {
      log(`[whale-memory] vector catchup fail-open: ${err?.message || err}`)
      return false
    }
  }

  const install = () => {
    timer = setInterval(kick, period)
    if (typeof timer.unref === 'function') timer.unref()
    // 启动后 2s 跑一次：崩溃前进来的 pending 不用等第一个周期。
    const startup = setTimeout(kick, 2_000)
    if (typeof startup.unref === 'function') startup.unref()
  }

  let off = null
  if (ctx && typeof ctx.effect === 'function') {
    off = ctx.effect(() => {
      install()
      return () => { disposed = true; if (timer) clearInterval(timer); timer = null }
    }, 'whale-memory: vector catchup')
    return {
      installed: true,
      kick,
      dispose() {
        disposed = true
        if (timer) clearInterval(timer)
        timer = null
        try { if (typeof off === 'function') off() } catch { /* 宿主卸载中：忽略 */ }
      },
    }
  }
  install()
  return { installed: true, kick, dispose() { disposed = true; if (timer) clearInterval(timer); timer = null } }
}
