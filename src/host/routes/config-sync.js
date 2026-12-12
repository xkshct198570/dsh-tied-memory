/**
 * 配置保存/回显、同步、反思：/config、/sync、/reflect。
 * 拆分（P2d）：配置写面板与桥接动作；配置深合并/回显 helper 在 config-util.js。
 * 依赖方向：host → config-util + shared + core/sync。
 */
import { readJson } from '../http-kit.js'
import { bool, value } from '../../shared/config-values.js'
import { resolveRefsDeep } from '../../shared/resolve-refs.js'
import { statusOf } from '../../shared/error-table.mjs'
import { HttpSyncTransport, pullFromGateway, pushToGateway } from '../../core/sync.js'
import { maybeEnqueueBackfill, retryFailedVectors, vectorCounts } from '../../core/embed.js'
import { PREFIX } from './prefix.js'
import {
  deepMergeLeaf, echoConfig, pickConfigKeys, readBackConfig, syncRuntimeConfig,
} from './config-util.js'

export async function handleConfigSync({
  req, res, path, method, config, backend, identity, identityView, identityOverride, runtimeIdentity,
  ctx, log, traceId, reflect, keeper = null, afterConfigSave = null, sendJson, sendMethodNotAllowed,
}) {
    if (path === `${PREFIX}/sync`) {
      if (req.method !== 'POST') return sendMethodNotAllowed(res, 'POST')
      const body = await readJson(req)
      if (!body.ok) return sendJson(res, body.status, { ok: false, error: body.error })
      if (!bool(config?.sync?.enabled, false)) return sendJson(res, 501, { ok: false, error: 'sync_disabled' })
      const direction = String(body.value?.direction || 'pull')
      if (!['pull', 'push', 'both'].includes(direction)) return sendJson(res, 400, { ok: false, error: 'invalid_direction' })
      const dryRun = body.value?.dryRun !== false
      if (!dryRun && body.value?.confirm !== true) return sendJson(res, statusOf('confirm_required'), { ok: false, error: 'confirm_required' })
      const transport = new HttpSyncTransport({ baseUrl: value(config?.sync?.bridgeUrl, ''), log })
      if (!transport.baseUrl) return sendJson(res, 501, { ok: false, error: 'sync_bridge_unset' })
      // 身份必须与 dispatch 顶部同一口径（含宿主 userId）：旧实现没传宿主身份，
      // auto 模式 + Config userId 为空时会落到 'local'，同步错分区。
      const out = {}
      if (direction === 'pull' || direction === 'both') out.pull = await pullFromGateway({ backend, transport, identity, dryRun, traceId })
      if (direction === 'push' || direction === 'both') out.push = await pushToGateway({ backend, transport, identity, dryRun, traceId })
      return sendJson(res, 200, { ok: true, dryRun, trace_id: traceId, ...out })
    }


    if (path === `${PREFIX}/embed/backfill`) {
      if (req.method !== 'POST') return sendMethodNotAllowed(res, 'POST')
      if (!bool(config?.embed?.enabled, false)) return sendJson(res, 501, { ok: false, error: 'embed_disabled' })
      if (!keeper || typeof keeper.enqueue !== 'function') return sendJson(res, 501, { ok: false, error: 'keeper_unavailable' })
      // 手动动作允许重试失败项（自动 maintenance 不重置，避免无限重试烧算力）。
      const retried = (() => {
        try { return retryFailedVectors(backend.withDb((db) => db)).retried } catch (err) {
          log(`[whale-memory] vector retry skip: ${err?.message || err}`)
          return 0
        }
      })()
      // 只入队不等待：回填可能跑几十批（每批一次 embedding），面板请求不能挂几分钟。
      const queued = maybeEnqueueBackfill(keeper, { store: backend, config, log })
      // 手动动作立即唤醒 keeper：否则要等下一个 10min tick，按钮看起来「没反应」。
      // 不 await tick：vector handler 可能跑几十批，HTTP 必须立刻返回；失败只记日志。
      if (queued && typeof keeper.tick === 'function') void keeper.tick().catch(() => {})
      const pending = (() => {
        try { return vectorCounts(backend.withDb((db) => db)) } catch { return null }
      })()
      return sendJson(res, 200, { ok: true, queued, pending, retried })
    }


    if (path === `${PREFIX}/reflect`) {
      if (req.method !== 'POST') return sendMethodNotAllowed(res, 'POST')
      if (!reflect || typeof reflect.trigger !== 'function') {
        return sendJson(res, 501, { ok: false, error: 'reflect_unavailable' })
      }
      // 手动反思是显式动作：只接受"可判定会话身份"（lastRecall），或显式 fixed 配置的固定身份。
      // auto 下控制面身份可能在宿主 pending 时落到本地兜底，不能拿来触发写（§5.5.1/§5.8）。
      const runtime = runtimeIdentity && typeof runtimeIdentity === 'object' ? runtimeIdentity : null
      const mode = String(value(config?.identity?.mode, 'auto'))
      const chosen = runtime?.workspace ? runtime : (mode === 'fixed' ? identity : null)
      if (!chosen?.userId || !chosen?.workspace) {
        // 机器可读原因（0.8.1-10）：面板据此渲染可行动文案，而不是只看到 identity_required。
        // 路由仍拒写未知 workspace（§5.5.1 不回退）；这里只多给 reason，不放开任何写入。
        const reason = runtime?.workspace
          ? 'identity_incomplete'
          : mode === 'fixed' ? 'fixed_identity_incomplete' : 'no_session_identity'
        return sendJson(res, 400, { ok: false, error: 'identity_required', reason })
      }
      const result = await reflect.trigger({
        identity: {
          userId: String(chosen.userId),
          roleId: String(chosen.roleId || ''),
          workspace: String(chosen.workspace),
        },
        sessionId: String(runtime?.sessionId || ''),
        reason: 'manual',
      })
      if (result?.ok === false && result.reason === 'busy') return sendJson(res, 409, { ok: false, error: 'busy' })
      if (result?.ok === false && result.reason === 'identity_required') {
        return sendJson(res, 400, { ok: false, error: 'identity_required', reason: 'identity_required' })
      }
      return sendJson(res, 200, { ok: true, started: true, result })
    }


    if (path === `${PREFIX}/config` && req.method === 'POST') {
      const body = await readJson(req)
      if (!body.ok) return sendJson(res, body.status, { ok: false, error: body.error })
      const next = body.value?.config
      if (!next || typeof next !== 'object' || Array.isArray(next)) {
        return sendJson(res, 400, { ok: false, error: 'invalid_config' })
      }
      const patch = pickConfigKeys(next)
      if (Object.keys(patch).length === 0) {
        return sendJson(res, 400, { ok: false, error: 'invalid_config' })
      }
      try {
        const editor = ctx?.get?.('configEditor')
        if (!editor || typeof editor.edit !== 'function' || !ctx?.fiber?.entry) {
          return sendJson(res, 501, { ok: false, error: 'config_save_unavailable' })
        }
        let saved = null
        // 只按提交的叶子深合并；current 里的未提交字段原样保留。
        await editor.edit(ctx.fiber.entry, (current) => {
          saved = deepMergeLeaf(resolveRefsDeep(current || {}), patch)
          return saved
        })
        saved = readBackConfig(editor, ctx.fiber.entry, saved)
          || deepMergeLeaf(echoConfig(config), patch)
        syncRuntimeConfig(config, saved)
        // 摘要预算等「渲染时读取」的字段：保存即重渲染一次，保证下一轮看到的就是新预算。
        let agents = null
        try {
          agents = typeof afterConfigSave === 'function' ? afterConfigSave({ patch, config }) : null
        } catch (err) {
          log(`[whale-memory] config post-save hook fail-open: ${err?.message || err}`)
        }
        return sendJson(res, 200, agents ? { ok: true, agents } : { ok: true })
      } catch (err) {
        log(`[whale-memory] config save fail: ${err?.message || err}`)
        return sendJson(res, 501, { ok: false, error: 'config_save_failed' })
      }

    }

    if (path === `${PREFIX}/config` && req.method === 'GET') {
      return sendJson(res, 200, {
        ok: true,
        config: echoConfig(config),
        // B6：面板写请求要带的是**会话身份**（workspace 来自会话 cwd），不是控制面 Config 身份。
        // 旧实现回 identityView() → workspace 恒 '' → 面板 /recalls 永远只查共享分区（空页）。
        runtimeIdentity: runtimeIdentity || identityView(),
        identityView: identityView(),
        // 客户端据此决定是否给读写请求带显式身份；远端只读面板不得覆盖。
        identityOverride: Boolean(identityOverride),
      })
    }
  return false
}
