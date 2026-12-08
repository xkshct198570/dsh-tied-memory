/**
 * 职责：embedding 模型驻留预热（`embed.warmMinutes`，默认 4min，0=关）。
 * 依赖方向：core/embed → ./provider + ./health；不读库、不排队、不 import keeper/host。
 *
 * 为什么是直接定时器而不是 keeper job：预热没有排队/补发/重试语义，失败只需可见；
 * 落 jobs 表反而会每天多出几百行噪音。它也不写任何记忆数据。
 * 为什么按 60s tick 再比对周期：配置 `warmMinutes` 面板可改，改完不必重挂插件。
 */
import { embedConfig, embedProtocol, embedTexts } from './provider.js'
import { embedHealth } from './health.js'

/** 最小 tick：只用来判定"是否到周期"，本身几乎零成本。 */
const TICK_MS = 30_000
/** 预热文本：固定短探针，不来自任何用户内容（不落库）。 */
const WARM_TEXT = 'warm'

/**
 * 执行一次预热（可单测）：未配置/关闭返回 skipped，不写健康计数。
 * @param {{ config: object|Function, log?: (line:string)=>void, clock?: () => number }} deps
 * @returns {Promise<{ ok: boolean, skipped?: string, code?: string, ms?: number }>}
 */
export async function runEmbedWarm({ config, log = () => {}, clock = () => Date.now() } = {}) {
  const cfg = embedConfig(typeof config === 'function' ? config() : config)
  if (!cfg.enabled || !cfg.endpoint || !cfg.model || cfg.warmMinutes <= 0) return { ok: false, skipped: 'disabled' }
  // 预热只对 Ollama 协议（本机/自建模型）生效：OpenAI 兼容端点常常是云端按量计费，
  // 不得在用户未确认时每 4 分钟静默发付费请求（铁律 10/22）。
  let protocol = ''
  try { protocol = embedProtocol(cfg.endpoint) } catch { return { ok: false, skipped: 'bad_endpoint' } }
  if (!protocol.startsWith('ollama')) return { ok: false, skipped: 'non_local_protocol' }
  const started = clock()
  try {
    await embedTexts(typeof config === 'function' ? config() : config, [WARM_TEXT], { timeoutMs: cfg.timeoutMs })
    const ms = clock() - started
    embedHealth.recordWarm({ ok: true, ms })
    return { ok: true, ms }
  } catch (err) {
    const code = String(err?.code || err?.message || 'embed_warm_failed')
    const ms = clock() - started
    embedHealth.recordWarm({ ok: false, code, ms })
    log(`[whale-memory] embed warm failed: ${code}`)
    return { ok: false, code, ms }
  }
}
/** 失败日志节流：同一错误 10 分钟最多一条（避免每 4 分钟刷屏）。 */
const LOG_THROTTLE_MS = 600_000
/** 预热失败后的重试间隔（ms）：不跟正常周期一样长，但也不打穿端点。 */
const RETRY_FAILED_MS = 60_000

/**
 * 安装预热定时器。
 *
 * @param {{
 *   ctx?: { effect?: (fn: () => () => void, label?: string) => any } | null,
 *   config: object|Function,
 *   log?: (line:string)=>void,
 *   intervalMs?: number,
 *   now?: () => number,
 * }} deps
 * @returns {{ installed: boolean, dispose: () => void }}
 */
export function installEmbedWarmup({ ctx = null, config, log = () => {}, intervalMs = TICK_MS, now = () => Date.now() } = {}) {
  const period = Number.isFinite(Number(intervalMs)) && Number(intervalMs) >= 1000 ? Number(intervalMs) : TICK_MS
  const clock = typeof now === 'function' ? now : () => Date.now()
  let disposed = false
  let timer = null
  let inFlight = false
  /** 上次成功预热时刻（ms）；0 = 尚未预热。 */
  let lastWarmAt = 0
  let lastLogAt = 0
  let lastLogCode = ''

  const configNow = () => (typeof config === 'function' ? config() : config)

  /** 一次预热：失败只记健康计数 + 节流日志，绝不抛。 */
  const warmOnce = async () => {
    if (inFlight || disposed) return
    const cfg = embedConfig(configNow())
    if (!cfg.enabled || !cfg.endpoint || !cfg.model || cfg.warmMinutes <= 0) return
    let protocol = ''
    try { protocol = embedProtocol(cfg.endpoint) } catch { return }
    if (!protocol.startsWith('ollama')) return
    inFlight = true
    try {
      const result = await runEmbedWarm({ config: configNow(), log: () => {} })
      if (disposed) return
      const at = clock()
      if (result.ok) {
        lastWarmAt = at
        return
      }
      const code = String(result.code || result.skipped || 'embed_warm_failed')
      // 失败后 60s 再试（不让失效端点每 30s 打一次）；周期基准仍按成功时刻算。
      lastWarmAt = at - Math.max(1, cfg.warmMinutes) * 60_000 + RETRY_FAILED_MS
      if (code !== lastLogCode || at - lastLogAt >= LOG_THROTTLE_MS) {
        lastLogAt = at
        lastLogCode = code
        log(`[whale-memory] embed warm failed: ${code} (model not resident; queries fall back to FTS)`)
      }
    } finally {
      inFlight = false
    }
  }

  const tick = () => {
    if (disposed || inFlight) return
    const cfg = embedConfig(configNow())
    if (!cfg.enabled || cfg.warmMinutes <= 0) return
    try { if (!embedProtocol(cfg.endpoint || '').startsWith('ollama')) return } catch { return }
    const dueMs = Math.max(1, cfg.warmMinutes) * 60_000
    if (lastWarmAt > 0 && clock() - lastWarmAt < dueMs) return
    void warmOnce()
  }

  const install = () => {
    timer = setInterval(tick, Math.min(period, 60_000))
    if (typeof timer.unref === 'function') timer.unref()
    // 启动后 5s 先热身一次：重启/冷启窗口尽量在用户开口前过去。
    const kick = setTimeout(tick, 5_000)
    if (typeof kick.unref === 'function') kick.unref()
  }

  let off = null
  if (ctx && typeof ctx.effect === 'function') {
    off = ctx.effect(() => {
      install()
      return () => {
        disposed = true
        if (timer) clearInterval(timer)
        timer = null
      }
    }, 'whale-memory: embed warmup')
    return {
      installed: true,
      dispose() {
        disposed = true
        if (timer) clearInterval(timer)
        timer = null
        try { if (typeof off === 'function') off() } catch { /* 宿主卸载中：忽略 */ }
      },
    }
  }
  install()
  return { installed: true, dispose() { disposed = true; if (timer) clearInterval(timer); timer = null } }
}
