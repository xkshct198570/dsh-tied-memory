/**
 * U1 `/stats.health.integrity`：重复 active / 过期未归档 / 高置信 mutex / 待审 paraphrase。
 *
 * 口径：本机全局；dup 排除规则镜像；mutex 只数 conf ≥ edges.minConf（默认 0.6）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LocalBackend } from '../../src/core/backend.js'

function fresh(t) {
  const dir = mkdtempSync(join(tmpdir(), 'whale-integrity-'))
  const backend = new LocalBackend({ dataDir: dir, useWorker: false, log: () => {} })
  t.after(() => { backend.dispose(); rmSync(dir, { recursive: true, force: true }) })
  return backend
}

function node(db, { id, hash = id, status = 'active', origin = '', expiredAt = null }) {
  const ts = Date.now() / 1000
  db.prepare(`INSERT INTO nodes (id,text,text_hash,text_bigrams,status,origin,expired_at,user_id,role_id,workspace,created_at,updated_at)
    VALUES (?,?,?,'',?,?,?,'u1','','',?,?)`).run(id, `文本-${id}`, hash, status, origin, expiredAt, ts, ts)
}

test('stats.health.integrity：四项与库内真实数据一致', async (t) => {
  const backend = fresh(t)
  backend.withDb((db) => {
    // 重复 active：先拆唯一索引（模拟旧脏库/索引失效），再插两行同 hash。
    db.exec('DROP INDEX IF EXISTS idx_nodes_active_hash')
    node(db, { id: 'dup-a', hash: 'h-dup' })
    node(db, { id: 'dup-b', hash: 'h-dup' })
    // 规则镜像同文不算用户事实重复。
    node(db, { id: 'rule-a', hash: 'h-rule', origin: 'rule:mirror' })
    node(db, { id: 'rule-b', hash: 'h-rule', origin: 'rule:mirror' })
    // 过期未归档。
    node(db, { id: 'expired', hash: 'h-exp', expiredAt: Date.now() / 1000 - 10 })
    // 一条有效节点做边端点。
    node(db, { id: 'cur', hash: 'h-cur' })
    const insEdge = db.prepare(`INSERT INTO edges (from_id,to_id,etype,source,conf,weight,created_at)
      VALUES (?,?,?,?,?,?,?)`)
    insEdge.run('cur', 'expired', 'mutex', 'decision', 0.9, 0.9, 1)
    insEdge.run('cur', 'dup-a', 'mutex', 'decision', 0.2, 0.2, 1)
    const insWrite = db.prepare(`INSERT INTO writes (ts,trace_id,action,node_id,reason,mode,user_id,role_id,workspace)
      VALUES (?,?,'CANDIDATE',?,?, 'shadow','u1','','')`)
    insWrite.run(1, '', null, 'paraphrase_suspect:semantic')
    insWrite.run(2, '', null, 'paraphrase_suspect')
    insWrite.run(3, '', null, 'value_gate')
    insWrite.run(4, '', null, 'paraphrase_suspect:semantic')
    db.prepare("UPDATE writes SET action='REJECT' WHERE ts=4").run()
  })
  const stats = await backend.stats()
  assert.deepEqual(stats.health.integrity, {
    duplicate_active: 1,
    expired_active: 1,
    mutex_edges: 1,
    paraphrase_suspect_pending: 2,
  })
})

test('stats.health.integrity：空库全 0（不是 null/undefined）', async (t) => {
  const backend = fresh(t)
  const stats = await backend.stats()
  assert.deepEqual(stats.health.integrity, {
    duplicate_active: 0, expired_active: 0, mutex_edges: 0, paraphrase_suspect_pending: 0,
  })
})
