import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 命名对照守卫：npm 包名、cordis 插件条目名、客户端模块 id 三处必须同源。
 *
 * Why 单独锁：包名已从 dsh-whale-memory 改为 dsh-tied-memory，但插件 id（whale-memory）、
 * 路由前缀与数据目录保留旧名以避免搬库。三处名字不同是刻意的，必须防止以后只改一处
 * 导致「装上了但面板不出现 / 客户端 bundle 找不到」。
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8')

test('命名对照：package name == cordis patch name == 客户端模块 id', () => {
  const pkg = JSON.parse(read('package.json'))
  const patch = read('cordis.patch.yml')
  const core = read('lib/client-src/00-core.js')

  assert.match(patch, new RegExp(`name:\\s*${pkg.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
    'cordis.patch.yml 的 name 必须等于 package.json name')
  assert.match(core, new RegExp(`id:\\s*'${pkg.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'`),
    '客户端模块 id 必须等于 package name')
  assert.match(core, new RegExp(`const NS = '${pkg.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'`),
    '客户端 NS 必须等于 package name')
})

test('命名对照：插件 id、路由前缀、数据目录保留稳定标识（不随包名改）', () => {
  const patch = read('cordis.patch.yml')
  const core = read('lib/client-src/00-core.js')
  assert.match(patch, /id:\s*whale-memory/, '插件 id 保持 whale-memory（避免 live 重复条目与配置迁移）')
  assert.match(core, /const API = '\/whale-memory\/api'/, '路由前缀保持 /whale-memory/api（兼容既有脚本与别名）')
  assert.match(read('src/core/db.js'), /'whale-memory'\)/, '默认数据目录保持 ~/.dsh/whale-memory（不搬库）')
})
