    // ------------------------------------------------- settings data helpers
    //
    // 只放纯函数：取值/不可变置值/差异判定/恢复默认/组摘要/搜索匹配。
    // 为什么单独成片：这些函数被设置页壳（渲染、保存、错误定位、索引、搜索）共用，
    // 塞进 shell 会让 95-settings-03 越过铁律 23 的单文件预算，也会把“数据判定”和“视图”耦合。

    /** 组名 → 标题键（`recall` → `settings.groupRecall`）：标题与说明都据此派生，不另排名单。 */
    function settingsGroupTitleKey(group) {
      return 'settings.group' + String(group).charAt(0).toUpperCase() + String(group).slice(1)
    }

    /** 按路径读配置叶子；中间层缺失时返回 undefined（与 normalizeConfig 的宽容口径一致）。 */
    function settingValue(source, path) {
      let current = source
      for (const part of path) {
        if (current === null || current === undefined || typeof current !== 'object') return undefined
        current = current[part]
      }
      return current
    }

    /** 按路径不可变置值：返回新对象，未涉及的层保持同一引用（React 渲染按引用比较）。 */
    function settingWithValue(source, path, value) {
      if (path.length === 0) return value
      const [head, ...rest] = path
      const base = source && typeof source === 'object' && !Array.isArray(source) ? source : {}
      const next = { ...base }
      next[head] = rest.length === 0 ? value : settingWithValue(base[head], rest, value)
      return next
    }

    /** id → 字段 spec（附所属组）：错误定位、恢复默认、快照测试共用一张索引，避免各处再扫一遍。 */
    const SETTINGS_FIELD_BY_ID = (() => {
      const out = {}
      for (const [group, fields] of Object.entries(SETTINGS_FIELDS)) {
        for (const spec of fields) out[spec.id] = Object.freeze({ ...spec, group })
      }
      return Object.freeze(out)
    })()

    /** 字段是否与基线不同（数组/对象按值比较：injectLevels、ignorePatterns、suppressWindows）。 */
    function settingFieldChanged(spec, draft, server) {
      return JSON.stringify(settingValue(draft, spec.path)) !== JSON.stringify(settingValue(server, spec.path))
    }

    /** 某组已改字段数（组头徽标与索引脏点用）。 */
    function settingsGroupChangedCount(group, draft, server) {
      const fields = SETTINGS_FIELDS[group] || []
      let count = 0
      for (const spec of fields) if (settingFieldChanged(spec, draft, server)) count += 1
      return count
    }

    /** 全页已改字段数（吸附栏“已改 N 项”用；字段级口径，与保存 payload 的叶子差异同源）。 */
    function settingsChangedCount(draft, server) {
      let count = 0
      for (const group of Object.keys(SETTINGS_FIELDS)) count += settingsGroupChangedCount(group, draft, server)
      return count
    }

    /** 字段默认值：SETTINGS_META 是唯一真源（`wm-*` id 索引，rules.* 走自己的表）。 */
    function settingDefaultValue(spec) {
      const meta = SETTINGS_META_BY_ID[spec.id] || RULES_SETTINGS_META_BY_ID[spec.id] || null
      return meta ? meta.def : undefined
    }

    /** 字段是否等于默认值（默认值文案只在“已改”时才有信息量，见施工计划 A7）。 */
    function settingIsDefault(spec, value) {
      return JSON.stringify(value) === JSON.stringify(settingDefaultValue(spec))
    }

    /**
     * 组摘要：一行说清这组当前是什么状态（收起态唯一可见信息）。
     * 约定：≤ 60 字符、只读 draft 不读 server、缺字段给占位不抛。
     */
    function settingsSummary(group, draft, t) {
      const value = (path) => settingValue(draft, path)
      const state = (on) => t(on ? 'settings.stateOn' : 'settings.stateOff')
      const dash = t('common.dash')
      const text = (key, params) => t('settings.summary.' + key, params)
      switch (group) {
        case 'recall':
          return text('recall', {
            state: state(value(['recall', 'enabled']) !== false),
            hits: String(value(['recall', 'maxHits'])),
            budget: String(value(['recall', 'charBudget'])),
          })
        case 'write':
          return text('write', {
            state: state(value(['write', 'enabled']) !== false),
            review: String(value(['write', 'reviewMode']) || dash),
            cap: String(value(['write', 'dailyCap'])),
          })
        case 'wrap':
          return text('wrap', {
            state: state(value(['wrap', 'enabled']) !== false),
            auto: state(value(['wrap', 'idle']) === true || value(['wrap', 'disposed']) === true),
            queue: String(value(['wrap', 'maxQueued'])),
          })
        case 'autoMemory':
          return text('autoMemory', {
            state: state(value(['autoMemory', 'enabled']) === true),
            per: String(value(['autoMemory', 'maxPerRun'])),
            days: String(value(['autoMemory', 'retentionDays'])),
          })
        case 'embed':
          return text('embed', {
            state: state(value(['embed', 'enabled']) === true),
            model: String(value(['embed', 'model']) || dash),
            cos: String(value(['embed', 'minCos'])),
          })
        case 'rules':
          return text('rules', {
            state: state(value(['rules', 'enabled']) !== false),
            cap: String(value(['rules', 'maxProposals'])),
            days: String(value(['rules', 'askCooldownDays'])),
          })
        case 'reflect':
          return text('reflect', {
            state: state(value(['reflect', 'enabled']) === true),
            minutes: String(value(['reflect', 'idleMinutes'])),
          })
        case 'consolidate':
          return text('consolidate', {
            state: state(value(['consolidate', 'enabled']) !== false),
            hours: String(value(['consolidate', 'intervalHours'])),
          })
        case 'identity':
          return text('identity', {
            mode: String(value(['identity', 'mode']) || dash),
            user: String(value(['identity', 'userId']) || dash),
          })
        case 'tools':
          return text('tools', {
            state: state(value(['tools', 'enabled']) !== false),
            writes: String(value(['tools', 'maxWritesPerTurn'])),
          })
        case 'edges':
          return text('edges', {
            state: state(value(['edges', 'diffusion']) !== false),
            conf: String(value(['edges', 'minConf'])),
          })
        case 'privacy':
          return text('privacy', {
            redact: state(value(['privacy', 'redact']) !== false),
            days: String(value(['privacy', 'retentionDays'])),
          })
        case 'backend':
          return text('backend', {
            mode: String(value(['backend', 'mode']) || dash),
            url: String(value(['backend', 'url']) || dash),
          })
        case 'sync':
          return text('sync', {
            state: state(value(['sync', 'enabled']) === true),
            mode: String(value(['sync', 'mode']) || dash),
            dry: state(value(['sync', 'dryRun']) !== false),
          })
        case 'panel':
          return text('panel', {
            poll: String(Math.round(Number(value(['panel', 'pollMs'])) / 1000) || dash),
            tab: String(value(['panel', 'tab']) || dash),
          })
        case 'advanced':
          return text('advanced', {
            level: String(value(['advanced', 'logLevel']) || dash),
            worker: state(value(['advanced', 'worker']) !== false),
          })
        default:
          return dash
      }
    }

    /**
     * 搜索：按 label/desc/note 文案、字段 id、叶子路径、组标题匹配（大小写不敏感子串）。
     * 返回 null＝无查询（渲染全部）；否则 `{ ids, groups }`：ids＝命中字段 id，groups＝命中组→命中 id 集。
     * 组标题命中时整组字段都算命中（用户记得组名却不记得字段名）。
     */
    function settingsSearch(query, t) {
      const needle = String(query === null || query === undefined ? '' : query).trim().toLowerCase()
      if (!needle) return null
      const ids = new Set()
      const groups = new Map()
      for (const group of Object.keys(SETTINGS_FIELDS)) {
        const titleKey = settingsGroupTitleKey(group)
        const groupText = [t(titleKey), t(titleKey + 'Desc'), group].join(' ').toLowerCase()
        const groupAll = groupText.includes(needle)
        const hit = new Set()
        for (const spec of SETTINGS_FIELDS[group]) {
          if (groupAll) { hit.add(spec.id); continue }
          const hay = [
            t(spec.labelKey),
            spec.descKey ? t(spec.descKey) : '',
            spec.noteKey ? t(spec.noteKey) : '',
            // 动态备注（identity.userId / panel.allowRemote）依赖当前值，搜索不索引：它随状态变，索引它会误导。
            spec.id,
            spec.path.join('.'),
          ].join(' ').toLowerCase()
          if (hay.includes(needle)) hit.add(spec.id)
        }
        if (hit.size === 0) continue
        groups.set(group, hit)
        for (const id of hit) ids.add(id)
      }
      return { ids, groups, query: needle }
    }
