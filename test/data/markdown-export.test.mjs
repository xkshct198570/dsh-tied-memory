/**
 * U3 Markdown 渲染纯函数：分节顺序、UTC 日期、来源/标签、截断说明、空态、控制字符。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { EXPORT_MD_MAX, renderMarkdownExport } from '../../src/core/markdown-export.js'

const generatedAt = '2026-12-13T03:00:00.000Z'

test('renderMarkdownExport：按 level→type 分节，节点按时间倒序', () => {
  const md = renderMarkdownExport({
    generatedAt,
    identity: { userId: 'u1', roleId: '', workspace: 'ws' },
    nodes: [
      { text: '普通语义', level: 'normal', memory_type: 'semantic', created_at: 100 },
      { text: '核心事实', level: 'core', memory_type: 'semantic', created_at: 200, source: 'owner', tags: '["a","b"]' },
      { text: '重要流程', level: 'important', memory_type: 'procedural', created_at: 300, source: 'self' },
    ],
  })
  assert.ok(md.startsWith('# 鲸忆记忆导出'))
  assert.match(md, /生成时间: 2026-12-13T03:00:00\.000Z/)
  assert.match(md, /workspace=ws · userId=u1 · roleId=（共享）/)
  const headings = [...md.matchAll(/^#{2,3} .+$/gm)].map((hit) => hit[0])
  assert.deepEqual(headings, [
    '## core', '### semantic',
    '## important', '### procedural',
    '## normal', '### semantic',
  ])
  const coreIndex = md.indexOf('核心事实')
  const normalIndex = md.indexOf('普通语义')
  assert.ok(coreIndex < normalIndex, 'core 必须排在 normal 前')
  assert.match(md, /- 1970-01-01 · 核心事实\n  - 来源: owner · 标签: a, b/)
})

test('renderMarkdownExport：截断可见（导出条数/总数/上限）', () => {
  const md = renderMarkdownExport({
    generatedAt,
    total: 9000,
    max: EXPORT_MD_MAX,
    nodes: [{ text: '一条', level: 'core', memory_type: 'semantic' }],
  })
  assert.match(md, /本次导出 1 条 \/ 库内 9000 条（上限 5000）/)
  assert.match(md, /已截断：按 level\/type 排序取前 1 条；其余 8999 条未导出/)
})

test('renderMarkdownExport：空库给明确空态，不输出假条目', () => {
  const md = renderMarkdownExport({ generatedAt, nodes: [], identity: {} })
  assert.match(md, /workspace=（共享） · userId=（共享） · roleId=（共享）/)
  assert.match(md, /（没有可导出的 active 节点）/)
  assert.ok(!md.includes('undefined') && !md.includes('null'))
})

test('renderMarkdownExport：正文换行/控制字符折叠，不破坏列表结构', () => {
  const md = renderMarkdownExport({
    generatedAt,
    nodes: [{ text: '第一行\n第二行\t带制表\u0007', level: 'normal', memory_type: 'semantic', created_at: 0 }],
  })
  assert.match(md, /- 第一行 第二行 带制表/)
  assert.ok(!md.includes('\u0007'))
})

test('renderMarkdownExport：tags 坏 JSON 不抛、不输出垃圾', () => {
  const md = renderMarkdownExport({
    generatedAt,
    nodes: [{ text: '坏标签', tags: 'not-json', level: 'normal', memory_type: 'semantic' }],
  })
  assert.match(md, /- 坏标签/)
  assert.ok(!md.includes('来源:') && !md.includes('标签:'))
})

test('renderMarkdownExport：不输出凭据/内部字段（origin/trace/id）', () => {
  const md = renderMarkdownExport({
    generatedAt,
    nodes: [{
      id: 'n-secret-id', text: '正文', origin: 'file:/tmp/secret', trace_id: 'trace-xyz',
      level: 'core', memory_type: 'semantic',
    }],
  })
  assert.ok(!md.includes('n-secret-id'))
  assert.ok(!md.includes('/tmp/secret'))
  assert.ok(!md.includes('trace-xyz'))
})
