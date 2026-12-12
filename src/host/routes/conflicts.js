/**
 * 冲突与取代只读视图：`GET /conflicts`（U2）。
 *
 * 三类数据：mutex 高置信边、`reason LIKE '%paraphrase_suspect%'` 的待审候选、supersede 旧→新。
 * 边界：只读；审阅动作复用既有 `POST /write/review`，这里不提供 MERGE/编辑动词。
 * 依赖方向：host → host/http-kit + 注入 backend/身份函数；不写库、不调模型。
 */
import { clamp } from '../http-kit.js'
import { PREFIX } from './prefix.js'

export async function handleConflicts({
  req, res, path, backend, sendJson, requestIdentity, identityParams,
}) {
  if (path === `${PREFIX}/conflicts` && req.method === 'GET') {
    if (typeof backend.conflicts !== 'function') return sendJson(res, 502, { ok: false, error: 'backend_unavailable' })
    const params = new URL(req.url, 'http://127.0.0.1').searchParams
    const limit = clamp(params.get('limit'), 1, 100, 50)
    // 与 /edges 同口径：显式身份参数按分区过滤；缺省走 Config 身份。
    const idn = requestIdentity(identityParams(params))
    if (!idn.ok) return sendJson(res, 400, { ok: false, error: idn.error })
    const data = await backend.conflicts(limit, { identity: idn.identity })
    return sendJson(res, 200, data && data.ok === false ? data : { ok: true, ...data })
  }
  return false
}
