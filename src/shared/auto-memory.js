// 职责：autoMemory（日常自动记忆）配置的单一解算与后台自动触发判据；依赖 ./config-values.js（解 volatile Ref）；被 host/session-wrap、host/session-capture、core/keeper、host/config-util 与测试 import；不 import host/core。

import { bool, num, value } from './config-values.js'

/** 出厂缺省（与 src/host/config.js autoMemory 组逐叶一致）。 */
export const AUTO_MEMORY_DEFAULTS = Object.freeze({
  enabled: false,
  retentionDays: 30,
  maxPerRun: 2,
  model: '',
})

const RETENTION_MAX_DAYS = 3650
const MAX_EPISODES_PER_RUN = 5

/**
 * autoMemory 配置 → 纯值对象（唯一解算点）。
 *
 * 为什么单独成模块：session-wrap、session-capture、keeper maintenance、面板状态四处都要读这组值；
 * 各写一次 Math.min/Ref 解包迟早漂移，且"默认关"一旦在某处写成默认开就是静默烧 token。
 *
 * @param {unknown} config 完整 Config（autoMemory 可能是 Ref/普通对象/缺失）
 * @returns {{ enabled: boolean, retentionDays: number, maxPerRun: number, model: string }}
 */
export function autoMemoryOf(config) {
  const raw = value(config?.autoMemory)
  const group = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const enabled = bool(group.enabled, AUTO_MEMORY_DEFAULTS.enabled)
  const retentionRaw = Math.floor(num(group.retentionDays, AUTO_MEMORY_DEFAULTS.retentionDays))
  const retentionDays = Math.max(0, Math.min(RETENTION_MAX_DAYS, Number.isFinite(retentionRaw) ? retentionRaw : AUTO_MEMORY_DEFAULTS.retentionDays))
  const perRaw = Math.floor(num(group.maxPerRun, AUTO_MEMORY_DEFAULTS.maxPerRun))
  const maxPerRun = Math.max(1, Math.min(MAX_EPISODES_PER_RUN, Number.isFinite(perRaw) ? perRaw : AUTO_MEMORY_DEFAULTS.maxPerRun))
  const model = String(value(group.model, AUTO_MEMORY_DEFAULTS.model) ?? '').trim()
  return { enabled, retentionDays, maxPerRun, model }
}

/**
 * 后台自动触发判据（单一真源）：`autoMemory.enabled` 一次动作同时打开 idle/disposed 并视为成本确认；
 * 旧 `wrap.idle / wrap.disposed / wrap.autoCostAck` 继续以 OR 语义保留。
 *
 * 注意：这里只回答"是否允许后台自动触发"，`wrap.enabled` 仍由调用方的总闸判断。
 *
 * @param {unknown} config 完整 Config
 * @returns {{ idle: boolean, disposed: boolean, acknowledged: boolean, byAutoMemory: boolean }}
 */
export function autoTriggerOf(config) {
  const auto = autoMemoryOf(config)
  const rawWrap = value(config?.wrap)
  const wrap = rawWrap && typeof rawWrap === 'object' && !Array.isArray(rawWrap) ? rawWrap : {}
  return {
    idle: bool(wrap.idle, false) || auto.enabled,
    disposed: bool(wrap.disposed, false) || auto.enabled,
    // 显式打开 autoMemory 就是成本确认：用户已经知道"会话结束会调用一次模型"。
    acknowledged: bool(wrap.autoCostAck, false) || auto.enabled,
    byAutoMemory: auto.enabled,
  }
}
