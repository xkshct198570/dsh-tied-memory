/**
 * U4 evolution 按节点过滤：详情只看该节点的变化；身份可见性不变。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LocalBackend } from '../../src/core/backend.js'

const U1 = { userId: 'u1', roleId: '', workspace: 'ws' }

function fresh(t) {
  const dir = mkdtempSync(join(tmpdir(), 'whale-evo-'))
  const backend = new LocalBackend({ dataDir: dir, useWorker: false, log: () => {} })
  t.after(() => { backend.dispose(); rmSync(dir, { recursive: true, force: true }) })
  return backend
}

function node(db, id, identity) {
  const ts = Date.now() / 1000
  db.prepare(`INSERT INTO nodes (id,text,text_hash,text_bigrams,status,user_id,role_id,workspace,created_at,updated_at)
    VALUES (?,?,?,'','active',?,?,?,?,?)`).run(id, id, `h-${id}`, identity.userId, identity.roleId, identity.workspace, ts, ts)
}

function evo(db, from, to, field, oldValue, newValue) {
  db.prepare(`INSERT INTO evolution (ts,from_id,to_id,field,old_value,new_value,trace_id) VALUES (?,?,?,?,?,?,'')`)
    .run(Date.now() / 1000, from, to, field, oldValue, newValue)
}

test('evolution(nodeId)：只取该节点被改或改别人的留痕', async (t) => {
  const backend = fresh(t)
  backend.withDb((db) => {
    node(db, 'a', U1)
    node(db, 'b', U1)
    node(db, 'x', { userId: 'u2', roleId: '', workspace: 'ws' })
    evo(db, 'a', 'b', 'text', '旧', '新')
    evo(db, 'b', 'a', 'level', 'normal', 'core')
    evo(db, 'a', 'x', 'status', 'active', 'archived') // 跨分区：u1 不应看见
    evo(db, 'b', 'b', 'tags', '[]', '["x"]')
  })
  const got = await backend.evolution(20, { identity: U1, nodeId: 'a' })
  const fields = got.items.map((item) => item.field).sort()
  assert.deepEqual(fields, ['level', 'text'], `只应包含 a 相关且本身份可见的边：${JSON.stringify(fields)}`)
  assert.ok(got.items.every((item) => item.from_id === 'a' || item.to_id === 'a'))
})

test('evolution(nodeId)：无匹配返回空数组，不返回全局留痕', async (t) => {
  const backend = fresh(t)
  backend.withDb((db) => {
    node(db, 'a', U1)
    node(db, 'b', U1)
    evo(db, 'a', 'b', 'text', '旧', '新')
  })
  const got = await backend.evolution(20, { identity: U1, nodeId: 'missing' })
  assert.deepEqual(got.items, [])
})
