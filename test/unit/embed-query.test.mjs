/**
 * 查询向量预取回归：prefetchQueryVector 必须吃「插件 config」（{embed:{...}}），
 * 不能把自己的扁平 cfg 再喂回 embedTexts——那会被二次解算成 enabled=undefined，
 * 恒抛 embed_disabled，语义召回静默死掉（2026-12-08 真机日志实锤）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { prefetchQueryVector } from '../../src/core/embed/query-vector.js'

async function withServer(handler, fn) {
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      let body = {}
      try { body = JSON.parse(raw || '{}') } catch { /* handler 自己判 */ }
      handler(body, res)
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try { return await fn(`http://127.0.0.1:${port}`) } finally { await new Promise((r) => server.close(r)) }
}

test('插件 config → 真的发请求并返回向量（回归 embed_disabled）', async () => {
  const seen = []
  const logs = []
  const out = await withServer((body, res) => {
    seen.push(body)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ model: body.model, embeddings: [[0.1, 0.2]] }))
  }, (base) => prefetchQueryVector(
    { embed: { enabled: true, endpoint: `${base}/api/embed`, model: 'bge-m3', queryTimeoutMs: 800 } },
    '潮州天气',
    { log: (m) => logs.push(m) },
  ))
  assert.equal(seen.length, 1, '应当真实发出一次 embedding 请求')
  assert.equal(seen[0].model, 'bge-m3')
  assert.deepEqual(seen[0].input, ['潮州天气'])
  assert.deepEqual(logs, [], '不得出现 embed_disabled / 其它失败日志')
  assert.ok(out && out.vector instanceof Float32Array, '返回查询向量')
  assert.equal(out.minCos, 0.55, '默认 minCos 透传')
})

test('embed 关：不发请求、返回 null、不打失败日志', async () => {
  const seen = []
  const logs = []
  const out = await withServer((body, res) => {
    seen.push(body)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{}')
  }, (base) => prefetchQueryVector(
    { embed: { enabled: false, endpoint: `${base}/api/embed`, model: 'bge-m3' } },
    '潮州天气',
    { log: (m) => logs.push(m) },
  ))
  assert.equal(out, null)
  assert.equal(seen.length, 0, '关掉时零外部请求')
  assert.deepEqual(logs, [])
})
