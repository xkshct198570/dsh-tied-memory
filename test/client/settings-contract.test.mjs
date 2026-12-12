/**
 * 设置页信息架构的源码级契约（S2）：三档顺序、受控折叠、单列布局、摘要/索引/吸附栏、
 * 以及“已废弃实现必须物理删除”的判据。
 *
 * 为什么从 client.test.mjs 拆出：主件已贴体量基线（铁律 23 + lint-size 存量只减不增）。
 * 本文件只读 bundle 文本与三语字典；交互行为用例在 settings-ia.test.mjs。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { CLIENT, LANGS, dicts } from './source-helpers.mjs'

test('WP2 设置信息架构：三档固定、默认全收起、单列布局、摘要/索引/吸附栏', () => {
  // 档位是唯一顺序真源：SETTINGS_GROUP_ORDER 由 SETTINGS_TIERS 派生（同一事实只留一处）。
  assert.match(CLIENT, /const SETTINGS_TIERS = Object\.freeze\(\[/, '缺三档定义')
  for (const key of ['settings.tierDaily', 'settings.tierAdvanced', 'settings.tierSystem']) {
    assert.ok(CLIENT.includes(`key: '${key}'`), `缺档位标题 ${key}`)
    for (const lang of LANGS) assert.equal(typeof dicts[lang][key], 'string', `${lang} 缺 ${key}`)
  }
  assert.match(CLIENT, /const SETTINGS_GROUP_ORDER = Object\.freeze\(SETTINGS_TIERS\.flatMap/, '组顺序未从档位派生')
  // 三档必须覆盖全部 16 组（漏登记＝该组不渲染）。
  for (const group of ['recall', 'write', 'wrap', 'autoMemory', 'embed', 'rules', 'reflect', 'consolidate',
    'identity', 'tools', 'edges', 'privacy', 'backend', 'sync', 'panel', 'advanced']) {
    assert.ok(CLIENT.includes(`'${group}'`), `档位漏登记 ${group}`)
  }
  // 默认全收起：摘要 + 索引 + 搜索承担可发现性（不再靠首屏硬展开 4 组）。
  assert.match(CLIENT, /function readSettingsOpenMap\(\) \{/, '缺展开态初始化')
  assert.match(CLIENT, /readGroupOpen\(titleKey, false\)/, '默认应全部收起')
  assert.ok(!CLIENT.includes('SETTINGS_CORE_GROUP_KEYS'), '旧的首屏四组常量应删除')
  // 折叠卡受控（索引/搜索/错误定位都要能程序化展开）。
  assert.match(CLIENT, /function GroupCard\(props\) \{/, '缺分组卡')
  assert.match(CLIENT, /const \{ titleKey, t, desc, summary, changedCount, matchLabel, open, onToggle, staticOpen, children \} = props/, '分组卡未受控')
  assert.match(CLIENT, /titleKey === 'settings\.groupDanger'/, '危险区未强制展开')
  assert.match(CLIENT, /t, titleKey: 'settings\.groupDanger'/, '危险区分组卡缺 titleKey/t')
  assert.ok(CLIENT.includes("'aria-controls': 'settings-group-' + titleKey + '-body'"), '折叠卡缺 aria-controls 关联')
  assert.ok(CLIENT.includes("id: alwaysOpen ? undefined : 'settings-group-' + titleKey + '-body'"), '折叠卡内容区缺 id 关联')
  // 单列布局 + 吸附保存栏 + 组索引（替换 4 列 groupGrid）。
  assert.match(CLIENT, /settingsList: \{[^}]*maxWidth: '920px'/, '设置页未改单列布局')
  assert.ok(!CLIENT.includes('groupGrid'), '已废弃的 4 列 groupGrid 必须物理删除')
  assert.match(CLIENT, /saveBar: \{[^}]*position: 'sticky'/, '缺吸附保存栏')
  assert.match(CLIENT, /groupIndex: \{[^}]*flexWrap: 'wrap'/, '组索引应换行铺开（横滚会裁掉末尾 chip）')
  // 组摘要与组级备注表存在；标题/说明由 titleKey 派生。
  assert.ok(CLIENT.includes('function settingsSummary('), '缺组摘要')
  assert.ok(CLIENT.includes('SETTINGS_GROUP_NOTES'), '缺组级备注表')
  assert.match(CLIENT, /t\(titleKey \+ 'Desc'\)/, '组说明未从 titleKey 派生')
  // 输入框不再被 column flex-basis 拉高；数值输入限宽。
  assert.match(CLIENT, /fieldInput: \{\s*flex: '0 0 auto', width: '100%'/, 'input 仍会被 column flex-basis 拉高')
  // 单列列表里卡片必须铺满组宽（只留 alignSelf:start 会缩成 fit-content，S3 实测 274px）。
  assert.match(CLIENT, /settingCard: \{[\s\S]{0,400}?width: '100%'/, '设置卡未铺满组宽')
  assert.match(CLIENT, /numberInput: \{[^}]*maxWidth: '180px'/, '数值输入未限宽')
})


test('组摘要与新增 UI 文案三语齐全（16 组摘要 + 索引/脏/搜索/确认）', () => {
  const groups = ['recall', 'write', 'wrap', 'autoMemory', 'embed', 'rules', 'reflect', 'consolidate',
    'identity', 'tools', 'edges', 'privacy', 'backend', 'sync', 'panel', 'advanced']
  for (const group of groups) {
    for (const lang of LANGS) {
      const value = dicts[lang][`settings.summary.${group}`]
      assert.equal(typeof value, 'string', `${lang} 缺 settings.summary.${group}`)
      assert.ok(value.includes('{'), `${lang} 的 settings.summary.${group} 没有占位符（摘要必须参数化）`)
    }
  }
  for (const key of ['settings.tierDaily', 'settings.tierAdvanced', 'settings.tierSystem',
    'settings.stateOn', 'settings.stateOff', 'settings.changed', 'settings.changedCount',
    'settings.resetField', 'settings.unsavedCount', 'settings.noChanges', 'settings.discard',
    'settings.discardConfirm', 'settings.searchPlaceholder', 'settings.searchLabel',
    'settings.searchClear', 'settings.searchEmpty', 'settings.matchCount', 'settings.goToField',
    'settings.fieldRange', 'settings.fieldEnum', 'settings.retentionConfirm', 'settings.jobPayloadConfirm']) {
    for (const lang of LANGS) {
      assert.equal(typeof dicts[lang][key], 'string', `${lang} 缺 ${key}`)
      assert.ok(dicts[lang][key].trim().length > 0, `${lang} 的 ${key} 为空`)
    }
  }
  for (const lang of LANGS) {
    const count = Object.keys(dicts[lang]).filter((key) => key.startsWith('settings.summary.')).length
    assert.equal(count, 16, `${lang} 摘要键数应为 16`)
  }
})
