/**
 * Session Wrap 的 spool 与 run 生命周期：原子读写、路径、TTL 清扫、终态落库、触发/入队/对账。
 *
 * 拆分（P2c）：文件 I/O 与 run 状态机集中在本文件；蒸馏/分流/报告分别在 distill/dispatch/report.js；
 * 编排与装配留在门面 session-wrap.js。
 * 依赖方向：host → shared + core/wrap-runs；不 import 门面（避免环）。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { value } from '../../shared/config-values.js'
import { countRunsToday, createRun, findRun, getRun, updateRun } from '../../core/wrap-runs.js'
import { skipAutoOf } from '../../core/wrap-prefs.js'

/** 后台自动触发的成本确认：autoMemory 开关即确认（与 session-wrap 同一解算），旧配置兜底。 */
function acknowledgedOf(cfg) {
  return Boolean(cfg?.autoTrigger ? cfg.autoTrigger.acknowledged : cfg?.autoCostAck)
}

/** 数据目录：优先真实库文件所在目录（dataDir 空时 openDb 会落到 DSH_HOME），
 * 这样 spool/reports 与 memory.db 永远同根，灾备/清理不会两处漂移。
 * @param {any} backend @param {any} config @returns {string} */
export function resolveDataDir(backend, config) {
  try {
    const file = String(backend?.dbFile || '').trim()
    if (file) return dirname(file)
  } catch { /* dbFile getter 失败：回落配置 */ }
  const raw = String(value(config?.dataDir, '') || '').trim()
  if (raw) return resolve(raw)
  const home = String(process.env.DSH_HOME || '').trim() || join(homedir(), '.dsh')
  return join(home, 'whale-memory')
}

/** 安全 JSON：坏文件返回 null（调用方给可见失败，不当作空材料）。 */
export function readJsonFile(path) {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch { return null }
}

/** 原子写（同目录 tmp + rename）：崩溃不会留下半截 JSON。 */
export function atomicWrite(path, text, mode = 0o600) {
  const tmp = `${path}.tmp.${process.pid}`
  try { rmSync(tmp, { force: true }) } catch { /* noop */ }
  writeFileSync(tmp, text, { encoding: 'utf8', mode })
  renameSync(tmp, path)
}

/** spool 文件路径由 run id + material_hash 前缀决定（同一 run 重试复用同一文件）。 */
export function spoolPathOf(spoolDir, run) {
  return join(spoolDir, `run-${Number(run.id)}-${String(run.material_hash || '').slice(0, 32)}.json`)
}

export function removeSpool(path) {
  if (!path) return false
  try { rmSync(path, { force: true }); return true } catch { return false }
}

/** 终态收尾：更新 run，按需删 spool（DB 写失败时保留材料，重启对账还能续跑）。 */
export function finishRun({ withDb, log = () => {} }, runId, state, patch = {}, { deleteSpool = false, spoolPath = '' } = {}) {
  let run = null
  try {
    run = withDb((db) => updateRun(db, runId, { state, ...patch }).run)
  } catch (err) {
    log(`[whale-memory] wrap finish(${state}) failed: ${err?.message || err}`)
  }
  if (deleteSpool && run) removeSpool(spoolPath)
  return run
}

/** 终态必须真的落库才算完成：失败一律抛错交给 keeper 退避重试。 */
export function finishOrThrow(deps, runId, state, patch = {}, opts = {}) {
  const run = finishRun(deps, runId, state, patch, opts)
  if (!run) throw new Error(`finalize_failed:${state}`)
  return run
}

/** 把采集快照写进 spool：先落 spool 再入队；0600、目录 0700。 */
export function writeSpoolSnapshot({ spoolDir, run, sessionId, identity, header, trigger, hash, at, material, now }) {
  mkdirSync(spoolDir, { recursive: true, mode: 0o700 })
  const snapshot = {
    runId: Number(run.id),
    sessionId: String(sessionId),
    identity: {
      userId: String(identity?.userId || ''), roleId: String(identity?.roleId || ''), workspace: String(identity?.workspace || ''),
    },
    header: { id: header?.id || String(sessionId), cwd: header?.cwd || '' },
    trigger,
    hash: String(hash),
    startedAt: Number(at) || now(),
    material: {
      turns: Array.isArray(material?.turns) ? material.turns : [],
      seqTo: Number(material?.seqTo) || 0,
      chars: Number(material?.chars) || 0,
    },
  }
  const spoolPath = spoolPathOf(spoolDir, run)
  atomicWrite(spoolPath, JSON.stringify(snapshot), 0o600)
  return { spoolPath, snapshot }
}

export function spoolStats(spoolDir) {
  try {
    if (!existsSync(spoolDir)) return { files: 0, bytes: 0 }
    let files = 0
    let bytes = 0
    for (const name of readdirSync(spoolDir)) {
      if (!name.endsWith('.json')) continue
      try {
        files += 1
        bytes += statSync(join(spoolDir, name)).size
      } catch { /* 文件刚被删：忽略 */ }
    }
    return { files, bytes }
  } catch { return { files: 0, bytes: 0 } }
}

/** spool TTL 清扫：只删超过 TTL 的文件；终态由 execute 自己删，不在清扫里猜状态。 */
export function sweepSpool({ spoolDir, ttlHours, fallbackTtlHours, log = () => {} }) {
  // 单一 clamp：显式 ttl 为假值（0/null/空串）时回落到配置值；两者都 0 才强制 1h。
  const ttl = Math.max(1, Number(ttlHours) || Number(fallbackTtlHours))
  let deleted = 0
  try {
    if (!existsSync(spoolDir)) return { deleted: 0 }
    const cutoff = Date.now() - ttl * 3600_000
    for (const name of readdirSync(spoolDir)) {
      const abs = join(spoolDir, name)
      try {
        if (statSync(abs).mtimeMs < cutoff) { rmSync(abs, { force: true }); deleted += 1 }
      } catch { /* 并发删除/权限：跳过 */ }
    }
  } catch (err) {
    log(`[whale-memory] wrap spool sweep fail-open: ${err?.message || err}`)
  }
  return { deleted }
}

function snapshotTurns(material) {
  return Array.isArray(material?.turns) ? material.turns.length : 0
}

/**
 * 触发/入队服务：把采集器交来的触发变成幂等 run + spool + wrap job。
 * @param {{
 *   withDb:Function, keeper:any, captureRef:{current:any}, wrapCfg:()=>any,
 *   spoolDir:()=>string, now:()=>number, log?:Function, supported:boolean,
 *   state:{disposed:boolean,lastSkip:any,lastManual:any},
 * }} deps
 */
export function createTriggerService({ withDb, keeper, captureRef, wrapCfg, spoolDir, now, log = () => {}, supported, state, wrapQueue = null, pumpQueue = () => {} }) {
  const jobLive = (jobId) => {
    if (!jobId) return false
    try {
      const row = withDb((db) => db.prepare('SELECT state FROM jobs WHERE id=?').get(Number(jobId)))
      return Boolean(row && (row.state === 'queued' || row.state === 'running'))
    } catch { return false }
  }

  /**
   * 排队/运行中的 wrap job 数。必须查库而不是 keeper.status()：后者只取最近 200 条，
   * 旧 job 会被挤出窗口，busy 闸随之失效（审查 P2）。
   */
  const activeWrapJobs = () => {
    try {
      return withDb((db) => Number(db.prepare(
        "SELECT count(*) AS n FROM jobs WHERE kind='wrap' AND state IN ('queued','running')",
      ).get()?.n || 0))
    } catch { return 0 }
  }

  /** 自动触发闸：每天上限 + 已有 wrap job 在跑（避免空闲 tick 堆 job）。 */
  const autoGate = () => {
    if (!supported) return { ok: false, reason: 'unsupported_backend' }
    const cfg = wrapCfg()
    if (!cfg.enabled) return { ok: false, reason: 'wrap_disabled' }
    // 队列上限随配置现取：面板改完立即生效，不必等重启（schema 已夹 1..32）。
    if (wrapQueue && typeof wrapQueue.setLimit === 'function') wrapQueue.setLimit(cfg.maxQueued)
    // B10 成本闸：后台空闲/关闭触发会真实调用模型；没有显式成本确认一律不跑（不是"记得关"）。
    // autoMemory 开关即成本确认（autoTriggerOf 已做 OR），旧 wrap.autoCostAck 语义不变。
    if (!acknowledgedOf(cfg)) return { ok: false, reason: 'auto_cost_not_acknowledged' }
    try {
      const today = withDb((db) => countRunsToday(db, now(), { triggers: ['idle', 'disposed'] }))
      if (today >= cfg.maxRunsPerDay) return { ok: false, reason: 'rate_limited' }
    } catch { return { ok: false, reason: 'db_error' } }
    if (activeWrapJobs() > 0) return { ok: false, reason: 'busy' }
    return { ok: true }
  }

  /** 入队一条 wrap job；payload 只含指针，不含任何对话正文。 */
  const enqueueJob = (run, spoolPath) => {
    const jobId = keeper.enqueue('wrap', { runId: Number(run.id), spoolPath, materialHash: run.material_hash })
    withDb((db) => updateRun(db, run.id, { job_id: Number(jobId), state: 'queued' }))
    if (typeof keeper.tick === 'function') {
      try {
        const task = keeper.tick()
        if (task && typeof task.catch === 'function') {
          task.catch((err) => log(`[whale-memory] wrap kick tick fail-open: ${err?.message || err}`))
        }
      } catch (err) {
        log(`[whale-memory] wrap kick tick fail-open: ${err?.message || err}`)
      }
    }
    return Number(jobId)
  }

  /**
   * 采集器交来的触发：幂等建 run → 写 spool → 入队。
   * 显式/手动允许重置终态；自动触发绝不复活终态（防止空闲 tick 反复烧模型）。
   */
  async function onTrigger({ sessionId, trigger = 'manual', material, identity, header, hash, now: at }) {
    if (state.disposed) return { ok: false, reason: 'disposed' }
    if (!supported) return { ok: false, reason: 'unsupported_backend' }
    const cfg = wrapCfg()
    if (!cfg.enabled) return { ok: false, reason: 'wrap_disabled' }
    // 队列上限随配置现取：面板改完立即生效，不必等重启（schema 已夹 1..32）。
    if (wrapQueue && typeof wrapQueue.setLimit === 'function') wrapQueue.setLimit(cfg.maxQueued)
    const tx = String(trigger || 'manual')
    const auto = tx === 'idle' || tx === 'disposed'
    // B10 成本闸只拦后台自动触发（空闲/关闭）：显式/手动是用户当场动作，不受此闸。
    if (auto && !acknowledgedOf(cfg)) return { ok: false, reason: 'auto_cost_not_acknowledged' }
    // S2：per-session 跳过只拦自动触发（空闲/关闭）；手动/显式始终可用。
    if (auto) {
      try {
        if (withDb((db) => skipAutoOf(db, String(sessionId)))) {
          return { ok: false, reason: 'session_skipped' }
        }
      } catch { /* 读 prefs 失败按不跳过（收尾不能被配置读失败拖死） */ }
    }
    // 同会话恒定 ≤1 个未完成 run（不同 material）：队列只记“未开跑”的项，正在跑的已出队，
    // 所以这里必须查库（总纲 §5.2 的 session_queue_full 不能靠内存队列单独判）。
    if (!auto) {
      try {
        const active = withDb((db) => db.prepare(
          "SELECT id,material_hash FROM wrap_runs WHERE session_id=? AND state IN ('queued','running') LIMIT 1",
        ).get(String(sessionId)))
        if (active && String(active.material_hash || '') !== String(hash || '')) {
          return { ok: false, reason: 'session_queue_full' }
        }
      } catch { /* 读库失败不阻断：后续 createRun/容量闸仍会再判 */ }
    }
    if (auto) {
      const gate = autoGate()
      if (!gate.ok) {
        // 关闭会话是一次性事件（会话随后被删）：run 正在跑时丢材料等于这次工作永远没记录。
        // 允许排到内存队列上限内；日限/未确认/库错仍直接拦（那些是策略而非瞬时忙）。
        const queueable = gate.reason === 'busy' && tx === 'disposed'
        if (!queueable) {
          state.lastSkip = { at: now(), trigger: tx, reason: gate.reason }
          return gate
        }
        log(`[whale-memory] wrap disposed queued while busy run in flight`)
      }
    }
    // 内存队列里已有本会话的待跑项（只含未开跑的项；正在跑的已出队）：
    // 同 hash 幂等返回；不同 hash 明确拒绝。必须在 createRun 之前判——否则会为被拒材料插一条
    // 无 spool/job 的幽灵 queued run，采集器却收到 ok:true 并推进去重，材料静默丢失（复审缺陷 A）。
    if (wrapQueue) {
      const pending = wrapQueue.entryOf(String(sessionId))
      if (pending) {
        if (String(pending.materialHash) === String(hash || '')) {
          return {
            ok: true, runId: pending.runId, existing: true, queued: true, state: 'queued',
            position: wrapQueue.positionOf(pending.runId),
          }
        }
        state.lastSkip = { at: now(), trigger: tx, reason: 'session_queue_full', runId: pending.runId }
        log(`[whale-memory] wrap trigger rejected session=${String(sessionId)} reason=session_queue_full queuedRun=${pending.runId}`)
        return { ok: false, reason: 'session_queue_full', queued: true, runId: pending.runId }
      }
    }
    // 终态重试同样受容量闸约束：队列满时直接拒绝，不把 skipped/failed 行重置成 queued 再失败——
    // 终态原因与 attempts 是审计证据，不能因一次没进队列的点击被改写（独立复核 P3-1）。
    if (!auto && wrapQueue) {
      let prior = null
      try { prior = withDb((db) => findRun(db, String(sessionId), hash)) } catch { prior = null }
      if (prior && (prior.state === 'failed' || prior.state === 'skipped')) {
        const gate = wrapQueue.canAccept(String(sessionId))
        if (!gate.ok) {
          const reason = gate.reason || 'busy_queue_full'
          state.lastSkip = { at: now(), trigger: tx, reason, runId: prior.id }
          log(`[whale-memory] wrap trigger rejected session=${String(sessionId)} reason=${reason} terminalRun=${prior.id}`)
          return { ok: false, reason }
        }
      }
    }
    let created
    try {
      created = withDb((db) => createRun(db, {
        sessionId, materialHash: hash, trigger: tx, identity,
        now: now(), reset: !auto,
      }))
    } catch (err) {
      log(`[whale-memory] wrap create run fail-open: ${err?.message || err}`)
      return { ok: false, reason: 'db_error' }
    }
    if (!created?.ok) return { ok: false, reason: created?.error || 'invalid_key' }
    let run = created.run
    if (created.done) {
      try { captureRef?.current?.advance?.(String(sessionId), Number(material?.seqTo) || 0) } catch { /* 已成功，推进失败只影响去重 */ }
      return { ok: true, runId: run.id, existing: true, done: true, state: run.state }
    }
    if (!created.active && !created.reset) {
      return { ok: true, runId: run.id, existing: true, done: false, state: run.state }
    }
    if (run.state === 'queued' || run.state === 'running') {
      if (jobLive(run.job_id)) return { ok: true, runId: run.id, existing: true, state: run.state }
    }
    // 容量闸必须在写 spool/建 job 之前，且自动触发同样适用：队列满时明确 409，不落半成品材料。
    // 被拒时只收掉本次 createRun 新建/重置的行——否则会留下无 spool/job 的幽灵 queued run，
    // 采集器拿到 ok:false 会继续保留材料，下一次触发可再试（复审缺陷 B）。
    if (wrapQueue) {
      const gate = wrapQueue.canAccept(String(sessionId))
      if (!gate.ok) {
        const reason = gate.reason || 'busy_queue_full'
        // reset 路径已在上面的终态前置闸拦掉；这里只收本次新建的行，避免留下幽灵 queued run。
        if (created.created) {
          try {
            withDb((db) => updateRun(db, run.id, { state: 'failed', error: `queue_rejected:${reason}` }))
          } catch { /* 日志已可见 */ }
        }
        state.lastSkip = { at: now(), trigger: tx, reason, runId: run.id }
        log(`[whale-memory] wrap trigger rejected session=${String(sessionId)} reason=${reason} run=${run.id}`)
        return { ok: false, reason }
      }
    }

    let spoolPath
    try {
      ;({ spoolPath } = writeSpoolSnapshot({
        spoolDir: spoolDir(), run, sessionId, identity, header, trigger: tx, hash, at, material, now,
      }))
    } catch (err) {
      log(`[whale-memory] wrap spool write failed: ${err?.message || err}`)
      try {
        withDb((db) => updateRun(db, run.id, { state: 'failed', error: `spool_write_failed:${String(err?.message || err).slice(0, 120)}` }))
      } catch { /* 可见失败已进日志 */ }
      return { ok: false, reason: 'spool_write_failed' }
    }
    // 入内存队列；真正踢 keeper 由 pumpQueue 决定（队首且无 wrap job 在跑）。
    let position = null
    if (wrapQueue) {
      const queued = wrapQueue.enqueue({
        sessionId: String(sessionId), runId: run.id, materialHash: hash, trigger: tx, at: Date.now(),
      })
      if (!queued.ok) {
        try { withDb((db) => updateRun(db, run.id, { state: 'failed', error: `queue_rejected:${queued.reason || 'unknown'}` })) } catch { /* 日志已可见 */ }
        return { ok: false, reason: queued.reason || 'busy_queue_full' }
      }
      position = queued.position
    } else {
      // 无队列（单测/旧装配）：直接入队 keeper，行为与 0.6.x 一致。
      try { enqueueJob(run, spoolPath) } catch (err) {
        log(`[whale-memory] wrap enqueue failed: ${err?.message || err}`)
        return { ok: false, reason: 'enqueue_failed' }
      }
    }
    run = withDb((db) => getRun(db, run.id))
    state.lastManual = { at: now(), trigger: tx, runId: run.id }
    log(`[whale-memory] wrap queued run=${run.id} trigger=${tx} turns=${snapshotTurns(material)} hash=${String(hash).slice(0, 12)} position=${position ?? '-'}`)
    if (wrapQueue) {
      try { pumpQueue() } catch (err) { log(`[whale-memory] wrap pump fail-open: ${err?.message || err}`) }
    }
    return { ok: true, queued: true, runId: run.id, existing: Boolean(created.existing), state: run.state, position }
  }

  return { onTrigger, autoGate, activeWrapJobs, jobLive, enqueueJob }
}

/**
 * 启动对账：queued/running 的 run 没有活 job 时补一条（进程死在入队与执行之间）。
 * 不重跑 done；spool 丢失的 run 标 failed（可见），不伪造成功。
 */
export function reconcileRuns({ withDb, log = () => {}, jobLive, enqueueJob, spoolDir }) {
  let rows = []
  try {
    rows = withDb((db) => db.prepare(`SELECT id,state,job_id,material_hash FROM wrap_runs
      WHERE state IN ('queued','running') ORDER BY id LIMIT 100`).all())
  } catch (err) {
    log(`[whale-memory] wrap reconcile read failed: ${err?.message || err}`)
    return { checked: 0, requeued: 0, failed: 0, abandoned: 0 }
  }
  let requeued = 0
  let failed = 0
  let abandoned = 0
  for (const row of rows) {
    if (jobLive(row.job_id)) continue
    const path = spoolPathOf(spoolDir, row)
    if (row.state === 'queued') {
      // S1b 队列是内存态：重启后 queued 且没有活 job = 队列已清空，不静默续跑，
      // 明确标 failed/queue_cleared 并删 spool（UI 提示“队列已清理，如需收尾请再点”）。
      try {
        withDb((db) => updateRun(db, row.id, { state: 'failed', error: 'queue_cleared' }))
        removeSpool(path)
        abandoned += 1
      } catch { /* 下一次启动再试 */ }
      continue
    }
    if (!existsSync(path)) {
      try {
        withDb((db) => updateRun(db, row.id, { state: 'failed', error: 'spool_missing' }))
        failed += 1
      } catch { /* 下一次启动再试 */ }
      continue
    }
    try {
      enqueueJob(row, path)
      requeued += 1
    } catch (err) {
      log(`[whale-memory] wrap reconcile enqueue failed: ${err?.message || err}`)
    }
  }
  if (requeued || failed || abandoned) log(`[whale-memory] wrap reconcile requeued=${requeued} failed=${failed} abandoned=${abandoned}`)
  return { checked: rows.length, requeued, failed, abandoned }
}
