/**
 * 反思出口同文去重（真库）：既有 active 记忆 / 待审候选（writes.CANDIDATE）/ 同批重复
 * 都必须在落库前被 skip；别的身份分区不得误判为重复。
 *
 * 为什么必须真库：判据读的是 nodes.text_hash + writes.after_text 两张表；只用 mock 断言
 * "调过 existingTextFlags" 会漏掉 SQL 过滤/身份 WHERE 回归（铁律 4）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createBackend } from '../../src/core/backend.js'
import { runReflect } from '../../src/core/reflect.js'
import { contentHash } from '../../src/core/tokenize.js'

const identity = { userId: 'u1', roleId: '', workspace: '/work/ws' }
const config = {
  write: { enabled: true, reviewMode: 'auto' },
  wrap: { ingest: { mode: 'auto', minConfidence: 0.55, dropTaskInstructions: true } },
  reflect: { maxItems: 8 },
}

function makeBackend(t) {
  const home = mkdtempSync(join(tmpdir(), 'whale-reflect-dedupe-'))
  const backend = createBackend({ mode: 'local' }, { dataDir: home, useWorker: false, config, log: () => {} })
  t.after(() => { backend.dispose(); rmSync(home, { recursive: true, force: true }) })
  return backend
}

/** 反思需要至少一条 active episodic（素材闸在 runReflect 之前就要求素材）。 */
async function seedEpisode(backend) {
  const got = await backend.write({ text: '昨天处理过一次同文去重回归', memory_type: 'episodic', identity })
  assert.equal(got.ok, true)
}

/** 一条最小可用 llm 流（只吐一个 JSON 数组）。 */
function llmOf(items) {
  return { async *stream() { yield { type: 'text-delta', text: JSON.stringify(items) } } }
}

test('既有 active 记忆同文：反思不写第二条，duplicate 计数与日志可见', async (t) => {
  const backend = makeBackend(t)
  await seedEpisode(backend)
  const seeded = await backend.write({ text: '门禁失败不得发布，基线只在全绿后刷新', memory_type: 'procedural', identity })
  assert.equal(seeded.ok, true)
  const logs = []
  const r = await runReflect({
    backend, llm: llmOf([{ text: '门禁失败不得发布，基线只在全绿后刷新', type: 'procedural' }]),
    selection: { provider: 'p', model: 'm' }, config, identity, log: (line) => logs.push(line),
  })
  assert.equal(r.ok, true)
  assert.equal(r.added, 0)
  assert.equal(r.duplicate, 1)
  assert.ok(logs.some((line) => /reflect duplicate_existing n=1/.test(line)))
  const rows = backend.withDb((db) => db.prepare("SELECT count(*) AS n FROM nodes WHERE origin='reflect'").get())
  assert.equal(Number(rows.n), 0, '同文不得以另一 origin 再落一条')
})

test('待审候选同文（writes.CANDIDATE）：落库前就跳过，候选不再堆积', async (t) => {
  const backend = makeBackend(t)
  await seedEpisode(backend)
  const text = '候选层同文必须去重，不让待审队列长重复'
  const ts = Date.now() / 1000
  backend.withDb((db) => db.prepare(`INSERT INTO writes
    (ts,action,after_text,mode,user_id,role_id,workspace) VALUES (?,?,?,?,?,?,?)`)
    .run(ts, 'CANDIDATE', text, 'shadow', identity.userId, identity.roleId, identity.workspace))
  const logs = []
  const r = await runReflect({
    backend, llm: llmOf([{ text, type: 'semantic' }]),
    selection: { provider: 'p', model: 'm' }, config, identity, log: (line) => logs.push(line),
  })
  assert.equal(r.ok, true)
  assert.equal(r.added, 0)
  assert.equal(r.duplicate, 1)
  const pending = backend.withDb((db) => db.prepare(
    "SELECT count(*) AS n FROM writes WHERE action='CANDIDATE'",
  ).get())
  assert.equal(Number(pending.n), 1, '候选数不得增长（没有新增重复候选）')
})

test('同批重复：模型一次吐两条同文，只写一条', async (t) => {
  const backend = makeBackend(t)
  await seedEpisode(backend)
  const r = await runReflect({
    backend, llm: llmOf([
      { text: '网关端口固定为 3982，回调必须走 stop/start 脚本', type: 'semantic' },
      { text: '网关端口固定为 3982，回调必须走 stop/start 脚本', type: 'semantic' },
    ]),
    selection: { provider: 'p', model: 'm' }, config, identity, log: () => {},
  })
  assert.equal(r.ok, true)
  assert.equal(r.added, 1)
  assert.equal(r.duplicate, 1)
})

test('身份隔离：别的分区的同文不算重复（只有共享分区 + 本分区参与判据）', async (t) => {
  const backend = makeBackend(t)
  const text = '别的用户分区里的同文事实'
  const other = { userId: 'u2', roleId: '', workspace: 'other-ws' }
  assert.equal((await backend.write({ text, memory_type: 'semantic', identity: other })).ok, true)
  const flagsSelf = await backend.existingTextFlags([text], { identity })
  assert.deepEqual(flagsSelf, [false], '本分区看不到别人的私有记忆')
  const flagsOther = await backend.existingTextFlags([text], { identity: other })
  assert.deepEqual(flagsOther, [true])
  // 共享分区（''）对任何分区可见：同文也必须判重。
  assert.equal((await backend.write({ text, memory_type: 'semantic', identity: { userId: '', roleId: '', workspace: '' } })).ok, true)
  assert.deepEqual(await backend.existingTextFlags([text], { identity }), [true], '共享分区同文也算已存在')
})

test('哈希口径与存储层一致：大小写/全半角/多余空白不产生“新正文”', async (t) => {
  const backend = makeBackend(t)
  const text = 'Whale  Memory　端口 3982'
  assert.equal((await backend.write({ text, memory_type: 'fact', identity })).ok, true)
  const flags = await backend.existingTextFlags(['whale memory 端口 3982'], { identity })
  assert.deepEqual(flags, [true], 'contentHash(normalize) 口径必须与落库一致')
  assert.equal(contentHash(text).length, 64)
})
