/**
 * U2 `/conflicts` 数据面：三类真实数据 + 身份分区 + limit 截断。
 *
 * 判据：mutex 只数 conf ≥ edges.minConf；paraphrase 只数 CANDIDATE 且 reason 含标记；
 * supersede 从旧到新；跨分区边/候选不可见。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LocalBackend } from '../../src/core/backend.js'

const U1 = { userId: 'u1', roleId: '', workspace: 'ws' }

function fresh(t) {
  const dir = mkdtempSync(join(tmpdir(), 'whale-conflicts-'))
  const backend = new LocalBackend({ dataDir: dir, useWorker: false, log: () => {} })
  t.after(() => { backend.dispose(); rmSync(dir, { recursive: true, force: true }) })
  return backend
}

function node(db, id, identity, { status = 'active', text = id } = {}) {
  const ts = Date.now() / 1000
  db.prepare(`INSERT INTO nodes (id,text,text_hash,text_bigrams,status,user_id,role_id,workspace,created_at,updated_at)
    VALUES (?,?,?,'',?,?,?,?,?,?)`).run(
    id, text, `h-${id}`, status, identity.userId, identity.roleId, identity.workspace, ts, ts,
  )
}

function edge(db, from, to, etype, conf = 0.9) {
  db.prepare(`INSERT INTO edges (from_id,to_id,etype,source,conf,weight,created_at)
    VALUES (?,?,?,'decision',?,?,?)`).run(from, to, etype, conf, conf, Date.now() / 1000)
}

function candidate(db, identity, reason, text) {
  db.prepare(`INSERT INTO writes (ts,trace_id,action,node_id,reason,after_text,mode,user_id,role_id,workspace)
    VALUES (?,?,'CANDIDATE',NULL,?,?,'shadow',?,?,?)`).run(
    Date.now() / 1000, '', reason, text, identity.userId, identity.roleId, identity.workspace,
  )
}

test('conflicts：三类数据与 counts/limits；跨分区不可见', async (t) => {
  const backend = fresh(t)
  backend.withDb((db) => {
    const other = { userId: 'u2', roleId: '', workspace: 'ws' }
    node(db, 'a', U1, { text: 'A 事实' })
    node(db, 'b', U1, { text: 'B 相反' })
    node(db, 'c', U1, { text: 'C' })
    node(db, 'd', U1, { text: 'D' })
    node(db, 'old', U1, { status: 'superseded', text: '旧事实' })
    node(db, 'new', U1, { text: '新事实' })
    node(db, 'x1', other, { text: '他区 1' })
    node(db, 'x2', other, { text: '他区 2' })
    edge(db, 'a', 'b', 'mutex', 0.9)
    edge(db, 'c', 'd', 'mutex', 0.2) // 低于默认 minConf 0.6
    edge(db, 'old', 'new', 'supersede', 1)
    edge(db, 'x1', 'x2', 'mutex', 0.95) // 跨分区边：u1 视角不可见
    candidate(db, U1, 'paraphrase_suspect:semantic', '同义改写 A')
    candidate(db, U1, 'value_gate', '无关候选')
    candidate(db, other, 'paraphrase_suspect', '他区候选')
  })

  const got = await backend.conflicts(50, { identity: U1 })
  assert.equal(got.ok, true)
  assert.deepEqual(got.counts, { mutex: 1, paraphrase: 1, supersede: 1 })
  assert.equal(typeof got.items.mutex[0].id, 'number')
  assert.equal(got.items.mutex[0].from.text, 'A 事实')
  assert.equal(got.items.mutex[0].to.text, 'B 相反')
  assert.equal(got.items.paraphrase[0].reason, 'paraphrase_suspect:semantic')
  assert.equal(got.items.supersede[0].from.id, 'old')
  assert.equal(got.items.supersede[0].from.status, 'superseded')
  assert.equal(got.items.supersede[0].to.id, 'new')
  assert.deepEqual(got.truncated, { mutex: false, paraphrase: false, supersede: false })
})

test('conflicts：limit 截断可见（counts 是全量，items 是页）', async (t) => {
  const backend = fresh(t)
  backend.withDb((db) => {
    for (let i = 0; i < 5; i += 1) node(db, `n${i}`, U1)
    for (let i = 0; i < 4; i += 1) edge(db, `n${i}`, `n${i + 1}`, 'mutex', 0.9)
  })
  const got = await backend.conflicts(2, { identity: U1 })
  assert.equal(got.counts.mutex, 4)
  assert.equal(got.items.mutex.length, 2)
  assert.equal(got.truncated.mutex, true)
})

test('conflicts：空库返回三类空结构与全 0（面板空态可判）', async (t) => {
  const backend = fresh(t)
  const got = await backend.conflicts(50, { identity: U1 })
  assert.deepEqual(got.counts, { mutex: 0, paraphrase: 0, supersede: 0 })
  assert.deepEqual(got.items, { mutex: [], paraphrase: [], supersede: [] })
  assert.deepEqual(got.truncated, { mutex: false, paraphrase: false, supersede: false })
})
