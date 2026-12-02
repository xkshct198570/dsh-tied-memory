/**
 * embed provider 单测：Ollama/OpenAI 双协议、批量保序、超时、维度/条数不一致、HTTP 错。
 * 用本机随机端口的假服务，不连外部网；断言真实请求体与解析结果（铁律 4）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { EmbedError, embedConfig, embedProtocol, embedTexts } from '../../src/core/embed/provider.js'

/**
 * 起一个假 embedding 服务，跑完即关。
 * @param {(body:any, res:import('node:http').ServerResponse)=>void} handler
 * @param {(base:string)=>Promise<any>} fn
 */
async function withServer(handler, fn) {
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      let body = {}
      try { body = JSON.parse(raw || '{}') } catch { /* 坏 JSON 交给 handler 判 */ }
      handler(body, res)
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    return await fn(`http://127.0.0.1:${port}`)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

function json(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(payload))
}

function cfg(endpoint, extra = {}) {
  return { embed: { enabled: true, endpoint, model: 'nomic-embed-text', batch: 2, ...extra } }
}

test('ollama /api/embed：批量保序 + 维度', async () => {
  const seen = []
  const out = await withServer((body, res) => {
    seen.push(body)
    json(res, 200, { model: body.model, embeddings: body.input.map((_, i) => [i, 1, 2]) })
  }, (base) => embedTexts(cfg(`${base}/api/embed`), ['a', 'b', 'c']))
  assert.equal(out.dim, 3)
  assert.equal(out.vectors.length, 3)
  // batch=2：第一批 ['a','b']，第二批 ['c']，保序。
  assert.deepEqual(seen[0].input, ['a', 'b'])
  assert.deepEqual(seen[1].input, ['c'])
  assert.equal(seen[0].model, 'nomic-embed-text')
  // 每批向量按批内序号：第二批 [0,1,2]（全局第 3 条）
  assert.deepEqual(Array.from(out.vectors[0]), [0, 1, 2])
  assert.deepEqual(Array.from(out.vectors[2]), [0, 1, 2])
})

test('openai /v1/embeddings：data[].embedding 解析', async () => {
  const out = await withServer((body, res) => {
    json(res, 200, { data: body.input.map((_, i) => ({ embedding: [i, i + 1] })) })
  }, (base) => embedTexts(cfg(`${base}/v1/embeddings`), ['x', 'y']))
  assert.equal(out.dim, 2)
  assert.deepEqual(Array.from(out.vectors[1]), [1, 2])
})

test('旧 ollama /api/embeddings：一次一条，仍保序', async () => {
  const out = await withServer((body, res) => {
    json(res, 200, { embedding: [String(body.prompt).length, 9] })
  }, (base) => embedTexts(cfg(`${base}/api/embeddings`), ['aa', 'bbbb']))
  assert.deepEqual(Array.from(out.vectors[0]), [2, 9])
  assert.deepEqual(Array.from(out.vectors[1]), [4, 9])
})

test('HTTP 非 2xx → embed_http + status', async () => {
  await withServer((_, res) => json(res, 500, { error: 'boom' }), async (base) => {
    await assert.rejects(
      () => embedTexts(cfg(`${base}/api/embed`), ['q']),
      (err) => err instanceof EmbedError && err.code === 'embed_http' && err.status === 500,
    )
  })
})

test('超时 → embed_timeout（不挂死）', async () => {
  await withServer((_, res) => {
    setTimeout(() => json(res, 200, { embeddings: [[1]] }), 500)
  }, async (base) => {
    await assert.rejects(
      () => embedTexts(cfg(`${base}/api/embed`, { timeoutMs: 200 }), ['q'], { timeoutMs: 200 }),
      (err) => err instanceof EmbedError && err.code === 'embed_timeout',
    )
  })
})

test('维度不一致 → embed_dim_mismatch', async () => {
  await withServer((body, res) => {
    json(res, 200, { embeddings: body.input.map((_, i) => (i === 0 ? [1, 2] : [1, 2, 3])) })
  }, async (base) => {
    await assert.rejects(
      () => embedTexts(cfg(`${base}/api/embed`), ['a', 'b']),
      (err) => err instanceof EmbedError && err.code === 'embed_dim_mismatch',
    )
  })
})

test('条数不一致 → embed_shape', async () => {
  await withServer((_, res) => json(res, 200, { embeddings: [[1, 2]] }), async (base) => {
    await assert.rejects(
      () => embedTexts(cfg(`${base}/api/embed`), ['a', 'b']),
      (err) => err instanceof EmbedError && err.code === 'embed_shape',
    )
  })
})

test('关闭/坏 endpoint/空文本：可判定错误与空返回', async () => {
  await assert.rejects(() => embedTexts({ embed: { enabled: false } }, ['q']),
    (err) => err.code === 'embed_disabled')
  await assert.rejects(() => embedTexts(cfg('http://127.0.0.1:9/whatever'), ['q']),
    (err) => err.code === 'embed_bad_endpoint')
  const empty = await embedTexts(cfg('http://127.0.0.1:9/api/embed'), [])
  assert.deepEqual(empty.vectors, [])
  assert.equal(embedProtocol('http://h/api/embed'), 'ollama-embed')
  assert.equal(embedProtocol('http://h/v1/embeddings/'), 'openai')
  assert.equal(embedConfig({ embed: { enabled: true, batch: 999 } }).batch, 128)
})
