/**
 * 职责：正文改写必须让旧向量失效（B4）——面板改正文与影子候选 MERGE 两条路径，
 * 且不再按 embed 开关跳过（开关关时置 none，开启时置 pending）。
 * 依赖：真实临时库 + LocalBackend（不连模型、不读 live 库）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LocalBackend } from '../../src/core/backend/local-db.js'
import { acceptCandidate } from '../../src/core/writer/review.js'
import { ensureVectorMeta } from '../../src/core/embed/store.js'

const IDENT = { userId: 'u1', roleId: '', workspace: 'w1' }

function backendOf(t, embedEnabled) {
  const dir = mkdtempSync(join(tmpdir(), 'whale-inval-'))
  const backend = new LocalBackend({
    dataDir: dir, useWorker: false,
    config: () => ({ write: { enabled: true, reviewMode: 'auto' }, embed: { enabled: embedEnabled } }),
  })
  t.after(() => { backend.dispose(); rmSync(dir, { recursive: true, force: true }) })
  return backend
}

/** 把节点伪装成已回填：ready + 向量 BLOB + meta。 */
function markReady(backend, id) {
  backend.withDb((db) => {
    ensureVectorMeta(db)
    db.prepare("UPDATE nodes SET vector_state='ready', embedding=? WHERE id=?").run(Buffer.from(new Float32Array([1, 0]).buffer), id)
    db.prepare(`INSERT INTO vector_meta (node_id,model,dim,attempts,updated_at,next_at)
      VALUES (?,?,?,0,?,0) ON CONFLICT(node_id) DO UPDATE SET model=excluded.model`).run(id, 'bge-m3', 2, 1)
  })
}

test('B4 面板改正文：embed 开 → pending + 清向量/meta', async (t) => {
  const backend = backendOf(t, true)
  const w = await backend.write({ text: '网关端口是 3982，回调地址在本机', identity: IDENT, source: 'panel' })
  assert.equal(w.ok, true)
  markReady(backend, w.id)
  const up = await backend.updateNode(w.id, { text: '网关端口改为 4000，回调地址换到内网' }, { identity: IDENT })
  assert.equal(up.ok, true)
  const row = backend.withDb((db) => db.prepare('SELECT vector_state, embedding FROM nodes WHERE id=?').get(w.id))
  assert.equal(row.vector_state, 'pending')
  assert.equal(row.embedding, null)
  const meta = backend.withDb((db) => Number(db.prepare('SELECT count(*) AS n FROM vector_meta WHERE node_id=?').get(w.id).n))
  assert.equal(meta, 0, '旧 attempts/meta 必须清掉，否则失败过的节点永不重算')
})

test('B4 面板改正文：embed 关也必须清旧向量（置 none，下次开启不吃旧向量）', async (t) => {
  const backend = backendOf(t, false)
  const w = await backend.write({ text: '旧约定：端口 3982，脚本 start-gateway', identity: IDENT, source: 'panel' })
  markReady(backend, w.id)
  await backend.updateNode(w.id, { text: '新约定：端口 4000，脚本 start-router' }, { identity: IDENT })
  const row = backend.withDb((db) => db.prepare('SELECT vector_state, embedding FROM nodes WHERE id=?').get(w.id))
  assert.equal(row.vector_state, 'none')
  assert.equal(row.embedding, null, '开关关闭时不清会让下次开启拿旧文本向量')
})

test('B4 影子候选 MERGE accept：目标正文变化后同样失效向量', (t) => {
  const backend = backendOf(t, true)
  const db = backend.withDb((b) => b)
  // 目标节点（已有旧向量）。
  const target = backend.withDb((b) => {
    const info = b.prepare(`INSERT INTO nodes (id,text,text_hash,text_bigrams,level,memory_type,source,status,
      role_id,user_id,workspace,tags,context_note,weight,hits,vector_state,origin,trace_id,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      'n-merge', '合并前正文：端口 3982 回调', 'h-merge', '', 'normal', 'semantic', 'self', 'active',
      '', 'u1', 'w1', '[]', '', 1, 0, 'ready', 'test', '', 1, 1,
    )
    return String(info.lastInsertRowid || 'n-merge')
  })
  const id = backend.withDb((b) => b.prepare('SELECT id FROM nodes WHERE text_hash=?').get('h-merge')?.id)
  markReady(backend, id)
  // 一条 CANDIDATE 审计行（MERGE 到目标）。
  const writeId = backend.withDb((b) => {
    b.prepare(`INSERT INTO writes (ts,trace_id,action,node_id,reason,before_text,after_text,mode,payload,user_id,role_id,workspace)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      2, 't', 'CANDIDATE', id, 'merge', '旧', '合并后正文：端口 4000 新回调', 'auto',
      JSON.stringify({ shadowOf: 'MERGE', targetId: id, source: 'self' }), 'u1', '', 'w1',
    )
    return Number(b.prepare('SELECT id FROM writes ORDER BY id DESC LIMIT 1').get().id)
  })
  const row = backend.withDb((b) => b.prepare('SELECT * FROM writes WHERE id=?').get(writeId))
  const out = backend.withDb((b) => acceptCandidate(b, row, '合并后正文：端口 4000 新回调',
    JSON.parse(row.payload), 'MERGE', writeId, { embedEnabled: true }))
  assert.equal(out.ok, true)
  const node = backend.withDb((b) => b.prepare('SELECT vector_state, embedding FROM nodes WHERE id=?').get(id))
  assert.equal(node.vector_state, 'pending')
  assert.equal(node.embedding, null)
})
