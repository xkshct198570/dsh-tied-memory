    // ------------------------------------------------------ settings shell
    //
    // 设置页壳：载入/草稿/差异/保存/错误定位/搜索/组索引/吸附保存栏/首启向导。
    // 依赖方向：shell → SETTINGS_FIELDS（spec）→ SETTINGS_META（默认值/生效方式/徽标）；
    // shell 不读写 host 私有文件，保存仍只走 POST /config（与旧实现同一路由与“只提交差异叶子”口径）。
    //
    // 为什么拆成 03/04：旧 95-settings-02.js 同时干“96 段字段 builder + 保存逻辑 + 折叠卡”，
    // 730 行贴着铁律 23 的 800 线；再塞搜索/吸附栏/错误定位必然越线，且数据判定与视图耦合。

    /** 选项名 → 解析器：spec 只存名字，t 在调用时给（切语言即重新解析，不缓存文案）。 */
    const SETTINGS_OPTION_RESOLVERS = {
      backendMode: () => [['local'], ['http'], ['hybrid']],
      identityMode: () => [['auto'], ['fixed']],
      reviewMode: () => [['shadow'], ['auto']],
      judge: () => [['rules'], ['llm']],
      syncMode: () => [['off'], ['push'], ['pull'], ['both']],
      logLevel: () => [['error'], ['warn'], ['info'], ['debug']],
      ingest: (t) => [['auto', t('settings.wrapIngestAuto')], ['review', t('settings.wrapIngestReview')]],
      askMode: (t) => [
        ['panel+chat', t('settings.rulesAskPanelChat')],
        ['panel', t('settings.rulesAskPanel')],
        ['off', t('settings.rulesAskOff')],
      ],
      tabs: (t) => TABS.map(([key, labelKey]) => [key, t(labelKey)]),
    }

    /** 解析选项：`[value, label]`；label 缺省用 value 原文（local/http/shadow 这类枚举不做翻译）。 */
    function settingsOptions(name, t) {
      const make = SETTINGS_OPTION_RESOLVERS[name]
      if (typeof make !== 'function') return []
      return make(t).map(([value, label]) => [value, label === undefined ? value : label])
    }

    /**
     * 设置分组卡（受控折叠）：展开状态由 SettingsTab 单点持有。
     * - 为什么受控：组索引 chips、搜索命中、错误定位都要“程序化展开某组”，状态分散在卡片里做不到；
     * - 危险区恒展开（`titleKey === 'settings.groupDanger'`）：安全提示不允许被折叠藏起来。
     */
    function GroupCard(props) {
      const { titleKey, t, desc, summary, changedCount, matchLabel, open, onToggle, staticOpen, children } = props
      const alwaysOpen = titleKey === 'settings.groupDanger'
      // staticOpen＝搜索态：组被强制展开，头部不渲染折叠按钮（否则点 "Collapse" 不生效像坏了）。
      const isOpen = alwaysOpen || staticOpen ? true : Boolean(open)
      return h(Card, null,
        alwaysOpen || staticOpen
          ? h('div', { style: css.groupHeadRow },
            h('span', { style: css.cardTitle }, t(titleKey)),
            matchLabel ? h('span', { style: css.changedChip }, matchLabel) : null,
            changedCount
              ? h('span', { style: css.changedChip }, t('settings.changedCount', { n: changedCount }))
              : null)
          : h('button', {
            type: 'button', style: css.groupHeadBtn, onClick: onToggle,
            'aria-expanded': isOpen ? 'true' : 'false',
            'aria-controls': 'settings-group-' + titleKey + '-body',
          },
            h('span', { style: css.groupCaret }, isOpen ? '▾' : '▸'),
            h('span', { style: css.cardTitle }, t(titleKey)),
            matchLabel ? h('span', { style: css.changedChip }, matchLabel) : null,
            changedCount
              ? h('span', { style: css.changedChip }, t('settings.changedCount', { n: changedCount }))
              : null,
            h('span', { style: css.groupToggleHint }, isOpen ? t('settings.collapse') : t('settings.expand'))),
        desc ? h('div', { style: css.groupDesc }, desc) : null,
        !isOpen && summary ? h('div', { style: css.groupSummary }, summary) : null,
        isOpen
          ? h('div', {
            id: alwaysOpen ? undefined : 'settings-group-' + titleKey + '-body',
            style: css.groupBody,
          }, children)
          : null)
    }

    /** 初始展开态：沿用旧 localStorage 键（默认全收起，摘要+索引+搜索承担可发现性）。 */
    function readSettingsOpenMap() {
      const out = {}
      for (const group of Object.keys(SETTINGS_FIELDS)) {
        const titleKey = settingsGroupTitleKey(group)
        out[titleKey] = readGroupOpen(titleKey, false)
      }
      return out
    }

    function SettingsTab(props) {
      const activeLocale = useActiveLocale()
      const { t, onSaved } = props
      // 设置分区（settings.section）只注入 t；locale 由当前语言派生，保证与面板一致。
      const locale = props.locale || activeLocale
      const [load, setLoad] = useState({ status: 'loading' })
      const [draft, setDraft] = useState(null)
      const [save, setSave] = useState({ status: 'idle', code: '', at: 0, refreshFailed: false, fieldId: null })
      const [query, setQuery] = useState('')
      const [openMap, setOpenMap] = useState(() => readSettingsOpenMap())
      const [pendingFocus, setPendingFocus] = useState(null)
      // 服务端基线：保存只提交与它不同的叶子，避免把全部默认值钉进 profile patch
      // （宿主默认值升级/迁移会因此永久失效；审计 P1-16）。
      const serverRef = useRef(null)
      // 组索引跳转要滚动到组卡：ref 按组名登记（不能按数组下标，搜索过滤会改变渲染集合）。
      const groupRefs = useRef({})

      const reload = () => {
        setLoad({ status: 'loading' })
        callJson('/config').then((body) => {
          const next = normalizeConfig(body && body.config)
          serverRef.current = next
          setDraft(next)
          setLoad({ status: 'ok' })
        }).catch((err) => setLoad({ status: 'error', err }))
      }

      useEffect(() => { reload() }, [])

      // 保存后 GET /config 回读时，宿主尚未回显的叶子沿用本地值，避免 draft 被冲掉。
      const carryConfig = (prev, fetched) => {
        const next = normalizeConfig(fetched)
        if (!prev) return next
        const raw = fetched && typeof fetched === 'object' ? fetched : {}
        for (const group of Object.keys(next)) {
          if (group === 'dataDir') continue
          if (raw[group] && typeof raw[group] === 'object') {
            for (const key of Object.keys(next[group])) {
              if (raw[group][key] === undefined && prev[group] && prev[group][key] !== undefined) {
                next[group][key] = prev[group][key]
              }
            }
          } else if (prev[group]) {
            next[group] = prev[group]
          }
        }
        if (typeof raw.dataDir !== 'string' && prev.dataDir) next.dataDir = prev.dataDir
        return next
      }

      const [firstRun, setFirstRun] = useState({
        open: false, reflect: false, sync: false, wrap: true,
      })
      const firstRunSeenRef = useRef(readFirstRunSeen())

      // 只在「首启 + 全默认配置」时出现：已有配置的用户不弹、不覆盖；已处理过的不重复弹。
      useEffect(() => {
        if (load.status !== 'ok' || firstRunSeenRef.current) return
        if (!configIsDefaults(serverRef.current)) return
        setFirstRun((prev) => (prev.open ? prev : {
          ...prev, open: true,
          sync: Boolean(serverRef.current && serverRef.current.sync && serverRef.current.sync.bridgeUrl),
          wrap: !(serverRef.current && serverRef.current.wrap && serverRef.current.wrap.enabled === false),
        }))
      }, [load.status])

      const changedCount = draft && serverRef.current ? settingsChangedCount(draft, serverRef.current) : 0
      const search = draft ? settingsSearch(query, t) : null

      /** 改一个叶子：只替换路径上的对象，其余层保持引用（React 按引用比较）。 */
      const patch = (path, value) => {
        setDraft((prev) => (prev ? settingWithValue(prev, path, value) : prev))
        setSave((prev) => (prev.status === 'ok' || prev.status === 'error'
          ? { status: 'idle', code: '', at: 0, refreshFailed: false, fieldId: null }
          : prev))
      }

      /** 展开/收起某组（持久化，与旧键同形）。 */
      const toggleGroup = (titleKey) => {
        setOpenMap((prev) => {
          const next = { ...prev, [titleKey]: !prev[titleKey] }
          writeGroupOpen(titleKey, next[titleKey])
          return next
        })
      }

      /** 索引/错误定位共用：确保组展开后就位并滚到组卡。 */
      const focusGroup = (group) => {
        const titleKey = settingsGroupTitleKey(group)
        // 搜索中点了别的组 chip：先清查询，否则该组被“无命中就隐藏”的过滤挡住，点了像没反应。
        setQuery('')
        setOpenMap((prev) => (prev[titleKey] ? prev : { ...prev, [titleKey]: true }))
        writeGroupOpen(titleKey, true)
        const node = groupRefs.current[group]
        if (node && typeof node.scrollIntoView === 'function') node.scrollIntoView({ block: 'start' })
      }

      /**
       * 跳到某个字段：先展开所属组，再渲染后按 id 聚焦 + 把卡滚到视口中间。
       * Why 走 state + effect：展开是异步渲染，立刻查 DOM 时卡还没挂载。
       */
      const goToField = (id) => {
        // 同 focusGroup：搜索态下目标组可能被过滤隐藏，必须先退出搜索才能定位到字段。
        setQuery('')
        const entry = SETTINGS_FIELD_BY_ID[id]
        if (entry) {
          const titleKey = settingsGroupTitleKey(entry.group)
          setOpenMap((prev) => (prev[titleKey] ? prev : { ...prev, [titleKey]: true }))
          writeGroupOpen(titleKey, true)
        }
        setSave((prev) => ({ ...prev, fieldId: id }))
        setPendingFocus(id)
      }

      useEffect(() => {
        if (!pendingFocus) return undefined
        const id = pendingFocus
        setPendingFocus(null)
        if (typeof document === 'undefined') return undefined
        const field = document.getElementById(id)
        const card = field && field.closest ? field.closest('[data-wm-field]') : null
        if (card && typeof card.scrollIntoView === 'function') card.scrollIntoView({ block: 'center' })
        if (field && typeof field.focus === 'function') field.focus()
        return undefined
      }, [pendingFocus])

      /** 应用推荐：只覆盖用户勾选项，只提交与基线不同的叶子。 */
      const applyFirstRun = async () => {
        if (!draft) return
        const next = {
          ...draft,
          reflect: { ...draft.reflect, enabled: firstRun.reflect || draft.reflect.enabled },
          // 收尾默认开启但要用户看见“会花模型 token”；取消勾选必须真的关掉。
          wrap: { ...draft.wrap, enabled: Boolean(firstRun.wrap) },
          sync: { ...draft.sync },
        }
        // 同步先以 dry-run 起步：只记待同步项、不改远端；用户确认后自行关预演。
        if (firstRun.sync && draft.sync.bridgeUrl) {
          next.sync = { ...draft.sync, enabled: true, mode: 'both', dryRun: true }
        }
        const okSaved = await persist(next)
        if (!okSaved) return
        markFirstRunSeen()
        firstRunSeenRef.current = true
        setFirstRun((prev) => ({ ...prev, open: false }))
      }

      /** 跳过：只记「已看过」，不改任何配置。 */
      const dismissFirstRun = () => {
        markFirstRunSeen()
        firstRunSeenRef.current = true
        setFirstRun((prev) => ({ ...prev, open: false }))
      }

      /** 只取与基线不同的叶子（数组/标量按值比较；组按叶子递归）。 */
      const diffConfig = (base, next) => {
        const out = {}
        for (const key of Object.keys(next || {})) {
          const value = next[key]
          if (key === 'dataDir' || value === null || typeof value !== 'object') {
            if (JSON.stringify(base ? base[key] : undefined) !== JSON.stringify(value)) out[key] = value
            continue
          }
          const before = base && base[key] && typeof base[key] === 'object' ? base[key] : {}
          const patchOut = {}
          for (const leaf of Object.keys(value)) {
            if (JSON.stringify(before[leaf]) !== JSON.stringify(value[leaf])) patchOut[leaf] = value[leaf]
          }
          if (Object.keys(patchOut).length) out[key] = patchOut
        }
        return out
      }

      /**
       * 提交差异配置并回读（保存按钮与首启向导共用同一路径）。
       * 只提交与 serverRef 不同的叶子：避免把全部默认值钉进 profile patch。
       * @param {object} payload 已归一化的完整配置草稿
       * @returns {Promise<boolean>} 是否成功写入（无脏叶子也返回 true）
       */
      const persist = async (payload) => {
        const changed = diffConfig(serverRef.current, payload)
        // panel.tab 是“即时”项：只有用户真的改了默认页签才允许壳层切页签；
        // 否则保存任何设置都会把用户从设置页弹走（S0 实测 A1，2026-12-12）。
        const tabChanged = Boolean(changed.panel && Object.prototype.hasOwnProperty.call(changed.panel, 'tab'))
        if (Object.keys(changed).length === 0) {
          // 没有脏叶子：不写 profile（避免“点一下保存就把默认值固化”）。
          setSave({ status: 'ok', code: '', at: Date.now(), refreshFailed: false, fieldId: null })
          return true
        }
        setSave({ status: 'saving', code: '', at: 0, refreshFailed: false, fieldId: null })
        try {
          await callJson('/config', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ config: changed }),
          })
        } catch (err) {
          setSave({ status: 'error', code: (err && err.code) || 'unknown_error', at: 0, refreshFailed: false, fieldId: null })
          return false
        }
        let next = payload
        let refreshFailed = false
        try {
          const body = await callJson('/config')
          next = carryConfig(payload, body && body.config)
          serverRef.current = next
          setDraft(next)
        } catch {
          refreshFailed = true
          setDraft(next)
        }
        setSave({ status: 'ok', code: '', at: Date.now(), refreshFailed, fieldId: null })
        if (onSaved) onSaved(next, { tabChanged })
        return true
      }

      /** 提交前归一：列表字段 trim/去空行、峰时窗口保留跨行口径（与旧实现一致）。 */
      const normalizeSubmitDraft = (source) => ({
        ...source,
        recall: {
          ...source.recall,
          injectLevels: (source.recall.injectLevels || []).map((item) => String(item).trim()).filter(Boolean),
        },
        write: {
          ...source.write,
          ignorePatterns: (source.write.ignorePatterns || []).map((line) => String(line).trim()).filter(Boolean),
        },
        // 峰时窗口：编辑期保留原行（含空行）才能正常换行输入；提交时才归一成有效窗口列表。
        maintenance: {
          suppressWindows: (source.maintenance.suppressWindows || []).map((line) => String(line).trim()).filter(Boolean),
        },
      })

      /**
       * 保存前范围校验：只认 spec.bounds（旧 configIssue 的 34 条）与 spec.enumList，返回第一个越界字段。
       * @returns {{id:string,labelKey:string,min?:number,max?:number,allowed?:string[]}|null}
       */
      const validateDraft = (payload) => {
        for (const group of Object.keys(SETTINGS_FIELDS)) {
          for (const spec of SETTINGS_FIELDS[group]) {
            const value = settingValue(payload, spec.path)
            if (spec.bounds) {
              const [min, max] = spec.bounds
              const number = Number(value)
              if (!Number.isFinite(number) || number < min || number > max) {
                return { id: spec.id, labelKey: spec.labelKey, min, max }
              }
            }
            if (spec.enumList) {
              const items = Array.isArray(value) ? value : String(value === undefined || value === null ? '' : value).split(',')
              const bad = items
                .map((item) => String(item).trim())
                .filter(Boolean)
                .some((item) => !spec.enumList.includes(item))
              if (bad) return { id: spec.id, labelKey: spec.labelKey, allowed: spec.enumList }
            }
          }
        }
        return null
      }

      /** 不可逆项二次确认：只对“本次真的改成正数”的保留天数发问（已是非零再保存不重复打扰）。 */
      const confirmDangerousChanges = (payload) => {
        const rules = [
          ['wm-privacy-retentionDays', 'settings.retentionConfirm'],
          ['wm-privacy-jobPayloadTtlDays', 'settings.jobPayloadConfirm'],
        ]
        for (const [id, key] of rules) {
          const spec = SETTINGS_FIELD_BY_ID[id]
          if (!spec || !serverRef.current) continue
          if (!settingFieldChanged(spec, payload, serverRef.current)) continue
          const before = Number(settingValue(serverRef.current, spec.path))
          const after = Number(settingValue(payload, spec.path))
          if (after > 0 && !(before > 0) && !askConfirm(t(key))) return false
        }
        return true
      }

      const submit = async () => {
        if (!draft) return
        const payload = normalizeSubmitDraft(draft)
        // charBudget=0 是「关闭注入」而不是「不限制」：保存前必须二次确认（仅本次改成 0 时问）。
        const budgetSpec = SETTINGS_FIELD_BY_ID['wm-recall-charBudget']
        if (budgetSpec && serverRef.current && settingFieldChanged(budgetSpec, payload, serverRef.current)
          && Number(payload.recall && payload.recall.charBudget) === 0
          && !askConfirm(t('settings.charBudgetZeroConfirm'))) return
        if (!confirmDangerousChanges(payload)) return
        const invalid = validateDraft(payload)
        if (invalid) {
          setSave({
            status: 'error', code: 'invalid_value', at: 0, refreshFailed: false,
            fieldId: invalid.id, min: invalid.min, max: invalid.max, allowed: invalid.allowed,
          })
          goToField(invalid.id)
          return
        }
        const okSaved = await persist(payload)
        // 保存过配置就不再是「首次默认状态」：推荐卡不再出现（不会二次打扰）。
        if (okSaved) markFirstRunSeen()
      }

      /** 放弃改动：草稿回到服务端基线（不写库、不动展开态与搜索词）。 */
      const discard = () => {
        if (!serverRef.current) return
        setDraft(serverRef.current)
        setSave({ status: 'idle', code: '', at: 0, refreshFailed: false, fieldId: null })
      }

      /** 刷新：有未保存改动先确认（旧实现会静默吞掉草稿，S0 实测 A8）。 */
      const confirmReload = () => {
        if (changedCount > 0 && !askConfirm(t('settings.discardConfirm', { n: changedCount }))) return
        reload()
      }

      if (load.status === 'loading') return h(Card, null, h(StateBlock, { t, status: 'loading' }))
      if (load.status === 'error') {
        return h(Card, null,
          h(StateBlock, { t, status: 'error', err: load.err, onRetry: reload }))
      }
      if (!draft) return h(Card, null, h(StateBlock, { t, status: 'empty' }))

      /** 依赖判定：依赖未满足 → 返回原因文案（卡片置灰），满足 → null。 */
      const depReasonOf = (meta) => {
        const dep = meta && meta.dependsOn
        if (!dep) return null
        const current = draft && draft[dep.group] ? draft[dep.group][dep.key] : undefined
        const ok = Object.prototype.hasOwnProperty.call(dep, 'notEquals')
          ? current !== dep.notEquals
          : current === dep.equals
        return ok ? null : t('settings.depUnmet', { reason: t(dep.reasonKey) })
      }

      /** 卡片元数据：效果/默认值/徽标/依赖全部来自单处定义 SETTINGS_META（rules 组用自己的表）。 */
      const cardMeta = (spec) => {
        const meta = SETTINGS_META_BY_ID[spec.id] || RULES_SETTINGS_META_BY_ID[spec.id] || null
        const depReason = depReasonOf(meta)
        return {
          effect: effectText(meta ? meta.effect : 'reload', t),
          defaultValue: meta ? t('settings.defaultValue', { value: defaultText(meta.def, t, locale) }) : undefined,
          // `general` 徽标对 96 张卡是零信息量（S0 审计 A7）：只渲染 local/needsConfig。
          badge: meta && meta.badge && meta.badge !== 'general' ? badgeText(meta.badge, t) : undefined,
          recommend: meta && meta.recommend ? t('settings.recommend') : undefined,
          depReason,
          dependsOn: meta ? meta.dependsOn : undefined,
          disabled: Boolean(depReason),
        }
      }

      /** 动态备注：spec.note 返回文案键（按当前草稿求值），spec.noteKey 是静态键。 */
      const specNote = (spec) => {
        if (spec.noteKey) return t(spec.noteKey)
        if (typeof spec.note === 'function') {
          const key = spec.note(draft)
          return key ? t(key) : null
        }
        return null
      }

      /** disabledWhen：满足条件时置灰（identity.userId 在 mode=auto 时由宿主会话注入，手填无效）。 */
      const disabledBySpec = (spec) => {
        if (!spec.disabledWhen) return false
        return settingValue(draft, spec.disabledWhen.path) === spec.disabledWhen.equals
      }

      /** 列表字段的编辑值：逗号列表用 ", "、多行字段用 "\n"。 */
      const listText = (spec, value) => {
        const items = Array.isArray(value) ? value : []
        return items.join(spec.kind === 'text' ? ', ' : '\n')
      }

      /** 列表字段回填草稿：逗号/多行两种切法；峰时窗口保留原行（Enter 才能新增行）。 */
      const listPatch = (spec, text) => {
        if (spec.kind === 'text') return String(text).split(spec.listSeparator || ',').map((item) => item.trim())
        const lines = String(text).split(/\r?\n/)
        return spec.keepRawLines ? lines : lines.map((line) => line.trim())
      }

      /** 字段卡渲染：控件形态由 spec.kind 决定，其余元信息共用一套。 */
      const renderField = (spec) => {
        const meta = cardMeta(spec)
        const value = settingValue(draft, spec.path)
        const changed = serverRef.current ? settingFieldChanged(spec, draft, serverRef.current) : false
        const disabled = meta.disabled || disabledBySpec(spec)
        const invalid = save.status === 'error' && save.code === 'invalid_value' && save.fieldId === spec.id
        const errorText = invalid
          ? (save.allowed
            ? t('settings.fieldEnum', { allowed: save.allowed.join(', ') })
            : t('settings.fieldRange', { min: save.min, max: save.max }))
          : null
        const common = {
          id: spec.id, label: t(spec.labelKey),
          desc: spec.descKey ? t(spec.descKey) : undefined,
          note: specNote(spec), danger: Boolean(spec.danger),
          effect: meta.effect,
          defaultValue: changed ? meta.defaultValue : undefined,
          badge: meta.badge, recommend: meta.recommend,
          depReason: meta.depReason, dependsOn: meta.dependsOn,
          disabled,
          changed,
          changedLabel: changed ? t('settings.changed') : undefined,
          resetLabel: changed ? t('settings.resetField') : undefined,
          onReset: changed ? () => patch(spec.path, settingDefaultValue(spec)) : undefined,
          error: errorText,
          dataField: spec.id,
        }
        if (spec.kind === 'switch') {
          return h(SwitchCard, {
            ...common,
            checked: value === true,
            // 已开启的项不再挂「推荐开启」：徽标只在「能开未开」时有信息量。
            recommend: value === true ? undefined : meta.recommend,
            onChange: (next) => patch(spec.path, next),
          })
        }
        const control = (describedBy) => {
          if (spec.kind === 'num') {
            return h(NumberInput, {
              id: spec.id, describedBy, value: value === undefined || value === null ? '' : value,
              min: spec.min, max: spec.max, step: spec.step, disabled,
              onChange: (next) => patch(spec.path, next),
            })
          }
          if (spec.kind === 'select') {
            return h(SelectInput, {
              id: spec.id, describedBy, value: String(value === undefined || value === null ? '' : value),
              options: settingsOptions(spec.options, t), disabled,
              onChange: (next) => patch(spec.path, next),
            })
          }
          if (spec.kind === 'area') {
            return h(TextAreaInput, {
              id: spec.id, describedBy, value: listText(spec, value), rows: 4, disabled,
              onChange: (next) => patch(spec.path, listPatch(spec, next)),
            })
          }
          const isList = Array.isArray(value)
          return h(TextInput, {
            id: spec.id, describedBy, value: isList ? listText(spec, value) : (value === undefined || value === null ? '' : String(value)),
            placeholder: spec.placeholder, disabled,
            onChange: (next) => patch(spec.path, isList ? listPatch(spec, next) : next),
          })
        }
        return h(FieldCard, { ...common, children: control })
      }

      /** 单组渲染（搜索时按命中过滤字段、隐藏无命中组）。 */
      const renderGroup = (group) => {
        const titleKey = settingsGroupTitleKey(group)
        const hits = search ? search.groups.get(group) : null
        if (search && !hits) return null
        const open = search ? true : Boolean(openMap[titleKey])
        const fields = SETTINGS_FIELDS[group]
        const visible = hits ? fields.filter((spec) => hits.has(spec.id)) : fields
        const changedCountOfGroup = settingsGroupChangedCount(group, draft, serverRef.current)
        const summary = search ? '' : settingsSummary(group, draft, t)
        const matchLabel = search ? t('settings.matchCount', { n: visible.length }) : undefined
        return h('div', {
          key: group,
          ref: (node) => { groupRefs.current[group] = node },
          style: css.groupSlot,
        },
          h(GroupCard, {
            t, titleKey,
            desc: t(titleKey + 'Desc'),
            summary,
            matchLabel,
            changedCount: changedCountOfGroup,
            open,
            staticOpen: Boolean(search),
            onToggle: () => toggleGroup(titleKey),
          },
          ...visible.map((spec) => renderField(spec)),
          ...(SETTINGS_GROUP_NOTES[group] || []).map((key) => h('div', { key }, h(Note, null, t(key))))))
      }

      const tierBlocks = SETTINGS_TIERS.map((tier) => {
        const nodes = tier.groups.map(renderGroup).filter(Boolean)
        if (nodes.length === 0) return null
        return h('section', { key: tier.key, style: css.tierBlock },
          h('div', { style: css.tierTitle }, t(tier.key)),
          h('div', { style: css.settingsList }, nodes))
      }).filter(Boolean)

      const indexChips = h('div', { style: css.groupIndex },
        Object.keys(SETTINGS_FIELDS).map((group) => {
          const changed = settingsGroupChangedCount(group, draft, serverRef.current)
          return h('button', {
            key: group, type: 'button',
            style: changed ? css.groupChipChanged : css.groupChip,
            onClick: () => focusGroup(group),
          },
            t(settingsGroupTitleKey(group)),
            changed ? h('span', { style: css.groupChipDot, 'aria-hidden': 'true' }) : null)
        }))

      const searchBox = h('div', { style: css.settingsTools },
        h('input', {
          id: 'wm-settings-search', type: 'search',
          style: css.settingsSearch, value: query,
          placeholder: t('settings.searchPlaceholder'),
          'aria-label': t('settings.searchLabel'),
          onChange: (event) => setQuery(event.target.value),
          onKeyDown: (event) => { if (event.key === 'Escape') setQuery('') },
        }),
        query
          ? h('button', { type: 'button', style: css.button, onClick: () => setQuery('') }, t('settings.searchClear'))
          : null)

      /** 吸附保存栏：脏计数/保存/放弃/刷新/回执全部在这里，避免“改完要滚 3 屏找保存”。 */
      const statusNode = (() => {
        if (save.status === 'saving') return h('div', { style: css.saveBarStatus }, t('common.saving'))
        if (save.status === 'error') {
          const canFix = Boolean(save.fieldId)
          return h('div', { style: css.saveBarStatus },
            h('span', { style: css.error }, t('settings.saveFailed') + ' [' + save.code + '] — ' + errText(t, { code: save.code })),
            canFix
              ? h('button', { type: 'button', style: css.linkButton, onClick: () => goToField(save.fieldId) }, t('settings.goToField'))
              : null,
            save.code === 'config_save_unavailable' || save.code === 'config_save_failed'
              ? h('span', { style: css.note }, t('settings.readonlyUnavailable'))
              : null)
        }
        if (save.status === 'ok') {
          return h('div', { style: css.saveBarStatus },
            h('span', { style: css.ok }, t('settings.saved', { time: fmtTime(save.at, locale) })),
            save.refreshFailed ? h('span', { style: css.warn }, t('settings.savedButReloadFailed')) : null)
        }
        if (changedCount > 0) {
          return h('div', { style: css.saveBarStatus }, t('settings.unsavedCount', { n: changedCount }))
        }
        return h('div', { style: css.saveBarStatus }, t('settings.noChanges'))
      })()

      const saveBar = h('div', { style: css.saveBar },
        statusNode,
        h('div', { style: css.saveBarActions },
          changedCount > 0
            ? h('button', { type: 'button', style: css.button, onClick: discard }, t('settings.discard'))
            : null,
          h('button', {
            type: 'button',
            style: save.status === 'saving' ? css.buttonDisabled : css.buttonPrimary,
            disabled: save.status === 'saving',
            onClick: submit,
          }, save.status === 'saving' ? t('common.saving') : t('settings.save')),
          h('button', { type: 'button', style: css.button, onClick: confirmReload }, t('common.refresh'))))

      const firstRunEl = firstRun.open
        ? h('div', { style: css.wizardBox },
          h('div', { style: css.cardTitle }, t('settings.firstRunTitle')),
          h('div', { style: css.wizardNote }, t('settings.firstRunDesc')),
          h('label', { style: css.wizardRow },
            h('input', { type: 'checkbox', checked: true, disabled: true, style: css.checkbox }),
            h('div', { style: css.wizardRowText },
              h('span', null, t('settings.firstRunLocalOn')),
              h('span', { style: css.wizardNote }, t('settings.firstRunSafety')))),
          h('label', { style: css.wizardRow },
            h('input', {
              type: 'checkbox', checked: Boolean(firstRun.reflect), style: css.checkbox,
              onChange: (e) => setFirstRun((prev) => ({ ...prev, reflect: e.target.checked })),
            }),
            h('div', { style: css.wizardRowText },
              h('span', null, t('settings.firstRunReflect')),
              h('span', { style: css.wizardNote }, t('settings.firstRunReflectNote')))),
          h('label', { style: css.wizardRow },
            h('input', {
              type: 'checkbox', checked: Boolean(firstRun.wrap), style: css.checkbox,
              onChange: (e) => setFirstRun((prev) => ({ ...prev, wrap: e.target.checked })),
            }),
            h('div', { style: css.wizardRowText },
              h('span', null, t('settings.firstRunWrap')),
              h('span', { style: css.wizardNote }, t('settings.firstRunWrapNote')))),
          h('label', { style: css.wizardRow },
            h('input', {
              type: 'checkbox', checked: Boolean(firstRun.sync), style: css.checkbox,
              disabled: !(draft.sync && draft.sync.bridgeUrl),
              onChange: (e) => setFirstRun((prev) => ({ ...prev, sync: e.target.checked })),
            }),
            h('div', { style: css.wizardRowText },
              h('span', null, t('settings.firstRunSync')),
              h('span', { style: css.wizardNote },
                draft.sync && draft.sync.bridgeUrl ? t('settings.firstRunSyncNote') : t('settings.firstRunSyncUnset')))),
          h('div', { style: css.inline },
            h('button', { style: css.buttonPrimary, onClick: applyFirstRun }, t('settings.firstRunApply')),
            h('button', { style: css.button, onClick: dismissFirstRun }, t('settings.firstRunLater'))))
        : null

      return h('div', { style: css.stack },
        firstRunEl,
        h(Note, null, t('settings.defaultsNote')),
        props.onOpenManual
          ? h('button', {
            type: 'button', style: css.manualLinkBtn, onClick: props.onOpenManual,
          }, t('settings.manualLink'))
          : null,
        searchBox,
        indexChips,
        search && search.ids.size === 0 ? h(Note, null, t('settings.searchEmpty')) : null,
        ...tierBlocks,
        h(GroupCard, {
          t, titleKey: 'settings.groupDanger', desc: t('settings.groupDangerDesc'),
        },
          h('div', { style: css.inline },
            h('a', {
              style: css.buttonPrimary,
              href: API + '/export',
              download: 'whale-memory.jsonl',
            }, t('settings.exportMemory')),
            h('a', {
              style: css.button,
              // U3：带当前身份导出，避免 Config workspace 空时只导出共享分区。
              href: withIdentity(API + '/export/markdown'),
              download: 'whale-memory.md',
            }, t('settings.exportMarkdown'))),
          h('div', { style: css.note }, t('settings.dangerNote')),
          h('div', { style: css.metaGrid },
            h(Row, { k: t('settings.dataDir'), v: draft.dataDir || '—' }),
            h('div', { style: css.tertiary }, t('settings.readonlyTag')))),
        saveBar)
    }
