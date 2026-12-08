/**
 * 职责：召回前的查询向量预取（异步、超时、fail-open）。search 本身同步，HTTP 只能在这里做。
 * 依赖方向：core/embed → ./provider；不读库、不写状态。
 */
import { embedConfig, embedTexts } from './provider.js'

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
  try {
    // 传**插件 config** 而不是已解算的 cfg：embedTexts 内部还会 embedConfig(config)，
    // 传扁平 cfg 会被二次解算成 `embed.enabled=undefined` → 恒抛 embed_disabled（2026-12-08 真机）。
    // 查询超时仍用 queryTimeoutMs 覆盖（provider 的 timeoutMs 参数优先于 cfg.timeoutMs）。
    const { vectors } = await embedTexts(config, [text], { signal, timeoutMs: cfg.queryTimeoutMs })
    if (!vectors[0]) return null
    return { vector: vectors[0], minCos: cfg.minCos }
  } catch (err) {
    log(`[whale-memory] embed query fail-open: ${err?.code || err?.message || err}`)
    return null
  }
}
