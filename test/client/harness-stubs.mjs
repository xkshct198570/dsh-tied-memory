/**
 * 渲染双件的外部依赖桩：fetch（含 POST /config 回显）与 localStorage 种子。
 *
 * 为什么单独成文件：render-harness 是“最小 React 运行时”，体量闸对它按既有基线只减不增
 * （铁律 23 + scripts/lint-size.mjs）；把网络/存储桩拆出来，主件才能继续做纯运行时。
 * 依赖方向：harness → 本文件；本文件只用 node 原生能力，不 import 业务代码。
 */

/**
 * 建 fetch 桩：记录请求（可选）、按路径分发读接口、把 POST /config 合并回本地 config。
 * @param {object} config 当前配置（会被 POST /config 就地合并，模拟宿主保存后回读）
 * @param {{calls?: object[], reflectPost?: object, wrapPost?: object, wrapStatus?: object,
 *   wrapSessions?: object, wrapReport?: object, recallTest?: object, stats?: object, conflicts?: object, evolution?: object, nodeDetail?: object, nodesList?: object, configBody?: object}} extra 用例定制
 * @returns {(url: string, opts?: object) => Promise<{ok: boolean, status: number, json: () => Promise<object>}>}
 */
export function createFetchStub(config, extra = {}) {
  const respond = (spec) => ({ ok: spec.status >= 200 && spec.status < 300, status: spec.status, json: async () => spec.body })
  return async (url, opts) => {
    const path = String(url)
    if (extra.calls) {
      extra.calls.push({
        path,
        method: String((opts && opts.method) || 'GET').toUpperCase(),
        body: opts && typeof opts.body === 'string' ? opts.body : null,
      })
    }
    const isPost = Boolean(opts && String(opts.method || '').toUpperCase() === 'POST')
    // POST /config 必须回显：宿主保存后 GET 会带回新值；双件照抄旧值会让“保存后回读”类用例
    // 假绿/假红（例如 panel.tab 保存后应切页签，回读旧 tab 就永远切不动，2026-12-12）。
    if (isPost && path.endsWith('/config') && opts && typeof opts.body === 'string') {
      try {
        const payload = JSON.parse(opts.body)
        if (payload && payload.config) mergeConfig(config, payload.config)
      } catch { /* 坏 payload 交给用例断言 */ }
    }
    if (isPost && path.endsWith('/reflect')) {
      return respond(extra.reflectPost || { status: 200, body: { ok: true, started: true, result: { added: 1, material: 2 } } })
    }
    if (isPost && path.endsWith('/wrap')) {
      return respond(extra.wrapPost || { status: 200, body: { ok: true, runId: 9, state: 'queued' } })
    }
    if (isPost && path.endsWith('/write/review')) return respond(extra.reviewPost || { status: 200, body: { ok: true, id: 'n-review-test' } })
    const body = path.endsWith('/config')
      ? (extra.configBody || { ok: true, config })
      : path.endsWith('/stats') && extra.stats
        ? extra.stats
        : path.endsWith('/wrap/status') && extra.wrapStatus
        ? extra.wrapStatus
        : path.includes('/wrap/sessions')
          ? (extra.wrapSessions || { ok: true, items: [], auto: { enabled: false, idleMinutes: 10 } })
          : path.includes('/wrap/report') && extra.wrapReport ? extra.wrapReport
            : path.endsWith('/recall-test') && extra.recallTest ? extra.recallTest
              : path.includes('/conflicts') && extra.conflicts ? extra.conflicts
                : path.includes('/writes') && extra.writes ? extra.writes
                  : path.includes('/inject/status') && extra.injectStatus ? extra.injectStatus
              : path.includes('/evolution') && extra.evolution
                  ? extra.evolution
                  : /\/nodes\/[^/?]+/.test(path) && extra.nodeDetail
                    ? extra.nodeDetail
                    : path.includes('/nodes?') && extra.nodesList
                      ? extra.nodesList
                      : { ok: true, items: [], series: [], stats: {} }
    return { ok: true, status: 200, json: async () => body }
  }
}

/** 把补丁深合并进配置对象（对象递归、数组/标量覆盖）。 */
export function mergeConfig(target, patch) {
  for (const [key, value] of Object.entries(patch || {})) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      target[key] = mergeConfig(target[key] && typeof target[key] === 'object' ? { ...target[key] } : {}, value)
    } else {
      target[key] = value
    }
  }
  return target
}

/** localStorage 桩：openGroups 是「多组展开」种子（写入同一个 wm.settings.open.v1 键）。 */
export function createLocalStorageStub(extra = {}) {
  return {
    store: new Map([['wm.settings.open.v1', JSON.stringify({ ...(extra.openGroups || {}) })]]),
    getItem(key) { return this.store.has(key) ? this.store.get(key) : null },
    setItem(key, value) { this.store.set(key, String(value)) },
  }
}
