/**
 * 职责：embedding 客户端（Ollama `/api/embed`、`/api/embeddings` 与 OpenAI 兼容 `/v1/embeddings` 双协议）。
 * 依赖方向：core/embed → shared/config-values；零业务判断，不读库、不写状态。
 *
 * 失败语义：一律抛 `EmbedError`（code 可判定），由调用方 fail-open（本轮对话不阻塞、只记日志/计数）。
 * 开关语义：默认 `embed.enabled=false`；只有显式开启才可能发外部请求。
 */
import { value } from '../../shared/config-values.js'

/** provider 自有错误码；调用方按 code 分类，不读 message 猜。 */
export const EMBED_CODES = Object.freeze({
  disabled: 'embed_disabled',
  badEndpoint: 'embed_bad_endpoint',
  timeout: 'embed_timeout',
  http: 'embed_http',
  parse: 'embed_parse',
  shape: 'embed_shape',
  dimMismatch: 'embed_dim_mismatch',
})

/**
 * 可判定的 embedding 错误。
 * @property {string} code EMBED_CODES 之一
 * @property {number} [status] HTTP 状态（http 类错误才有）
 */
export class EmbedError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {number} [status]
   */
  constructor(code, message, status) {
    super(String(message || code))
    this.name = 'EmbedError'
    this.code = String(code)
    if (Number.isFinite(status)) this.status = Number(status)
  }
}

/**
 * 从插件的 config 读出 embed 运行参数（schemastery Ref 必须先 value()）。
 * @param {object|null|undefined} config
 * @returns {{ enabled:boolean, endpoint:string, model:string, batch:number, timeoutMs:number, queryTimeoutMs:number, keepAlive:string, warmMinutes:number, minCos:number }}
 */
export function embedConfig(config) {
  const embed = value(config?.embed) || {}
  const clampInt = (v, fallback, min, max) => {
    const n = Number(value(v))
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.trunc(n))) : fallback
  }
  return {
    enabled: Boolean(value(embed.enabled)),
    endpoint: String(value(embed.endpoint) || '').trim(),
    model: String(value(embed.model) || '').trim(),
    batch: clampInt(embed.batch, 16, 1, 128),
    timeoutMs: clampInt(embed.timeoutMs, 15000, 200, 60000),
    queryTimeoutMs: clampInt(embed.queryTimeoutMs, 2500, 100, 60000),
    // 模型驻留：Ollama keep_alive（"30m"/"-1"/0）；空串=不发送（OpenAI 兼容端点也不会发）。
    keepAlive: String(value(embed.keepAlive) ?? '').trim().slice(0, 16),
    // 预热周期（分钟）：0=不预热；只对本地 embedding 生效（零 API 费）。
    warmMinutes: clampInt(embed.warmMinutes, 4, 0, 60),
    minCos: (() => {
      const n = Number(value(embed.minCos))
      return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0.55
    })(),
  }
}

/**
 * 判定协议：按 endpoint 路径后缀选请求/响应形态。
 * @param {string} endpoint
 * @returns {'ollama-embed'|'ollama-embeddings'|'openai'}
 */
export function embedProtocol(endpoint) {
  const url = String(endpoint || '').replace(/\/+$/, '')
  if (/\/api\/embed$/.test(url)) return 'ollama-embed'
  if (/\/api\/embeddings$/.test(url)) return 'ollama-embeddings'
  if (/\/v1\/embeddings$/.test(url)) return 'openai'
  throw new EmbedError(EMBED_CODES.badEndpoint, `unsupported embedding endpoint: ${url || '(empty)'}`)
}

/**
 * 批量取向量。保序：输出与输入一一对应。
 * @param {object|null|undefined} config 插件 config
 * @param {string[]} texts 待 embed 文本（非空）
 * @param {{ signal?: AbortSignal }} [opts]
 * @returns {Promise<{ vectors: Float32Array[], dim: number, model: string }>}
 */
export async function embedTexts(config, texts, { signal, timeoutMs } = {}) {
  const cfg = embedConfig(config)
  if (!cfg.enabled) throw new EmbedError(EMBED_CODES.disabled, 'embed.enabled=false')
  if (!cfg.endpoint) throw new EmbedError(EMBED_CODES.badEndpoint, 'embed.endpoint is empty')
  if (!cfg.model) throw new EmbedError(EMBED_CODES.badEndpoint, 'embed.model is empty')
  const input = (Array.isArray(texts) ? texts : []).map((t) => String(t ?? ''))
  if (!input.length) return { vectors: [], dim: 0, model: cfg.model }

  const protocol = embedProtocol(cfg.endpoint)
  const timeout = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) >= 100 ? Number(timeoutMs) : cfg.timeoutMs
  const out = []
  for (let i = 0; i < input.length; i += cfg.batch) {
    const chunk = input.slice(i, i + cfg.batch)
    const vectors = await requestChunk(protocol, cfg, chunk, signal, timeout)
    out.push(...vectors)
  }
  const dim = out[0]?.length || 0
  for (const v of out) {
    if (v.length !== dim) throw new EmbedError(EMBED_CODES.dimMismatch, `dim mismatch: ${v.length} vs ${dim}`)
  }
  return { vectors: out, dim, model: cfg.model }
}

/**
 * 单批请求：按协议发 POST 并解析成 Float32Array[]。
 * @param {'ollama-embed'|'ollama-embeddings'|'openai'} protocol
 * @param {ReturnType<typeof embedConfig>} cfg
 * @param {string[]} chunk
 * @param {AbortSignal|undefined} callerSignal
 * @returns {Promise<Float32Array[]>}
 */
async function requestChunk(protocol, cfg, chunk, callerSignal, timeoutMs) {
  // 超时是 provider 的职责：调用方（召回/回填）不允许把 HTTP 卡死带到对话或 keeper。
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  if (timer.unref) timer.unref()
  const signal = callerSignal ? AbortSignal.any([controller.signal, callerSignal]) : controller.signal
  try {
    if (protocol === 'ollama-embeddings') {
      // 旧 Ollama 接口一次一条：并行按 batch 发，仍是有限并发。
      const results = await Promise.all(chunk.map((prompt) => postJson(cfg.endpoint, withKeepAlive({ model: cfg.model, prompt }, cfg.keepAlive), signal)))
      return results.map((body, idx) => parseOllamaSingle(body, idx))
    }
    if (protocol === 'ollama-embed') {
      const body = await postJson(cfg.endpoint, withKeepAlive({ model: cfg.model, input: chunk }, cfg.keepAlive), signal)
      return parseBatch(body?.embeddings, chunk.length, 'embeddings')
    }
    const body = await postJson(cfg.endpoint, { model: cfg.model, input: chunk }, signal)
    const vectors = Array.isArray(body?.data) ? body.data.map((d) => d?.embedding) : null
    return parseBatch(vectors, chunk.length, 'data[].embedding')
  } catch (err) {
    if (err instanceof EmbedError) throw err
    if (err?.name === 'AbortError') throw new EmbedError(EMBED_CODES.timeout, `embed timed out after ${timeoutMs}ms`)
    throw err
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Ollama 协议附 `keep_alive`：模型卸载后下一次查询要付 3.2–10.9s 冷启，必然超预算。
 * 只对 Ollama 协议发送；OpenAI 兼容端点不认这个字段，不塞未知键。
 * @param {object} payload
 * @param {string} keepAlive
 * @returns {object}
 */
function withKeepAlive(payload, keepAlive) {
  return keepAlive ? { ...payload, keep_alive: keepAlive } : payload
}

/**
 * 召回总预算的语义一路下限（毫秒）：hook 用它保证「查询超时」不会被更小的 aborted 预算提前掐死。
 * 未开启返回 0；唯一来源仍是 embed 配置。
 * @param {object|null|undefined} config
 * @returns {number}
 */
export function semanticBudgetMs(config) {
  const cfg = embedConfig(config)
  return cfg.enabled && cfg.endpoint && cfg.model ? cfg.queryTimeoutMs : 0
}

/**
 * POST JSON，非 2xx 抛 http 错误（带 status）。
 * @param {string} url
 * @param {object} payload
 * @param {AbortSignal} signal
 * @returns {Promise<any>}
 */
async function postJson(url, payload, signal) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  })
  if (!res.ok) {
    let detail = ''
    try { detail = String(await res.text()).slice(0, 200) } catch { /* body 读不到不影响判错 */ }
    throw new EmbedError(EMBED_CODES.http, `embed http ${res.status}${detail ? `: ${detail}` : ''}`, res.status)
  }
  try {
    return await res.json()
  } catch (err) {
    throw new EmbedError(EMBED_CODES.parse, `embed response is not JSON: ${err?.message || err}`)
  }
}

/**
 * 校验批量响应：条数必须等于请求条数，每条形如 number[]。
 * @param {unknown} raw
 * @param {number} expected
 * @param {string} field 错误信息里的字段名
 * @returns {Float32Array[]}
 */
function parseBatch(raw, expected, field) {
  if (!Array.isArray(raw)) throw new EmbedError(EMBED_CODES.shape, `embed response missing ${field}`)
  if (raw.length !== expected) throw new EmbedError(EMBED_CODES.shape, `embed count ${raw.length} != ${expected}`)
  return raw.map((v, idx) => toVector(v, idx))
}

/**
 * Ollama 旧接口单条响应 `{ embedding: number[] }`。
 * @param {any} body
 * @param {number} idx
 * @returns {Float32Array}
 */
function parseOllamaSingle(body, idx) {
  return toVector(body?.embedding, idx)
}

/**
 * number[] → Float32Array；坏形状抛 shape。
 * @param {unknown} v
 * @param {number} idx
 * @returns {Float32Array}
 */
function toVector(v, idx) {
  if (!Array.isArray(v) || v.length === 0) throw new EmbedError(EMBED_CODES.shape, `embed[${idx}] is not a non-empty array`)
  const out = new Float32Array(v.length)
  for (let i = 0; i < v.length; i += 1) {
    const n = Number(v[i])
    if (!Number.isFinite(n)) throw new EmbedError(EMBED_CODES.shape, `embed[${idx}][${i}] is not finite`)
    out[i] = n
  }
  return out
}
