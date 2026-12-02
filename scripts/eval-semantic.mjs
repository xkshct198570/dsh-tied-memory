#!/usr/bin/env node
/**
 * 语义召回决策评测：query → 应召回的 node id，按 kind（literal/paraphrase/empty）分组。
 *
 * 为什么独立于 scripts/eval.mjs：那份是「关键词子串出现在 topN 文本里」的门禁口径，
 * 测不了「字面不同但意思相同」的查询——本脚本用 id 精确判定，专门量语义漏召面，
 * 用来决定 embed 值不值得做，以及 embed 落地后同一套用例能否红绿。
 *
 * 只读：openDb(readOnly) + search()，不写库、不写 recall/writes、不碰生产进程。
 *
 * 判定：
 * - literal / paraphrase：targets 中任一出现在 topN 命中 id 里 = pass；recall@k、MRR 分组统计。
 * - empty：topN 必须 0 命中，否则记误召回（不进 recall 分母）。
 * - 退出码：默认 0（决策工具）；传 --gate 时按 --min-literal/--min-paraphrase 卡红绿。
 *
 * 用法：
 *   node scripts/eval-semantic.mjs [--db <数据目录>] [--topn 5] [--json] [--gate]
 */
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

import { openDb, closeDb } from '../src/core/db.js'
import { search } from '../src/core/search.js'
import { embedConfig, embedTexts } from '../src/core/embed/provider.js'
import { identityFilter } from '../src/shared/identity-filter.js'

const FIXTURE_URL = new URL('../test/fixtures/eval-semantic.json', import.meta.url)
const DEFAULTS = Object.freeze({ topN: 5, minLiteral: 0.9, minParaphrase: 0.6, minCos: 0.55 })
// 空集用生产默认阈值判「防幻觉」：minRel=0 时任何 bigram 命中都会进 topN，空集永远红，
// 不能代表生产里「不硬凑不相关记忆」的实际口径。
const EMPTY_MIN_REL = 0.34

/** CLI 身份参数 → Identity 对象（空则 null=全见，基线口径）。 */
function identityOf(opts) {
  if (!opts.user && !opts.role && !opts.workspace) return null
  return { userId: String(opts.user || ''), roleId: String(opts.role || ''), workspace: String(opts.workspace || '') }
}

/** @param {string[]} argv @returns {{db:string,topN:number,json:boolean,gate:boolean,minLiteral:number,minParaphrase:number,embed:string,model:string,minCos:number}} */
export function parseArgs(argv = []) {
  const opts = { db: '', topN: DEFAULTS.topN, json: false, gate: false, minLiteral: DEFAULTS.minLiteral, minParaphrase: DEFAULTS.minParaphrase, embed: '', model: '', minCos: DEFAULTS.minCos, user: '', role: '', workspace: '' }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = String(argv[i] ?? '')
    if (arg === '--json') { opts.json = true; continue }
    if (arg === '--gate') { opts.gate = true; continue }
    if (!arg.startsWith('--')) throw new Error(`未知参数：${arg}`)
    const eq = arg.indexOf('=')
    const key = eq === -1 ? arg.slice(2) : arg.slice(2, eq)
    const value = eq === -1 ? String(argv[++i] ?? '') : arg.slice(eq + 1)
    if (key === 'db') opts.db = value.trim()
    else if (key === 'topn') opts.topN = Number(value)
    else if (key === 'min-literal') opts.minLiteral = Number(value)
    else if (key === 'min-paraphrase') opts.minParaphrase = Number(value)
    else if (key === 'embed') opts.embed = value.trim()
    else if (key === 'model') opts.model = value.trim()
    else if (key === 'min-cos') opts.minCos = Number(value)
    else if (key === 'user') opts.user = value
    else if (key === 'role') opts.role = value
    else if (key === 'workspace') opts.workspace = value
    else throw new Error(`未知参数：--${key}`)
  }
  if (!Number.isInteger(opts.topN) || opts.topN < 1 || opts.topN > 50) throw new Error(`--topn 必须是 1..50，收到 ${opts.topN}`)
  return opts
}

/** @param {string} path @returns {{cases:Array<{id:string,kind:string,query:string,targets:string[],note?:string}>}} */
export function loadFixture(path = FIXTURE_URL) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

/**
 * 跑一条用例：返回命中 id 列表（已按分数排序）。
 * @param {object} db
 * @param {{query:string,topN:number}} c
 * @returns {string[]}
 */
export function hitsFor(db, { query, topN, minRel = 0, queryVector, identity }) {
  const res = search(db, { query, limit: topN, minRel, queryVector, identity, embedMinCos: queryVector ? 0 : undefined })
  return (res?.hits ?? []).map((h) => String(h.id))
}

/**
 * @param {{cases:Array}} fixture
 * @param {object} db
 * @param {{topN:number}} opts
 * @returns {{rows:object[],byKind:object,totals:object}}
 */
export async function evaluate(fixture, db, opts) {
  const rows = []
  const embedCfg = opts.embed
    ? { embed: { enabled: true, endpoint: opts.embed, model: opts.model, batch: 8, timeoutMs: 15000, queryTimeoutMs: 3000, minCos: opts.minCos } }
    : null
  const idFilter = identityOf(opts) ? identityFilter(identityOf(opts)) : null
  for (const c of fixture.cases) {
    // 目标不在当前身份可见分区 → 该用例不适用于此身份，记 skipped（不进分母），不判成召回失败。
    if (idFilter && c.targets.length) {
      const visible = c.targets.some((id) => {
        const row = db.prepare(`SELECT 1 FROM nodes WHERE id=? AND ${idFilter.sql || '1=1'}`).get(id, ...idFilter.params)
        return Boolean(row)
      })
      if (!visible) {
        rows.push({ id: c.id, kind: c.kind, query: c.query, note: (c.note ?? '') + ' · skipped:target_invisible',
          pass: true, skipped: true, rank: 0, hit: false, falseRecalls: 0, top: [] })
        continue
      }
    }
    let queryVector
    if (embedCfg && c.kind !== 'empty') {
      try {
        const { vectors } = await embedTexts(embedCfg, [c.query], { timeoutMs: 15000 })
        queryVector = vectors[0]
      } catch (err) {
        console.error(`[eval-semantic] embed fail-open ${c.id}: ${err?.code || err?.message || err}`)
      }
    }
    const ids = hitsFor(db, {
      query: c.query, topN: opts.topN, minRel: c.kind === 'empty' ? EMPTY_MIN_REL : 0, queryVector,
      identity: identityOf(opts),
    })
    const hitRank = c.targets.length ? ids.findIndex((id) => c.targets.includes(id)) : -1
    const pass = c.kind === 'empty' ? ids.length === 0 : hitRank >= 0
    rows.push({
      id: c.id, kind: c.kind, query: c.query, note: c.note ?? '',
      pass, rank: hitRank + 1, hit: hitRank >= 0,
      falseRecalls: c.kind === 'empty' ? ids.length : 0,
      top: ids.slice(0, 5),
    })
  }
  const byKind = {}
  for (const r of rows) {
    const k = (byKind[r.kind] ??= { total: 0, pass: 0, rr: 0, skipped: 0 })
    if (r.skipped) { k.skipped += 1; continue }
    k.total += 1
    if (r.pass) k.pass += 1
    if (r.kind !== 'empty' && r.hit) k.rr += 1 / r.rank
  }
  for (const [k, v] of Object.entries(byKind)) {
    v.recall = v.total ? v.pass / v.total : 0
    v.mrr = v.total ? v.rr / v.total : 0
  }
  const p = rows.filter((r) => r.kind !== 'empty' && !r.skipped)
  const totals = { total: rows.length, pass: rows.filter((r) => r.pass).length, recall: p.length ? p.filter((r) => r.pass).length / p.length : 0 }
  return { rows, byKind, totals }
}

function fmtPct(n) { return `${(n * 100).toFixed(1)}%` }

async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv)
  const fixture = loadFixture()
  const db = openDb(opts.db || undefined, { readOnly: true })
  try {
    const { rows, byKind, totals } = await evaluate(fixture, db, opts)
    if (opts.json) {
      process.stdout.write(`${JSON.stringify({ opts, byKind, totals, rows }, null, 2)}\n`)
    } else {
      for (const [kind, v] of Object.entries(byKind)) {
        console.log(`${kind.padEnd(11)} ${String(v.pass).padStart(2)}/${String(v.total).padEnd(2)}  recall=${fmtPct(v.recall)}  mrr=${v.mrr.toFixed(3)}${v.skipped ? `  (skipped ${v.skipped})` : ''}`)
      }
      console.log(`total       ${totals.pass}/${totals.total}  recall=${fmtPct(totals.recall)}`)
      const misses = rows.filter((r) => !r.pass)
      if (misses.length) {
        console.log('\n未通过：')
        for (const r of misses) console.log(`  ${r.kind.padEnd(10)} ${r.query}  →  ${r.kind === 'empty' ? `误召回 ${r.falseRecalls} 条` : '目标未进 top' + opts.topN}`)
      }
    }
    if (opts.gate) {
      const lit = byKind.literal?.recall ?? 0
      const par = byKind.paraphrase?.recall ?? 0
      const ok = lit >= opts.minLiteral && par >= opts.minParaphrase && (byKind.empty?.pass === byKind.empty?.total)
      return ok ? 0 : 1
    }
    return 0
  } finally {
    closeDb(db)
  }
}

const isMain = import.meta.url === pathToFileURL(process.argv[1] || '').href
if (isMain) main().then((code) => process.exit(code))
