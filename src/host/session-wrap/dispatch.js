/**
 * Session Wrap 的分流阶段：普通记忆（走 ingest 闸）/ 日常自动记忆 episode（append-only）/ 规则提案 /
 * 待办不落长期记忆。
 *
 * 拆分（P2c）：本文件只做“蒸馏条目→落库/提案”，不调模型、不出报告；
 * 失败分“可重试（write_failed:）”与“终态跳过”，续跑按 item.status 幂等。
 * 依赖方向：host → shared + core/wrap-runs + 同目录 ingest；不 import 门面。
 */
import { bool } from '../../shared/config-values.js'
import { autoMemoryOf } from '../../shared/auto-memory.js'
import { updateRun } from '../../core/wrap-runs.js'
import { ingestItem, runPatchOf } from './ingest.js'

/** 单条记忆写入的来源标记：候选按 origin=session-wrap 过滤/回查。 */
export const WRAP_ORIGIN = 'session-wrap'
/** 日常自动记忆 episode 的来源标记：保留期/面板统计/回退都按它筛选。 */
export const AUTO_MEMORY_ORIGIN = 'auto-memory'
/**
 * 走既有价值闸的 kind（不含 episode/rule/open_loop）。
 *
 * episode 故意不加入：reconcile 按本集合收集邻居与决策，工作轨迹不应被整合器改写/合并；
 * episode 的落库走下面的独立分支（append-only 窄豁免）。
 */
export const KINDS_WRITTEN = new Set(['lesson', 'decision', 'preference', 'fact'])

export const LEVEL_OF_KIND = Object.freeze({
  lesson: 'important', decision: 'important', preference: 'normal', fact: 'normal', rule: 'important',
})
export const TYPE_OF_KIND = Object.freeze({
  lesson: 'procedural', decision: 'semantic', preference: 'semantic', fact: 'semantic', rule: 'procedural',
})
/**
 * 蒸馏条目 kind → nodes.layer（v7 单一映射表；rule 只产提案、open_loop 不落库，故都无 layer）。
 * 为什么集中在这里：与 LEVEL_OF_KIND/TYPE_OF_KIND 同处一处定义，dispatch 与 reconcile 共用，
 * 禁止在落库侧再写一张 switch（铁律 2）。
 */
export const LAYER_OF_KIND = Object.freeze({
  lesson: 'lesson', decision: 'fact', fact: 'fact', preference: 'user', episode: 'fact',
})

/** 写入结果 → item 状态（dispatch 的两条分支共用，避免各抄一份字段映射）。 */
function markWritten(item, written) {
  return {
    ...item,
    status: written.status,
    nodeId: written.nodeId || '',
    action: String(written.action || ''),
    ...(written.status.startsWith('write_failed:')
      ? { failure: written.reason || written.status.slice('write_failed:'.length) }
      : {}),
  }
}

/** write_failed 计入本轮 failures（调用方据此把 run 标 failed 并可重试）。 */
function noteFailure(failures, index, status, reason) {
  const code = String(status || '').startsWith('write_failed:')
    ? String(status).slice('write_failed:'.length)
    : String(reason || 'write_failed')
  failures.push({ index, reason: `write_failed:${code}` })
}

/**
 * 执行分流阶段。
 * @param {{
 *   items:any[], distilled:any, spool:any, runId:number, config:any, backend:any, ingest:object,
 *   withDb:Function, createProposal:Function, log?:Function,
 * }} deps
 * @returns {Promise<{items:any[], failures:any[]}>}
 */
export async function dispatchPhase({
  items, distilled, spool, runId, config, backend, ingest,
  withDb, createProposal, log = () => {},
}) {
  const writeEnabled = bool(config?.write?.enabled, true)
  const rulesEnabled = bool(config?.rules?.enabled, true)
  // 开关在**落库时**现取：排队期间用户关掉 autoMemory，已排队的 run 也不得再写 episode。
  const auto = autoMemoryOf(config)
  // 只有 idle/disposed 自动触发才产 episode；显式/手动收尾即使开关开着也不写（两书验收 1）。
  const autoTriggered = auto.enabled && (String(spool.trigger) === 'idle' || String(spool.trigger) === 'disposed')
  const failures = []
  const list = Array.isArray(items) ? items : []
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i]
    const status = String(item.status || 'pending')
    // 写失败是可重试状态：进入本轮重新尝试；其余终态直接跳过（续跑幂等）。
    const retryable = status.startsWith('write_failed:')
    if (status !== 'pending' && !retryable) continue
    if (!KINDS_WRITTEN.has(item.kind) && item.kind !== 'episode' && item.kind !== 'rule' && item.kind !== 'open_loop') {
      list[i] = { ...item, status: 'skipped:unknown_kind' }
    } else if (item.kind === 'open_loop') {
      list[i] = { ...item, status: 'open_loop' }
    } else if (item.kind === 'rule') {
      if (!rulesEnabled) {
        list[i] = { ...item, status: 'skipped:rules_disabled' }
      } else {
        try {
          const proposal = createProposal({
            text: item.text,
            source: 'session-wrap',
            identity: spool.identity,
            traceId: `wrap:${runId}`,
            sessionId: String(spool.sessionId || ''),
            config,
            log,
          })
          list[i] = proposal?.ok
            ? { ...item, status: 'proposal', proposalId: String(proposal.proposal?.id || ''), cooling: Boolean(proposal.cooling) }
            : { ...item, status: `proposal_rejected:${String(proposal?.code || 'unknown').slice(0, 80)}` }
        } catch (err) {
          failures.push({ index: i, reason: `proposal_error:${String(err?.message || err).slice(0, 120)}` })
          list[i] = { ...item, status: 'write_failed:proposal_error' }
        }
      }
    } else if (item.kind === 'episode') {
      // episode 只在开关开启且自动触发时落库；关闭/显式收尾时即使断点里已有 episode 也不补写。
      if (!auto.enabled) {
        list[i] = { ...item, status: 'skipped:auto_memory_disabled' }
      } else if (!autoTriggered) {
        list[i] = { ...item, status: 'skipped:not_auto_trigger' }
      } else if (!writeEnabled) {
        list[i] = { ...item, status: 'skipped:write_disabled' }
      } else {
        const written = await ingestItem({
          backend,
          item,
          identity: spool.identity,
          runId,
          // episode 是用户显式开关授权的日常工作轨迹，不受 wrap.ingest.mode=review 影响：
          // 那条 review 是“普通长期记忆全部先审”的回退，不该把自动记忆退回候选队列。
          ingest: { ...(ingest && typeof ingest === 'object' ? ingest : {}), mode: 'auto' },
          origin: AUTO_MEMORY_ORIGIN,
          source: 'self',
          level: 'important',
          memoryType: 'episodic',
          layer: LAYER_OF_KIND.episode,
          tags: ['session-wrap', 'auto-memory', ...(Array.isArray(item.tags) ? item.tags : [])].slice(0, 8),
          episode: true,
        })
        list[i] = markWritten(item, written)
        if (written.status.startsWith('write_failed:')) noteFailure(failures, i, written.status, written.reason)
      }
    } else if (!writeEnabled) {
      list[i] = { ...item, status: 'skipped:write_disabled' }
    } else {
      const written = await ingestItem({
        backend,
        item,
        identity: spool.identity,
        runId,
        ingest,
        origin: WRAP_ORIGIN,
        // wrap 自产记忆写 source='self'：owner 属保护面，会让后续相似写入永远只能审核（B14）。
        source: 'self',
        level: LEVEL_OF_KIND[item.kind] || 'normal',
        memoryType: TYPE_OF_KIND[item.kind] || 'semantic',
        layer: LAYER_OF_KIND[item.kind],
        tags: ['session-wrap', ...(Array.isArray(item.tags) ? item.tags : [])].slice(0, 8),
      })
      list[i] = markWritten(item, written)
      if (written.status.startsWith('write_failed:')) noteFailure(failures, i, written.status, written.reason)
    }
    withDb((db) => updateRun(db, runId, { ...runPatchOf(distilled, list), phase: 'written' }))
  }
  return { items: list, failures }
}
