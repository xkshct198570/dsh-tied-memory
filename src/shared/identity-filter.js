/**
 * 职责：身份过滤唯一真源（`(列='' OR 列=?)`）。backend 与 embed 共用，避免两域互摸。
 * 依赖方向：shared 叶模块，零 import；不得 import core/host。
 */

/**
 * 身份过滤：`(列='' OR 列=?)`——共享分区('')对任何分区可见，跨分区互不可见。
 *
 * 关键判据（审计 P0）：**只要调用方给了 identity 对象，就必须过滤**，空字符串是分区值
 * 而不是"不过滤"。旧实现 `if (!value) continue` 让 `workspace=''` 退化成全库可见。
 * 身份对象为 null/undefined 才表示内部管理查询（stats/计数），此时不过滤。
 *
 * 为什么仍保留 `列='' OR`：共享记忆（空分区）按设计对所有分区可见；删掉会切断共享规则/事实召回。
 *
 * @param {{ userId?: unknown, roleId?: unknown, workspace?: unknown } | null | undefined} identity
 * @param {{ alias?: string, operator?: string }} [opts] alias＝列前缀（如 'n.'），operator＝子句连接符
 * @returns {{ sql: string, params: string[] }} sql 不含前导 WHERE（调用方决定拼法）
 */
export function identityFilter(identity, { alias = '', operator = ' AND ' } = {}) {
  if (!identity || typeof identity !== 'object') return { sql: '', params: [] }
  const prefix = String(alias || '')
  const clauses = []
  const params = []
  for (const [col, raw] of [
    ['user_id', identity.userId],
    ['role_id', identity.roleId],
    ['workspace', identity.workspace],
  ]) {
    const value = typeof raw === 'string' ? raw : String(raw ?? '')
    clauses.push(`(${prefix}${col} = '' OR ${prefix}${col} = ?)`)
    params.push(value)
  }
  return { sql: clauses.join(operator), params }
}
