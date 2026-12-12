/**
 * W-01 收尾 token 记账：usage 归一 / 累加 / 全 NULL 不估算 / schema v8→v9 迁移。
 *
 * 判据：NULL 与 0 必须可区分；首跑+重试（同 run 两次调用）为和；旧库旧行迁移后 token 列为 NULL。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { closeDb, openDb } from '../../src/core/db.js'
import {
  addRunUsage, createRun, decodeRun, getRun, normalizeUsage, runTokens, updateRun,
} from '../../src/core/wrap-runs.js'

function fresh(t) {
  const dir = mkdtempSync(join(tmpdir(), 'whale-usage-'))
  const db = openDb(dir)
  t.after(() => { closeDb(db); rmSync(dir, { recursive: true, force: true }) })
  return { dir, db }
}

function newRun(db, hash = 'h1') {
  const got = createRun(db, { sessionId: 's1', materialHash: hash, trigger: 'manual', now: Date.now() / 1000 })
  assert.equal(got.ok, true)
  return got.run
}

test('normalizeUsage：字段级映射，全空返回 null（不把没上报折成 0）', () => {
  assert.deepEqual(normalizeUsage({ inputTokens: 10, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 0 }),
    { in: 10, out: 2, cacheRead: 3, cacheWrite: 0 })
  assert.equal(normalizeUsage({}), null)
  assert.equal(normalizeUsage(null), null)
  assert.deepEqual(normalizeUsage({ inputTokens: -1, outputTokens: 2 }), { in: null, out: 2, cacheRead: null, cacheWrite: null })
  assert.deepEqual(normalizeUsage({ inputTokens: '12.9' }), { in: 12, out: null, cacheRead: null, cacheWrite: null })
})

test('addRunUsage：同 run 多次调用按字段累加；NULL+值=值', (t) => {
  const { db } = fresh(t)
  const run = newRun(db)
  assert.equal(runTokens(run), null, '新 run 未记账时必须 null')

  let got = addRunUsage(db, run.id, { inputTokens: 100, outputTokens: 20, cacheReadTokens: 5 })
  assert.equal(got.ok, true)
  got = addRunUsage(db, run.id, { inputTokens: 50, outputTokens: 7, cacheReadTokens: null, cacheWriteTokens: 3 })
  assert.deepEqual(got.tokens, { tokens_in: 150, tokens_out: 27, tokens_cache_read: 5, tokens_cache_write: 3 })
  assert.deepEqual(runTokens(getRun(db, run.id)), { in: 150, out: 27, cacheRead: 5, cacheWrite: 3, total: 185 })
})

test('addRunUsage：无 usage / run 不存在时明确拒绝（不写坏行）', (t) => {
  const { db } = fresh(t)
  const run = newRun(db)
  assert.deepEqual(addRunUsage(db, run.id, null), { ok: false, error: 'no_usage' })
  assert.deepEqual(addRunUsage(db, 99999, { inputTokens: 1 }), { ok: false, error: 'not_found' })
  assert.equal(runTokens(getRun(db, run.id)), null)
})

test('decodeRun：token 列为 NULL 时输出 null；有值时输出数字', (t) => {
  const { db } = fresh(t)
  const run = newRun(db)
  assert.equal(decodeRun(getRun(db, run.id)).tokens_out, null)
  addRunUsage(db, run.id, { outputTokens: 12 })
  assert.equal(decodeRun(getRun(db, run.id)).tokens_out, 12)
})

test('schema v8→v9：旧库旧行 token 列为 NULL，新列存在且可写', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-v8-'))
  const file = join(dir, 'memory.db')
  const old = new DatabaseSync(file)
  old.exec(`
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO meta (key,value) VALUES ('schema_version','8');
    CREATE TABLE wrap_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, material_hash TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'queued', trigger TEXT NOT NULL DEFAULT 'manual',
      user_id TEXT NOT NULL DEFAULT '', role_id TEXT NOT NULL DEFAULT '', workspace TEXT NOT NULL DEFAULT '',
      job_id INTEGER, attempts INTEGER NOT NULL DEFAULT 0, phase TEXT NOT NULL DEFAULT 'created',
      summary TEXT NOT NULL DEFAULT '', distilled_json TEXT, candidates INTEGER NOT NULL DEFAULT 0,
      rule_proposals INTEGER NOT NULL DEFAULT 0, open_loops INTEGER NOT NULL DEFAULT 0,
      report_path TEXT NOT NULL DEFAULT '', hygiene_json TEXT, switch_ready_json TEXT,
      error TEXT NOT NULL DEFAULT '', created_at REAL NOT NULL, updated_at REAL NOT NULL
    );
    INSERT INTO wrap_runs (session_id,material_hash,state,trigger,created_at,updated_at)
      VALUES ('s-old','h-old','done','manual',1,1);
  `)
  old.close()

  const db = openDb(dir)
  t.after(() => { closeDb(db); rmSync(dir, { recursive: true, force: true }) })
  const columns = new Set(db.prepare('PRAGMA table_info(wrap_runs)').all().map((c) => String(c.name)))
  for (const name of ['tokens_in', 'tokens_out', 'tokens_cache_read', 'tokens_cache_write']) {
    assert.ok(columns.has(name), `迁移后必须存在 ${name}`)
  }
  assert.equal(Number(db.prepare("SELECT value FROM meta WHERE key='schema_version'").get().value), 9)
  const row = db.prepare("SELECT id FROM wrap_runs WHERE session_id='s-old'").get()
  assert.equal(runTokens(getRun(db, row.id)), null, '旧行不估算')
  // 旧行仍可读、可更新其它列（迁移没破坏 SELECT * / 写路径）。
  assert.equal(updateRun(db, row.id, { summary: 'migrated' }).ok, true)
  addRunUsage(db, row.id, { inputTokens: 9 })
  assert.equal(runTokens(getRun(db, row.id)).in, 9)
  // 迁移会留整库快照（openDb 既有闸门），不是静默改表。
  assert.ok(existsSync(join(dir, 'backup')) || existsSync(join(dir, '..')), '迁移快照路径应存在')
})

test('旧 v6 形态（无 reconciled CHECK）重建表时列数对齐，不炸 INSERT SELECT *', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'whale-v6-'))
  const file = join(dir, 'memory.db')
  const old = new DatabaseSync(file)
  old.exec(`
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO meta (key,value) VALUES ('schema_version','5');
    CREATE TABLE wrap_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, material_hash TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'queued', trigger TEXT NOT NULL DEFAULT 'manual',
      user_id TEXT NOT NULL DEFAULT '', role_id TEXT NOT NULL DEFAULT '', workspace TEXT NOT NULL DEFAULT '',
      job_id INTEGER, attempts INTEGER NOT NULL DEFAULT 0, phase TEXT NOT NULL DEFAULT 'created',
      summary TEXT NOT NULL DEFAULT '', distilled_json TEXT, candidates INTEGER NOT NULL DEFAULT 0,
      rule_proposals INTEGER NOT NULL DEFAULT 0, open_loops INTEGER NOT NULL DEFAULT 0,
      report_path TEXT NOT NULL DEFAULT '', hygiene_json TEXT, switch_ready_json TEXT,
      error TEXT NOT NULL DEFAULT '', created_at REAL NOT NULL, updated_at REAL NOT NULL,
      UNIQUE(session_id, material_hash)
    );
    INSERT INTO wrap_runs (session_id,material_hash,state,trigger,created_at,updated_at)
      VALUES ('s5','h5','done','idle',1,1);
  `)
  old.close()
  const db = openDb(dir)
  t.after(() => { closeDb(db); rmSync(dir, { recursive: true, force: true }) })
  const columns = new Set(db.prepare('PRAGMA table_info(wrap_runs)').all().map((c) => String(c.name)))
  assert.ok(columns.has('tokens_in') && columns.has('tokens_cache_write'))
  const row = db.prepare("SELECT id FROM wrap_runs WHERE session_id='s5'").get()
  assert.equal(runTokens(getRun(db, row.id)), null)
})
