// 职责：注入总账只读端点（GET /inject/status）——四段字数 + 合计 + 规则事实。
// 依赖方向：host/inject-stats（记账）+ http-kit/shared ← 本文件；不 import core 业务、不写库、不调模型。

import { sendJson } from '../http-kit.js'
import { sendMethodNotAllowed } from './common.js'
import { lastInjection } from '../inject-stats.js'
import { PREFIX } from './prefix.js'

/** 空态：没有本会话注入事实时的稳定形状（面板/契约测试都按它渲染，不需要判 null）。 */
export function emptyInjectStatus(sessionId = '') {
  return {
    ok: true,
    at: null,
    sessionId: String(sessionId || ''),
    turn: null,
    step: null,
    rulesChars: 0,
    recallChars: 0,
    profileChars: 0,
    noticeChars: 0,
    totalChars: 0,
    keys: [],
    skipped: [],
    mode: '',
    cached: false,
    hits: 0,
  }
}

/**
 * 总账 payload（纯读）。
 *
 * 会话范围取 `identityState.lastRecall.sessionId`（hook 每步写入的"最近进入的会话"）：
 * 面板要的是"本次对话最近一步注入的字节"，不能用别的会话数字冒充；没有该会话记录就回空态。
 *
 * @param {{identityState?: object|null}} [args]
 * @returns {object} 见 `emptyInjectStatus` 的字段集合
 */
export function injectStatusPayload({ identityState = null } = {}) {
  const sessionId = identityState && typeof identityState === 'object' && identityState.lastRecall
    ? String(identityState.lastRecall.sessionId || '')
    : ''
  if (!sessionId) return emptyInjectStatus('')
  const entry = lastInjection({ sessionId })
  if (!entry) return emptyInjectStatus(sessionId)
  return {
    ok: true,
    at: entry.at,
    sessionId: entry.sessionId,
    turn: entry.turn,
    step: entry.step,
    rulesChars: entry.rulesChars,
    recallChars: entry.recallChars,
    profileChars: entry.profileChars,
    noticeChars: entry.noticeChars,
    totalChars: entry.totalChars,
    keys: entry.keys,
    skipped: entry.skipped,
    mode: entry.mode,
    cached: entry.cached,
    hits: entry.hits,
  }
}

/**
 * 路由入口：命中返回 true（已写响应），未命中返回 false 交给后续组。
 * @param {{req:object,res:object,path:string,identityState?:object|null}} ctx
 * @returns {boolean}
 */
export function handleInjectStatus({ req, res, path, identityState = null } = {}) {
  if (String(path || '') !== `${PREFIX}/inject/status`) return false
  if (req.method !== 'GET') {
    sendMethodNotAllowed(res, 'GET')
    return true
  }
  sendJson(res, 200, injectStatusPayload({ identityState }))
  return true
}
