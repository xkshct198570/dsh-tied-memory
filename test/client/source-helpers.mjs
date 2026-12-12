/**
 * 源码级契约用例的共享底座：client bundle 文本 + 三语字典。
 *
 * 为什么单独成文件：client.test.mjs 已贴体量基线（只减不增），新增/拆出的源码级用例
 * （如设置页信息架构）要共用同一份读取逻辑，不能再往主件里塞重复的 flatten/locale。
 * 依赖方向：测试文件 → 本文件 → locale/*.json 与 lib/client.js（只读，不执行）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
export const CLIENT = fs.readFileSync(path.join(ROOT, 'lib/client.js'), 'utf8')
export const LANGS = ['zh', 'en', 'ja']

/** 把嵌套 locale JSON 压成 dotted-key 单层（与面板 t(key) 的取法一致）。 */
export function flatten(node, prefix = '') {
  const out = {}
  for (const [key, value] of Object.entries(node)) {
    const dotted = prefix ? `${prefix}.${key}` : key
    if (value && typeof value === 'object' && !Array.isArray(value)) Object.assign(out, flatten(value, dotted))
    else out[dotted] = value
  }
  return out
}

export function locale(lang) {
  return flatten(JSON.parse(fs.readFileSync(path.join(ROOT, 'locale', `${lang}.json`), 'utf8')))
}

export const dicts = Object.fromEntries(LANGS.map((lang) => [lang, locale(lang)]))
