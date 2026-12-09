/**
 * autoMemory 配置契约（S1）：默认关、schema 夹取、CONFIG_GROUPS 登记、单一解算与自动触发 OR 语义。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Config } from '../../src/host/config.js'
import { CONFIG_GROUPS } from '../../src/host/routes/config-util.js'
import { AUTO_MEMORY_DEFAULTS, autoMemoryOf, autoTriggerOf } from '../../src/shared/auto-memory.js'

const read = (v) => (v && typeof v.get === 'function' ? v.get() : v)

test('默认配置：autoMemory 默认关、保留 30 天、每次 2 条、模型空', () => {
  const cfg = Config({})
  assert.equal(read(cfg.autoMemory.enabled), false)
  assert.equal(read(cfg.autoMemory.retentionDays), 30)
  assert.equal(read(cfg.autoMemory.maxPerRun), 2)
  assert.equal(read(cfg.autoMemory.model), '')
  assert.deepEqual(autoMemoryOf(cfg), AUTO_MEMORY_DEFAULTS)
})

test('CONFIG_GROUPS：autoMemory 必须登记（否则设置页保存 invalid_config）', () => {
  const groups = Object.keys(Config({})).filter((key) => key !== 'dataDir')
  const missing = groups.filter((key) => !CONFIG_GROUPS.includes(key))
  assert.deepEqual(missing, [])
  assert.ok(CONFIG_GROUPS.includes('autoMemory'))
})

test('schema 边界：retentionDays 0..3650、maxPerRun 1..5', () => {
  assert.doesNotThrow(() => Config({ autoMemory: { retentionDays: 0, maxPerRun: 1 } }))
  assert.doesNotThrow(() => Config({ autoMemory: { retentionDays: 3650, maxPerRun: 5 } }))
  assert.throws(() => Config({ autoMemory: { retentionDays: -1 } }))
  assert.throws(() => Config({ autoMemory: { retentionDays: 3651 } }))
  assert.throws(() => Config({ autoMemory: { maxPerRun: 0 } }))
  assert.throws(() => Config({ autoMemory: { maxPerRun: 6 } }))
})

test('autoMemoryOf：解 Ref、夹取、脏值回落缺省', () => {
  const cfg = Config({ autoMemory: { enabled: true, retentionDays: 7, maxPerRun: 4, model: ' m1 ' } })
  assert.deepEqual(autoMemoryOf(cfg), { enabled: true, retentionDays: 7, maxPerRun: 4, model: 'm1' })
  assert.deepEqual(autoMemoryOf({ autoMemory: { enabled: true, retentionDays: 9999, maxPerRun: 0, model: 42 } }), {
    enabled: true, retentionDays: 3650, maxPerRun: 1, model: '42',
  })
  assert.deepEqual(autoMemoryOf({}), AUTO_MEMORY_DEFAULTS)
})

test('autoTriggerOf：autoMemory 开关等价 idle+disposed+成本确认；旧 wrap 字段 OR 保留', () => {
  assert.deepEqual(autoTriggerOf(Config({})), {
    idle: false, disposed: false, acknowledged: false, byAutoMemory: false,
  })
  assert.deepEqual(autoTriggerOf(Config({ autoMemory: { enabled: true } })), {
    idle: true, disposed: true, acknowledged: true, byAutoMemory: true,
  })
  assert.deepEqual(autoTriggerOf(Config({ wrap: { idle: true, autoCostAck: true } })), {
    idle: true, disposed: false, acknowledged: true, byAutoMemory: false,
  })
  const both = autoTriggerOf(Config({ autoMemory: { enabled: false }, wrap: { disposed: true, autoCostAck: true } }))
  assert.equal(both.disposed, true)
  assert.equal(both.idle, false)
})
