/**
 * U3 后端 Markdown 导出：只导本身份 active 节点；数量/身份/顺序与库一致。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LocalBackend } from '../../src/core/backend.js'

const U1 = { userId: 'u1', roleId: '', workspace: 'ws1' }

function fresh(t) {
  const dir = mkdtempSync(join(tmpdir(), 'whale-md-'))
  const backend = new LocalBackend({ dataDir: dir, useWorker: false, log: () => {} })
  t.after(() => { backend.dispose(); rmSync(dir, { recursive: true, force: true }) })
  return backend
}

function node(db, id, identity, { text = id, level = 'normal', type = 'semantic', status = 'active', tags = '[]', source = 'self' } = {}) {
  const ts = Date.now() / 1000
  db.prepare(`INSERT INTO nodes (id,text,text_hash,text_bigrams,level,memory_type,source,status,tags,user_id,role_id,workspace,created_at,updated_at)
    VALUES (?,?,?,'',?,?,?,?,?,?,?,?,?,?)`).run(
    id, text, `h-${id}`, level, type, source, status, tags, identity.userId, identity.roleId, identity.workspace, ts, ts,
  )
}

test('exportMarkdown：只导本身份 active；头部身份/数量正确；顺序 core 先', async (t) => {
  const backend = fresh(t)
  backend.withDb((db) => {
    node(db, 'a', U1, { text: '普通事实', level: 'normal', tags: '["x"]' })
    node(db, 'b', U1, { text: '核心事实', level: 'core', source: 'owner' })
    node(db, 'c', U1, { text: '已归档', status: 'archived' })
    node(db, 'd', { userId: 'u2', roleId: '', workspace: 'ws1' }, { text: '他区事实' })
  })
  const got = await backend.exportMarkdown({ identity: U1 })
  assert.equal(got.exported, 2)
  assert.equal(got.total, 2)
  assert.equal(got.truncated, false)
  assert.equal(got.max, 5000)
  assert.match(got.markdown, /workspace=ws1 · userId=u1 · roleId=（共享）/)
  assert.ok(got.markdown.indexOf('核心事实') < got.markdown.indexOf('普通事实'), 'core 必须先于 normal')
  assert.ok(got.markdown.includes('标签: x'))
  assert.ok(!got.markdown.includes('已归档'), 'archived 不导出')
  assert.ok(!got.markdown.includes('他区事实'), '他区不导出')
})

test('exportMarkdown：无数据时仍返回可读空态与真实 0 计数', async (t) => {
  const backend = fresh(t)
  const got = await backend.exportMarkdown({ identity: U1 })
  assert.equal(got.exported, 0)
  assert.equal(got.total, 0)
  assert.match(got.markdown, /（没有可导出的 active 节点）/)
})
