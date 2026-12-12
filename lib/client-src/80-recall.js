    function HitExplain(props) {
      const { t, locale, item } = props
      const raw = (item && item.components) || null
      if (!raw) return h('div', { style: css.tertiary }, t('recall.noComponents'))
      const hops = Number(raw.hops)
      const via = raw.via === undefined || raw.via === null ? '' : String(raw.via)
      let path = raw.path ? String(raw.path) : t('recall.pathFallback')
      if (raw.path && Number.isFinite(hops) && hops > 1) path += ' ×' + hops
      if (via) path += ' via ' + shortId(via)
      const matched = Array.isArray(raw.matched)
        ? raw.matched.join(', ')
        : (raw.matched === undefined || raw.matched === null || raw.matched === '' ? '—' : String(raw.matched))
      return h('div', { style: css.metaGrid },
        h(Row, { k: t('recall.colRel'), v: fmtScore(raw.rel, locale) }),
        h(Row, { k: t('recall.colMult'), v: fmtScore(raw.mult, locale) }),
        h(Row, { k: t('recall.colGain'), v: fmtScore(raw.gain, locale) }),
        h(Row, { k: t('recall.colEffWeight'), v: fmtScore(raw.effWeight, locale) }),
        h(Row, { k: t('recall.colPath'), v: path }),
        h(Row, { k: t('recall.colMatched'), v: matched }))
    }

    /** 采纳三态文案：未知不等于未采纳。 */
    function usedText(used, t) {
      const n = Number(used)
      if (n === 1) return t('recall.usedYes')
      if (n === 2) return t('recall.usedNo')
      return t('recall.usedUnknown')
    }

    function RecallTab(props) {
      const { t, locale, recallCfg, onScrollReset, panelWorkspace } = props
      const [recent, setRecent] = useState({ status: 'loading', items: [] })
      const [reload, setReload] = useState(0)
      const [filter, setFilter] = useState('')
      const [query, setQuery] = useState('')
      // null = 跟随「当前身份」的 workspace（配置/会话变化自动跟随）；用户改过后才固定。
      const [workspaceDraft, setWorkspaceDraft] = useState(null)
      const [test, setTest] = useState({
        status: 'idle', items: [], count: 0, ms: 0, below: 0, identity: null, scope: '',
      })
      const effectiveWorkspace = workspaceDraft === null ? String(panelWorkspace || '') : workspaceDraft

      // 注入总账：只读 /inject/status，数字全部来自主机记账，面板不重算（口径只有一处）。
      const [ledger, setLedger] = useState({ status: 'loading', data: null })
      useEffect(() => {
        let alive = true
        callJson('/inject/status').then((body) => {
          if (!alive) return
          setLedger({ status: 'ok', data: body && typeof body === 'object' ? body : null })
        }).catch((err) => {
          if (alive) setLedger({ status: 'error', data: null, err })
        })
        return () => { alive = false }
      }, [reload])

      useEffect(() => {
        let alive = true
        setRecent((prev) => ({ ...prev, status: 'loading' }))
        // 过滤走服务端白名单：filter=unused（已注入未采纳）/zero（零命中）。
        const suffix = filter === 'unused' || filter === 'zero' ? '&filter=' + filter : ''
        callJson(withIdentity('/recalls?limit=20' + suffix)).then((body) => {
          if (!alive) return
          setRecent({ status: 'ok', items: Array.isArray(body.items) ? body.items : [] })
        }).catch((err) => {
          if (alive) setRecent({ status: 'error', items: [], err })
        })
        return () => { alive = false }
      }, [reload, filter])

      const runTest = async () => {
        const q = query.trim()
        if (!q) return
        setTest({ status: 'loading', items: [], count: 0, ms: 0, below: 0, identity: null, scope: '' })
        const started = Date.now()
        try {
          // 纯检索：/recall-test 不写库、不产生召回 trace；不要打 /search。
          // W-02：workspace 显式传当前身份（空=共享），否则 Config 工作区为空时会查错分区。
          const body = await callJson('/recall-test', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              query: q, maxHits: 10,
              ...(identityFields() || {}),
              workspace: effectiveWorkspace,
            }),
          })
          setTest({
            status: 'ok',
            items: Array.isArray(body.hits) ? body.hits : [],
            count: Number(body.count) || 0,
            ms: Number(body.elapsed_ms) || (Date.now() - started),
            below: Number(body.below_min_n) || 0,
            identity: body.identity && typeof body.identity === 'object' ? body.identity : null,
            scope: String(body.scope || ''),
          })
        } catch (err) {
          setTest({ status: 'error', items: [], err, identity: null, scope: '' })
        }
      }
      const identityLabelOf = (identity) => (identity && identity.workspace
        ? String(identity.workspace)
        : t('recall.scopeShared'))

      let recentBody = null
      if (recent.status === 'loading') recentBody = h(StateBlock, { t, status: 'loading' })
      else if (recent.status === 'error') recentBody = h(StateBlock, { t, status: 'error', err: recent.err, onRetry: () => setReload((v) => v + 1) })
      else if (recent.items.length === 0) recentBody = h(StateBlock, { t, status: 'empty', empty: t('recall.recentEmpty') })
      else {
        recentBody = h('div', { style: { overflowX: 'auto', overflowY: 'clip', scrollbarWidth: 'thin', scrollbarColor: 'var(--dsw-alias-border-l1) transparent' } },
          h('table', { style: css.table },
            h('thead', null, h('tr', null,
              h('th', { style: css.th }, t('recall.colTime')),
              h('th', { style: css.th }, t('recall.colQuery')),
              h('th', { style: css.th }, t('recall.colSource')),
              h('th', { style: css.th }, t('recall.colHits')),
              h('th', { style: css.th }, t('recall.colChars')),
              h('th', { style: css.th }, t('recall.colElapsed')),
              h('th', { style: css.th }, t('recall.colInjected')),
              h('th', { style: css.th }, t('recall.colUsed')))),
            h('tbody', null, recent.items.map((item, index) => h('tr', { key: (item && item.id) || index },
              h('td', { style: css.td }, fmtTime(item && item.ts, locale)),
              h('td', { style: css.td }, String((item && item.query) || '').slice(0, 80)),
              h('td', { style: css.td }, item && item.source ? String(item.source) : '—'),
              h('td', { style: css.td }, fmtNum(item && item.hits, locale)),
              h('td', { style: css.td }, fmtNum(item && item.chars, locale)),
              h('td', { style: css.td }, fmtNum(item && item.elapsed_ms, locale) + ' ms'),
              h('td', { style: css.td }, item && item.injected ? t('recall.injectedYes') : t('recall.injectedNo')),
              // B7 三态：0=未知（无回复证据）/1=已采纳/2=已判定未采纳，不能按布尔渲染。
              h('td', { style: css.td }, usedText(item && item.used, t)))))))
      }

      let testBody = null
      if (test.status === 'loading') testBody = h(StateBlock, { t, status: 'loading' })
      else if (test.status === 'error') testBody = h(StateBlock, { t, status: 'error', err: test.err, onRetry: runTest })
      else if (test.status === 'ok') {
        const identityLabel = identityLabelOf(test.identity)
        testBody = h('div', null,
          h('div', { style: css.muted }, t('recall.testMeta', { count: fmtNum(test.count, locale), ms: fmtNum(test.ms, locale) })),
          h('div', { style: css.tertiary }, t('recall.testIdentity', {
            ws: identityLabel,
            user: String((test.identity && test.identity.userId) || '—'),
            role: String((test.identity && test.identity.roleId) || '—'),
          })),
          test.below > 0
            ? h('div', { style: css.tertiary }, t('recall.belowMin', { n: fmtNum(test.below, locale) }))
            : null,
          test.items.length === 0
            ? h(StateBlock, { t, status: 'empty', empty: t('recall.testEmptyIdentity', { ws: identityLabel }) })
            : h('div', { style: css.stack }, test.items.map((item, index) => h('details', {
              key: (item && item.id) || index, style: css.resultItem,
            },
            h('summary', { style: css.resultSummary },
              h('span', { style: css.cellText }, String((item && item.text) || '')),
              h('span', { style: css.tertiary }, t('recall.explainHint'))),
            h('div', { style: css.tertiary },
              (item && item.level ? levelLabel(t, item.level) : '—') + ' · '
              + (item && item.type ? typeLabel(t, item.type) : '—') + ' · '
              + (item && item.source ? sourceLabel(t, item.source) : '—') + ' · '
              + 'score ' + fmtScore(item && item.score, locale) + ' · '
              + 'rel ' + fmtScore(item && item.rel, locale)),
            h(HitExplain, { t, locale, item })))))
      }

      const intentText = recallCfg && recallCfg.intentBudget
        ? t('recall.budgetIntentOn') : t('recall.budgetIntentOff')
      const budgetText = recallCfg
        ? t('recall.budgetLine', {
          chars: fmtNum(recallCfg.charBudget, locale),
          hits: fmtNum(recallCfg.maxHits, locale),
          intent: intentText,
        })
        : t('common.dash')
      const filters = [['', 'recall.filterAll'], ['unused', 'recall.filterUnused'], ['zero', 'recall.filterZero']]

      // 总账三行：四段字数 / 提示补充 / 预算对照 + turn·step·时间；空态与旧接口都只降级不白屏。
      const ledgerView = (() => {
        if (ledger.status === 'error') return h('div', { style: css.tertiary }, t('recall.injectLedgerUnavailable'))
        if (ledger.status !== 'ok') return null
        const data = ledger.data
        if (!data || data.at === null || data.at === undefined) {
          return h('div', { style: css.tertiary }, t('recall.injectLedgerEmpty'))
        }
        const line = t('recall.injectLedger', {
          rules: fmtNum(data.rulesChars, locale),
          recall: fmtNum(data.recallChars, locale),
          profile: fmtNum(data.profileChars, locale),
          total: fmtNum(data.totalChars, locale),
        })
        const notice = Number(data.noticeChars) > 0
          ? t('recall.injectLedgerNotice', { notice: fmtNum(data.noticeChars, locale) })
          : null
        const budget = recallCfg
          ? t('recall.injectLedgerBudget', {
            recall: fmtNum(recallCfg.charBudget, locale),
            rules: fmtNum(recallCfg.rulesInjectChars, locale),
          })
          : null
        return h('div', null,
          h('div', { style: css.note }, notice ? `${line}${notice}` : line),
          h('div', { style: css.tertiary }, t('recall.injectLedgerMeta', {
            turn: data.turn === null || data.turn === undefined ? '—' : fmtNum(data.turn, locale),
            step: data.step === null || data.step === undefined ? '—' : fmtNum(data.step, locale),
            time: fmtTime(data.at, locale),
          })),
          budget ? h('div', { style: css.tertiary }, budget) : null)
      })()

      return h('div', { style: css.stack },
        h(Card, null,
          h(SectionTitle, null, t('recall.budgetTitle')),
          h('div', { style: css.note }, budgetText),
          recallCfg && recallCfg.charBudget === 0 ? h('div', { style: css.warn }, t('recall.budgetZero')) : null,
          ledgerView),
        h(Card, null,
          h(SectionTitle, null, t('recall.recent')),
          h('div', { style: css.inline },
            h('div', { style: css.tertiary }, t('recall.filterLabel')),
            filters.map(([value, labelKey]) => h('button', {
              key: value || 'all',
              style: filter === value ? css.buttonPrimary : css.button,
              onClick: () => {
                setFilter(value)
                if (typeof onScrollReset === 'function') onScrollReset()
              },
            }, t(labelKey))),
            h('button', { style: css.button, onClick: () => setReload((v) => v + 1) }, t('common.refresh'))),
          recentBody),
        h(Card, null,
          h(SectionTitle, null, t('recall.testTitle')),
          h(Note, null, t('recall.testNote')),
          h('div', { style: css.inline },
            h('span', { style: css.tertiary }, t('recall.workspaceLabel')),
            h('input', {
              style: css.input, value: effectiveWorkspace,
              placeholder: t('recall.workspacePlaceholder'),
              onChange: (e) => setWorkspaceDraft(e.target.value),
            }),
            workspaceDraft === null ? null : h('button', {
              style: css.button, onClick: () => setWorkspaceDraft(null),
            }, t('recall.workspaceReset'))),
          h('div', { style: css.inline },
            h('input', {
              style: css.input, value: query, placeholder: t('recall.testPlaceholder'),
              onChange: (e) => setQuery(e.target.value),
              onKeyDown: (e) => { if (e.key === 'Enter') runTest() },
            }),
            h('button', { style: test.status === 'loading' ? css.buttonDisabled : css.buttonPrimary, disabled: test.status === 'loading', onClick: runTest }, t('recall.runTest'))),
          testBody))
    }

    // ----------------------------------------------------------------- writes

