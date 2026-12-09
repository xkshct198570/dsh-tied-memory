/**
 * episode 蒸馏契约（autoMemory S2）：提示词开关、解析白名单、证据校验、每次上限、关闭丢弃。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildDistillPrompt, parseDistillOutput, validateDistillItems,
} from '../../src/core/distill.js'

const MATERIAL = {
  turns: [
    { role: 'user', text: '帮我评审一下这份合同文档，看看付款条款有什么风险。' },
    { role: 'assistant', text: '评审完成：付款条款缺少违约罚则，属于严重问题、高风险。' },
  ],
}

test('提示词：maxEpisodes=0 时与旧版 kind 列表一致，不出现 episode 段', () => {
  const prompt = buildDistillPrompt(MATERIAL, { maxItems: 5 })
  assert.match(prompt, /kind 只能是 lesson \/ decision \/ preference \/ fact \/ open_loop \/ rule/)
  assert.equal(prompt.includes('kind=episode'), false)
  assert.equal(prompt.includes('episode 是工作轨迹'), false)
})

test('提示词：开启时列 episode、日期、上限与关键词要求', () => {
  const prompt = buildDistillPrompt(MATERIAL, { maxItems: 8, maxEpisodes: 2, date: '2026-12-09' })
  assert.match(prompt, /kind 只能是 lesson \/ decision \/ preference \/ fact \/ episode \/ open_loop \/ rule/)
  assert.match(prompt, /kind=episode/)
  assert.match(prompt, /最多 2 条/)
  assert.match(prompt, /2026-12-09/)
  assert.match(prompt, /沿用素材里的对象名与问题词/)
  assert.match(prompt, /不要写绝对路径\/服务器路径/)
  assert.match(prompt, /不要为凑数编造/)
})

test('解析：episode 是合法 kind，不会被归一成 fact', () => {
  const out = parseDistillOutput(JSON.stringify({
    summary: '合同评审完成',
    items: [{ kind: 'episode', text: '评审合同文档，发现缺少违约罚则', evidence: '缺少违约罚则', confidence: 0.9 }],
  }))
  assert.equal(out.ok, true)
  assert.equal(out.items[0].kind, 'episode')
})

test('校验：maxEpisodes=0 时 episode 一律丢弃（关闭开关不写）', () => {
  const out = validateDistillItems(
    [{ kind: 'episode', text: '评审合同文档，发现严重问题', evidence: '缺少违约罚则', confidence: 0.9 }],
    MATERIAL,
    { maxEpisodes: 0 },
  )
  assert.equal(out.items.length, 0)
  assert.deepEqual(out.dropped.map((row) => row.reason), ['episode_disabled'])
})

test('校验：episode 仍要逐字证据；超过 maxEpisodes 截断', () => {
  const items = [
    { kind: 'episode', text: '评审合同文档，发现严重问题', evidence: '缺少违约罚则', confidence: 0.9 },
    { kind: 'episode', text: '合同付款条款属高风险', evidence: '属于严重问题、高风险', confidence: 0.9 },
    { kind: 'episode', text: '编造的第三条', evidence: '素材里没有这句', confidence: 0.9 },
  ]
  const out = validateDistillItems(items, MATERIAL, { maxEpisodes: 1 })
  assert.equal(out.items.length, 1)
  const reasons = out.dropped.map((row) => row.reason)
  assert.ok(reasons.includes('over_episode_limit'), JSON.stringify(reasons))
  assert.ok(reasons.includes('evidence_not_found'), JSON.stringify(reasons))
})

test('校验：episode 缺日期时用运行日期补前缀；已有日期不改写', () => {
  const missing = validateDistillItems(
    [{ kind: 'episode', text: '评审合同文档，发现严重问题', evidence: '缺少违约罚则', confidence: 0.9 }],
    MATERIAL,
    { maxEpisodes: 1, date: '2026-12-09' },
  )
  assert.equal(missing.items[0].text, '2026-12-09 评审合同文档，发现严重问题')
  const present = validateDistillItems(
    [{ kind: 'episode', text: '2026-12-08 评审合同文档，发现严重问题', evidence: '缺少违约罚则', confidence: 0.9 }],
    MATERIAL,
    { maxEpisodes: 1, date: '2026-12-09' },
  )
  assert.equal(present.items[0].text, '2026-12-08 评审合同文档，发现严重问题', '已有日期不得被运行日期覆盖')
})

test('校验：episode 与普通条目共享全局 maxItems，且超长丢弃', () => {
  const items = [
    { kind: 'episode', text: '评审合同文档，发现严重问题', evidence: '缺少违约罚则' },
    { kind: 'lesson', text: '合同评审要先看付款条款', evidence: '付款条款' },
    { kind: 'episode', text: 'x'.repeat(201), evidence: '缺少违约罚则' },
  ]
  const out = validateDistillItems(items, MATERIAL, { maxItems: 1, maxEpisodes: 2 })
  assert.equal(out.items.length, 1)
  assert.equal(out.items[0].kind, 'episode')
  assert.ok(out.dropped.some((row) => row.reason === 'over_limit'))
  assert.ok(out.dropped.some((row) => row.reason === 'too_long'))
})
