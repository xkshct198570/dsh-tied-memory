/**
 * Markdown 导出渲染（U3）：active 节点 → 人读、可进 git/Obsidian 的 Markdown。
 *
 * 纯函数，零 I/O：取数与上限在 core/backend/transfer.js，路由只做 HTTP 包装。
 * 口径：
 * - 只渲染传入的节点（调用方已限定 active + 身份）；按 level → memory_type → created_at 分组排序；
 * - 头部写生成时间、身份三元组、导出条数/库内总数；截断时写明（不静默丢）；
 * - 日期用 UTC（YYYY-MM-DD）：导出文件跨机器可复现，不随本机时区漂移；
 * - 只输出正文/等级/类型/来源/标签/时间；不输出 origin/trace/凭据。
 *
 * @typedef {{ id?:string, text?:string, level?:string, memory_type?:string, source?:string,
 *   tags?:string|string[], created_at?:number, updated_at?:number }} ExportNode
 */

/** 一次导出的硬上限：大库不把响应/文件撑爆；超出在头部写明截断。 */
export const EXPORT_MD_MAX = 5000

const LEVEL_ORDER = ['core', 'important', 'normal']
const TYPE_ORDER = ['semantic', 'procedural', 'episodic', 'mixed']

/** 未知等级/类型排在已知识别之后，保证分节稳定。 */
function orderIndex(list, value) {
  const index = list.indexOf(String(value || ''))
  return index < 0 ? list.length : index
}

/** 单行正文：换行/制表折叠成空格，去掉控制字符（Markdown 列表项不能被换行打断）。 */
function oneLine(text) {
  return String(text || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
}

/** tags 列是 JSON 字符串（也可能已是数组）；只取字符串项。 */
function tagsOf(raw) {
  if (Array.isArray(raw)) return raw.filter((item) => typeof item === 'string' && item.trim())
  const text = String(raw || '').trim()
  if (!text) return []
  try {
    const parsed = JSON.parse(text)
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string' && item.trim()) : []
  } catch {
    return []
  }
}

/** created_at 秒 → UTC 日期；缺失给空串（不伪造当天）。 */
function dayOf(seconds) {
  const n = Number(seconds)
  if (!Number.isFinite(n) || n <= 0) return ''
  return new Date(n * 1000).toISOString().slice(0, 10)
}

/**
 * 渲染导出 Markdown。
 * @param {{ nodes?: ExportNode[], identity?: {userId?:string, roleId?:string, workspace?:string},
 *   total?: number, generatedAt?: string|Date, max?: number }} input
 *   total=库内 active 总数（缺省=nodes.length）；max 只用于头部说明，截断判断看 nodes.length<total
 * @returns {string}
 */
export function renderMarkdownExport({
  nodes = [], identity = {}, total = null, generatedAt = new Date(), max = EXPORT_MD_MAX,
} = {}) {
  const list = Array.isArray(nodes) ? nodes.filter((node) => node && oneLine(node.text)) : []
  const ordered = [...list].sort((a, b) => {
    const level = orderIndex(LEVEL_ORDER, a.level) - orderIndex(LEVEL_ORDER, b.level)
    if (level !== 0) return level
    const type = orderIndex(TYPE_ORDER, a.memory_type) - orderIndex(TYPE_ORDER, b.memory_type)
    if (type !== 0) return type
    return Number(b.created_at || 0) - Number(a.created_at || 0)
  })
  const totalCount = Number.isFinite(Number(total)) ? Math.max(ordered.length, Number(total)) : ordered.length
  const generated = generatedAt instanceof Date
    ? generatedAt.toISOString()
    : (typeof generatedAt === 'string' && generatedAt.trim() ? generatedAt.trim() : new Date().toISOString())
  const ident = identity && typeof identity === 'object' ? identity : {}
  const identityText = [
    ident.workspace ? `workspace=${ident.workspace}` : 'workspace=（共享）',
    `userId=${ident.userId || '（共享）'}`,
    `roleId=${ident.roleId || '（共享）'}`,
  ].join(' · ')
  const lines = [
    '# 鲸忆记忆导出',
    '',
    `生成时间: ${generated}`,
    `身份: ${identityText}`,
    `范围: active 节点；本次导出 ${ordered.length} 条 / 库内 ${totalCount} 条（上限 ${Math.max(1, Number(max) || EXPORT_MD_MAX)}）`,
  ]
  if (ordered.length < totalCount) {
    lines.push(`已截断：按 level/type 排序取前 ${ordered.length} 条；其余 ${totalCount - ordered.length} 条未导出。`)
  }
  lines.push('')
  if (ordered.length === 0) {
    lines.push('（没有可导出的 active 节点）', '')
    return lines.join('\n')
  }

  const sections = new Map()
  for (const node of ordered) {
    const level = String(node.level || 'normal')
    const type = String(node.memory_type || 'semantic')
    if (!sections.has(level)) sections.set(level, new Map())
    const byType = sections.get(level)
    if (!byType.has(type)) byType.set(type, [])
    byType.get(type).push(node)
  }
  for (const [level, byType] of sections) {
    lines.push(`## ${level}`, '')
    for (const [type, items] of byType) {
      lines.push(`### ${type}`, '')
      for (const node of items) {
        const day = dayOf(node.created_at)
        lines.push(`- ${day ? `${day} · ` : ''}${oneLine(node.text)}`)
        const meta = []
        if (node.source) meta.push(`来源: ${String(node.source)}`)
        const tags = tagsOf(node.tags)
        if (tags.length > 0) meta.push(`标签: ${tags.join(', ')}`)
        if (meta.length > 0) lines.push(`  - ${meta.join(' · ')}`)
      }
      lines.push('')
    }
  }
  return lines.join('\n')
}
