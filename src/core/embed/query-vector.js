/**
 * 职责：召回前的查询向量预取（异步、超时、fail-open、健康计数）。
 * 依赖方向：core/embed → ./provider + ./health；不读库、不写状态。
 */
import { embedConfig, embedTexts } from './provider.js'
import { embedHealth } from './health.js'

/**
 * @param {object|null|undefined} config 插件 config
 * @param {string} query 用户查询
 * @param {{ signal?: AbortSignal, log?: (msg:string)=>void }} [opts]
 * @returns {Promise<{ vector: Float32Array, minCos: number }|null>} null = 未开启/失败（本轮退回纯关键词）
 */
export async function prefetchQueryVector(config, query, { signal, log = () => {} } = {}) {
  const cfg = embedConfig(config)
  if (!cfg.enabled || !cfg.endpoint || !cfg.model) return null
  const text = String(query ?? '')
  if (!text) return null
  const started = Date.now()
  try {
    // 传**插件 config** 而不是已解算的 cfg：embedTexts 内部还会 embedConfig(config)，
    // 传扁平 cfg 会被二次解算成 `embed.enabled=undefined` → 恒抛 embed_disabled（2026-12-08 真机）。
    // 查询超时仍用 queryTimeoutMs 覆盖（provider 的 timeoutMs 参数优先于 cfg.timeoutMs）。
    const { vectors } = await embedTexts(config, [text], { signal, timeoutMs: cfg.queryTimeoutMs })
    if (!vectors[0]) {
      embedHealth.recordQuery({ ok: false, code: 'embed_empty_vector', ms: Date.now() - started })
      return null
    }
    embedHealth.recordQuery({ ok: true, ms: Date.now() - started })
    return { vector: vectors[0], minCos: cfg.minCos }
  } catch (err) {
    // 失败进健康计数（/stats 红灯）；日志只记 code，不落查询正文。
    embedHealth.recordQuery({ ok: false, code: err?.code || err?.message || 'embed_query_failed', ms: Date.now() - started })
    log(`[whale-memory] embed query fail-open: ${err?.code || err?.message || err}`)
    return null
  }
}
