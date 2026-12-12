    const GUIDE_KEY = 'whale.firstRunGuide.v1'
    /** 引导已读：localStorage 不可用按未读处理，不阻断面板。 */
    function readGuideSeen() {
      try { return Boolean(globalThis.localStorage && localStorage.getItem(GUIDE_KEY) === '1') } catch { return false }
    }
    function markGuideSeen() {
      try { globalThis.localStorage && localStorage.setItem(GUIDE_KEY, '1') } catch { /* 隐私模式不阻断 */ }
    }
    /** 本次挂载内的引导可见性：不用 useState，避免给概览加钩子影响渲染冒烟的钩子序号。 */
    let guideSeenInMount = null
    function guideVisible() {
      if (guideSeenInMount === null) guideSeenInMount = readGuideSeen()
      return !guideSeenInMount
    }

    /** 首访引导卡：三步 + 直达页签；按钮只切页签，不改任何配置。 */
    function GuideCard({ t, onOpenTab, onClose }) {
      const steps = [['guide.step1'], ['guide.step2'], ['guide.step3']]
      const open = (key) => {
        markGuideSeen()
        onClose()
        if (onOpenTab) onOpenTab(key)
      }
      return h(Card, null,
        h('div', { style: css.cardTitle }, t('guide.title')),
        h('div', { style: css.stack }, steps.map(([key], index) => h('div', { key, style: css.guideStep },
          h('span', { style: css.guideNum }, String(index + 1)),
          h('span', { style: css.guideText }, t(key))))),
        h('div', { style: css.actions },
          h('button', { style: css.buttonPrimary, onClick: () => open('memory') }, t('guide.openMemory')),
          h('button', { style: css.button, onClick: () => open('rules') }, t('guide.openRules')),
          h('button', { style: css.button, onClick: () => { markGuideSeen(); onClose() } }, t('guide.dismiss'))))
    }

    function Overview(props) {
      const {
        t, locale, pollMs, version, identityKey,
        backendMode, backendUrl, backendStatus, switchLocal, onSwitchLocal, onOpenSettings, onOpenTab,
      } = props
      const visible = useVisible()
      const [stats, setStats] = useState(null)
      const [statsErr, setStatsErr] = useState(null)
      const [meta, setMeta] = useState({ identity: null, migration: null })
      const [recent, setRecent] = useState({ status: 'loading', items: [] })
      const [recalls, setRecalls] = useState({ status: 'loading', items: [] })
      const [reloadKey, setReloadKey] = useState(0)
      // 语义回填是显式动作：按钮手动入队一次，跑完刷新 /stats（不自动轮询、不自动烧算力）。
      const [backfill, setBackfill] = useState({ phase: 'idle', msg: '' })

      const runBackfill = async () => {
        setBackfill({ phase: 'busy', msg: '' })
        try {
          const body = await callJson('/embed/backfill', {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
          })
          const queued = Boolean(body && body.queued)
          const retried = Number(body && body.retried) || 0
          setBackfill({
            phase: 'done',
            msg: queued
              ? t('overview.backfillDone') + (retried > 0 ? ` · retry ${retried}` : '')
              : t('overview.backfillNone'),
          })
          setReloadKey((k) => k + 1)
        } catch (err) {
          setBackfill({ phase: 'error', msg: String((err && err.code) || t('health.offline')) })
        }
      }

      useEffect(() => {
        if (!visible) return undefined
        let alive = true
        const load = async () => {
          try {
            const body = await callJson('/stats')
            if (alive) {
              setStats((body && body.stats) || body)
              setMeta({
                identity: (body && body.identity) || null,
                migration: (body && body.migration) || null,
              })
              setStatsErr(null)
            }
          } catch (err) {
            if (alive) setStatsErr(err)
          }
          try {
            const body = await callJson(withIdentity('/recent?limit=3'))
            if (alive) setRecent({ status: 'ok', items: Array.isArray(body.items) ? body.items : [] })
          } catch (err) {
            if (alive) setRecent({ status: 'error', err, items: [] })
          }
          try {
            const body = await callJson(withIdentity('/recalls?limit=100'))
            if (alive) setRecalls({ status: 'ok', items: Array.isArray(body.items) ? body.items : [] })
          } catch (err) {
            if (alive) setRecalls({ status: 'error', err, items: [] })
          }
        }
        load()
        const every = Math.max(5000, Number(pollMs) || 60000)
        const timer = setInterval(load, every)
        return () => { alive = false; clearInterval(timer) }
      }, [visible, pollMs, version, reloadKey, identityKey])

      if (!stats && !statsErr) {
        return h(Card, null, h(StateBlock, { t, status: 'loading' }))
      }

      const s = stats || {}
      const totals = (s && s.totals) || s || {}
      const nodesTotal = pick(totals.nodes_total, s.nodes_total)
      const nodesActive = pick(totals.nodes_active, s.nodes_active)
      const edges = pick(totals.edges, s.edges)
      const schemaVersion = pick(s.schema_version, stats && stats.schema_version)
      const health = (s && s.health) || {}
      const jobsInfo = health.jobs && typeof health.jobs === 'object' ? health.jobs : null
      // 语义回填健康位：仅 embed 显式开启时 /stats 才返回 health.vector（关时为 null）。
      const vectorInfo = health.vector && typeof health.vector === 'object' ? health.vector : null
      // B3：语义查询连续失败（模型超时/端点坏）必须把"向量就绪"从绿转红，并附最后错误。
      const semanticQuery = vectorInfo && vectorInfo.semantic && vectorInfo.semantic.query
      const semanticFailures = semanticQuery ? Number(semanticQuery.consecutive_failures || 0) : 0
      let jobText = '—'
      if (jobsInfo) {
        const running = Number(jobsInfo.running || 0)
        const queued = Number(jobsInfo.queued || 0)
        const failed = Number(jobsInfo.failed || 0)
        // 队列积压必须可见（审计 P1-14）：只看 running 会把「排队 7 条、一条没跑」显示成空闲。
        jobText = running > 0
          ? t('health.running') + ' ' + running + '/' + (running + queued)
          : queued > 0
            ? t('health.queued') + ' ' + queued + (failed > 0 ? ' · ' + failed + ' !' : '')
            : t('health.idle') + (failed > 0 ? ' · ' + failed + ' !' : '')
      } else {
        const jobRaw = pick(s.active_job, s.jobs, totals.jobs)
        if (typeof jobRaw === 'number') jobText = fmtNum(jobRaw, locale)
        else if (jobRaw && typeof jobRaw === 'object' && jobRaw.state) {
          jobText = String(jobRaw.state) === 'running' ? t('health.running') : String(jobRaw.state)
        }
      }

      const today = recalls.status === 'ok' ? todayRecalls(recalls.items) : null
      const recallKpi = pick(totals.recalls_today, today && today.count)
      const injected = pick(totals.injected_chars_today, today && today.chars)
      const offline = Boolean(statsErr)
      const dbTone = offline ? 'error' : health.fts_aligned === false ? 'warn' : stats ? 'ok' : 'muted'

      // 观测块：后端契约 metrics{values,targets} / series[] / health.jobs.recent_failures；
      // 任何一段缺失都降级为「—」或空态，绝不在渲染里出现 NaN/undefined。
      const metrics = s.metrics && typeof s.metrics === 'object' ? s.metrics : null
      const metricValues = metrics && metrics.values && typeof metrics.values === 'object' ? metrics.values : null
      const metricTargets = metrics && metrics.targets && typeof metrics.targets === 'object' ? metrics.targets : null
      const metricValue = (name) => (metricValues ? metricValues[name] : undefined)
      const metricSub = (name) => {
        const state = targetState(name, metricValue(name), metricTargets ? metricTargets[name] : undefined)
        if (state === null) return null
        const goal = name === 'db_size_bytes' ? fmtBytes(metricTargets[name]) : fmtPercent(metricTargets[name], locale)
        return h('span', { style: state === 'met' ? css.ok : css.warn },
          t(state === 'met' ? 'overview.targetMet' : 'overview.targetMissed', { target: goal }))
      }
      const trendRows = trendPoints(s.series, dayKey())
      const failures = failureRows(jobsInfo, 5)

      // U1 记忆健康体检：只读 /stats.health.integrity，不在面板另算（数字必须单一来源）。
      const integrity = health.integrity && typeof health.integrity === 'object' ? health.integrity : null
      const hcNum = (key) => {
        const n = integrity ? Number(integrity[key]) : NaN
        return Number.isFinite(n) ? n : null
      }
      const hcValue = (n) => (n === null ? '—' : n === 0 ? t('health.ok') : fmtNum(n, locale))
      const hcTone = (n, bad = true) => (n === null ? 'muted' : n === 0 ? 'ok' : bad ? 'warn' : 'ok')
      const hcStyle = (tone) => (tone === 'ok' ? css.ok : tone === 'warn' ? css.warn : tone === 'error' ? css.error : css.tertiary)
      const ftsTone = health.fts_aligned === true ? 'ok' : health.fts_aligned === false ? 'error' : 'muted'
      const ftsText = health.fts_aligned === true ? t('health.ok')
        : health.fts_aligned === false ? t('overview.hcFtsMismatch') : '—'
      const hcRows = [
        {
          key: 'dup', label: t('overview.hcDuplicate'), n: hcNum('duplicate_active'),
          hint: t('overview.hcDuplicateHint'),
        },
        {
          key: 'mutex', label: t('overview.hcConflict'), n: hcNum('mutex_edges'),
          hint: t('overview.hcConflictHint'),
          action: onOpenTab ? h('button', { style: css.button, onClick: () => onOpenTab('writes') }, t('overview.hcGoReview')) : null,
        },
        {
          key: 'expired', label: t('overview.hcExpired'), n: hcNum('expired_active'),
          hint: t('overview.hcExpiredHint'),
        },
        {
          key: 'vector', label: t('overview.hcVector'),
          n: vectorInfo ? Number(vectorInfo.pending || 0) : null,
          off: !vectorInfo,
          hint: vectorInfo ? t('overview.hcVectorHint') : t('overview.hcVectorOff'),
          action: vectorInfo
            ? h('button', {
              style: backfill.phase === 'busy' ? css.buttonDisabled : css.button,
              disabled: backfill.phase === 'busy', onClick: runBackfill,
            }, backfill.phase === 'busy' ? t('overview.backfillBusy') : t('overview.backfill'))
            : null,
        },
        {
          key: 'failed', label: t('overview.hcFailed'),
          n: jobsInfo ? Number(jobsInfo.failed || 0) : null,
          hint: t('overview.hcFailedHint'),
        },
        {
          key: 'fts', label: t('overview.hcFts'), n: null, text: ftsText, tone: ftsTone,
          hint: t('overview.hcFtsHint', {
            rows: fmtNum(health.fts_rows, locale),
            bi: fmtNum(health.fts_bi_rows, locale),
            nodes: fmtNum(nodesTotal, locale),
          }),
        },
        {
          key: 'para', label: t('overview.hcParaphrase'), n: hcNum('paraphrase_suspect_pending'),
          hint: t('overview.hcParaphraseHint'),
          action: onOpenTab ? h('button', { style: css.button, onClick: () => onOpenTab('writes') }, t('overview.hcGoReview')) : null,
        },
      ]
      const healthCheckCard = h(Card, null,
        h(SectionTitle, null, t('overview.healthCheck')),
        h('div', { style: css.tertiary }, t('overview.healthCheckNote')),
        h('div', { style: css.stack }, hcRows.map((row) => {
          const tone = row.tone || (row.off ? 'muted' : hcTone(row.n))
          const value = row.text !== undefined ? row.text : (row.off ? t('overview.hcVectorOff') : hcValue(row.n))
          return h('div', {
            key: row.key,
            style: { ...css.row, justifyContent: 'flex-start', alignItems: 'center', flexWrap: 'wrap' },
          },
          h('span', { style: css.rowValue }, row.label),
          h('span', { style: hcStyle(tone) }, value),
          row.action,
          h('span', { style: css.tertiary }, row.hint))
        })),
        jobsInfo && failures.length > 0
          ? h('details', { style: css.stack },
            h('summary', { style: css.tertiary }, t('overview.hcFailuresShow', { n: fmtNum(failures.length, locale) })),
            h('div', { style: css.stack }, failures.map((row) => h('div', { key: row.key, style: css.failureRow },
              h('div', { style: css.failureHead },
                h('span', { style: css.failureKind }, row.kind),
                h('span', { style: css.muted }, fmtTime(row.at, locale))),
              row.errorShort ? h('div', { style: css.failureError, title: row.error }, row.errorShort) : null))))
          : null)

      // 后端状态：/version（页头同源）优先，缺值时回落到 /stats.outbox。
      const protoText = backendStatus && backendStatus.protocol === 'ok'
        ? t('header.protocolOk')
        : backendStatus && backendStatus.protocol === 'mismatch'
          ? t('header.protocolMismatch')
          : t('common.dash')
      // B8：outbox 读失败返回 error（不是全 0）；必须显式标红，不能显示成"一切正常"。
      const outboxBroken = Boolean((s.outbox && typeof s.outbox === 'object' && s.outbox.error)
        || (backendStatus && backendStatus.outbox && typeof backendStatus.outbox === 'object' && backendStatus.outbox.error))
      const statsOutbox = s.outbox && typeof s.outbox === 'object'
        ? (outboxBroken ? null : (Number(s.outbox.queued || 0) + Number(s.outbox.running || 0)))
        : s.outbox
      const outboxRaw = backendStatus && backendStatus.outbox !== null && backendStatus.outbox !== undefined
        ? (outboxBroken ? null : backendStatus.outbox)
        : statsOutbox
      const outboxText = outboxBroken
        ? t('health.outboxError')
        : outboxRaw === null || outboxRaw === undefined ? t('common.dash') : fmtNum(outboxRaw, locale)
      const modeText = (backendStatus && backendStatus.mode) || backendMode || t('common.dash')

      // 迁移只读视图：/stats.migration{migratedFrom,migratedAt,pending}。
      const migration = meta.migration
      const migrationKnown = Boolean(migration && (migration.pending || migration.migratedFrom || migration.migratedAt))
      const migrationPending = Boolean(migration && migration.pending)
      const identityView = meta.identity
      const offlineBackend = Boolean(backendMode && backendMode !== 'local' && !backendUrl)

      const recentRows = recent.items.map((item, index) => h('div', {
        key: index, style: css.row,
      },
      h('span', { style: css.muted }, fmtTime(item && item.ts, locale)),
      h('span', null, t('overview.hits', { n: fmtNum(item && item.hits, locale) })),
      h('span', null, fmtNum(item && item.chars, locale) + ' ' + t('recall.colChars').toLowerCase()),
      h('span', null, fmtNum(item && item.elapsed_ms, locale) + ' ms'),
      h('span', { style: item && item.injected ? css.ok : css.tertiary },
        item && item.injected ? t('overview.injectedBadge') : t('overview.notInjectedBadge'))))

      return h('div', { style: css.stack },
        guideVisible() ? h(GuideCard, {
          t, onOpenTab,
          onClose: () => { guideSeenInMount = true; setReloadKey((key) => key + 1) },
        }) : null,
        offline ? h(Card, null,
          h('div', { style: css.cardTitle }, t('overview.offlineTitle')),
          h('div', { style: css.note }, t('overview.offlineDesc')),
          h('div', { style: css.error }, errText(t, statsErr)),
          h('button', { style: css.button, onClick: () => setReloadKey((k) => k + 1) }, t('common.retry'))) : null,
        offlineBackend ? h(Card, null,
          h('div', { style: css.cardTitle }, t('overview.offlineBackendTitle')),
          h('div', { style: css.note }, t('overview.offlineBackendDesc')),
          switchLocal && switchLocal.status === 'ok'
            ? h('div', { style: css.ok }, t('overview.switchLocalDone'))
            : h('div', { style: css.inline },
              h('button', {
                style: switchLocal && switchLocal.status === 'saving' ? css.buttonDisabled : css.buttonPrimary,
                disabled: Boolean(switchLocal && switchLocal.status === 'saving'),
                onClick: onSwitchLocal,
              }, switchLocal && switchLocal.status === 'saving' ? t('common.saving') : t('overview.switchLocal'))),
          switchLocal && switchLocal.status === 'error'
            ? h('div', { style: css.error }, t('overview.switchLocalFailed') + ' — ' + errText(t, { code: switchLocal.code }))
            : null) : null,
        migrationKnown ? h(Card, null,
          h(SectionTitle, null, t('overview.migrationTitle')),
          migrationPending
            ? h('div', { style: css.warnBox }, t('overview.migrationPending') + ' — ' + t('overview.migrationPendingDesc'))
            : null,
          h('div', { style: css.metaGrid },
            h(Row, { k: t('overview.migrationFrom'), v: pick(migration && migration.migratedFrom) || '—' }),
            h(Row, { k: t('overview.migrationAt'), v: fmtTime(migration && migration.migratedAt, locale) })),
          migrationPending && onOpenSettings
            ? h('div', { style: css.inline },
              h('button', { style: css.buttonPrimary, onClick: onOpenSettings }, t('overview.openSettings')))
            : null) : null,
        h('div', { style: css.kpiGrid },
          h(Kpi, { label: t('overview.kpiNodes'), value: fmtNum(nodesTotal, locale) }),
          h(Kpi, { label: t('overview.kpiActive'), value: fmtNum(nodesActive, locale) }),
          h(Kpi, {
            label: t('overview.kpiRecalls'),
            value: fmtNum(recallKpi, locale),
            sub: injected !== null ? t('overview.injected', { n: fmtNum(injected, locale) }) : '—',
          }),
          h(Kpi, { label: t('overview.kpiEdges'), value: fmtNum(edges, locale) }),
          h(Kpi, {
            label: t('overview.kpiZeroInjection'),
            value: fmtPercent(metricValue('zero_injection_rate'), locale),
            sub: metricSub('zero_injection_rate'),
          }),
          h(Kpi, {
            label: t('overview.kpiAdoption'),
            value: fmtPercent(metricValue('adoption_rate'), locale),
            sub: metricSub('adoption_rate'),
          }),
          h(Kpi, {
            label: t('overview.kpiJobSuccess'),
            value: fmtPercent(metricValue('job_success_7d'), locale),
            sub: metricSub('job_success_7d'),
          }),
          h(Kpi, {
            label: t('overview.kpiDbSize'),
            value: fmtBytes(metricValue('db_size_bytes')),
            sub: metricSub('db_size_bytes'),
          })),
        h('div', { style: css.muted }, t('overview.scopeAll')),
        h(Card, null,
          h(SectionTitle, null, t('overview.trend')),
          h('div', { style: css.trendLegend },
            h('span', { style: css.legendItem },
              h('span', { style: css.legendDotBrand }),
              t('overview.trendInjected')),
            h('span', { style: css.legendItem },
              h('span', { style: css.legendDotWarn }),
              t('overview.trendZeroHit'))),
          trendRows.length === 0
            ? h('div', { style: css.tertiary }, t('overview.trendEmpty'))
            : h('div', { style: css.trendScroll },
              h('div', { style: css.trendList }, trendRows.map((row) => h('div', {
                key: row.key,
                style: css.trendRow,
                title: t('overview.trendTip', {
                  day: row.day || '—',
                  recalls: fmtNum(row.recalls, locale),
                  withHits: fmtNum(row.withHits, locale),
                  injected: fmtNum(row.injected, locale),
                  adopted: fmtNum(row.adopted, locale),
                  zeroHit: fmtNum(row.zeroHit, locale),
                }),
              },
              h('div', { style: css.trendDay },
                h('span', null, row.label),
                row.isToday ? h('span', { style: css.trendToday }, t('overview.trendToday')) : null),
              h('div', { style: css.trendBars },
                h('div', { style: css.trendBarLine },
                  h('span', { style: css.barTrack },
                    h('span', { style: { ...css.barFillBrand, width: barPercent(row.injectRatio) } })),
                  h('span', { style: css.trendPct }, fmtPercent(row.injectRatio, locale))),
                h('div', { style: css.trendBarLine },
                  h('span', { style: css.barTrack },
                    h('span', { style: { ...css.barFillWarn, width: barPercent(row.zeroRatio) } })),
                  h('span', { style: css.trendPct }, fmtPercent(row.zeroRatio, locale))))))))),
        h(Card, null,
          h(SectionTitle, null, t('overview.health')),
          h('div', { style: css.healthRow },
            h(HealthPill, { label: t('health.db'), value: offline ? t('health.offline') : stats ? t('health.ok') : '—', tone: dbTone }),
            h(HealthPill, { label: t('health.backend'), value: modeText, tone: modeText === '—' ? 'muted' : 'ok' }),
            h(HealthPill, {
              label: t('health.protocol'), value: protoText,
              tone: !backendStatus || backendStatus.protocol === null ? 'muted'
                : backendStatus.protocol === 'ok' ? 'ok' : 'error',
            }),
            h(HealthPill, { label: t('health.outbox'), value: outboxText, tone: outboxBroken ? 'error' : outboxText === '—' ? 'muted' : 'warn' }),
            h(HealthPill, { label: t('health.migration'), value: schemaVersion !== null ? 'v' + String(schemaVersion) : '—', tone: schemaVersion !== null ? 'ok' : 'muted' }),
            h(HealthPill, { label: t('health.job'), value: jobText, tone: jobText === '—' ? 'muted' : 'warn' }),
            vectorInfo
              ? h(HealthPill, {
                label: t('health.vector'),
                value: semanticFailures > 0
                  ? t('health.semanticFail') + ' ' + semanticFailures
                  : vectorInfo.pending > 0 ? t('health.pending') + ' ' + vectorInfo.pending : t('health.ok'),
                tone: semanticFailures > 0 ? 'error' : vectorInfo.pending > 0 || vectorInfo.failed > 0 ? 'warn' : 'ok',
              })
              : null),
          vectorInfo
            ? h('div', { style: css.tertiary },
              semanticFailures > 0 && semanticQuery && semanticQuery.last_error
                ? h('div', { style: css.warn }, t('health.semanticFailHint', { code: String(semanticQuery.last_error) }))
                : null,
              h('button', {
                style: css.button, onClick: runBackfill, disabled: backfill.phase === 'busy',
              }, backfill.phase === 'busy' ? t('overview.backfillBusy') : t('overview.backfill')),
              backfill.msg ? h('span', null, ' · ' + backfill.msg) : null)
            : null,
          identityView
            ? h('div', { style: css.tertiary },
              t('header.identity') + ': '
              + [identityView.workspace, identityView.userId, identityView.roleId].filter(Boolean).join(' · '),
              // B11：最近一次身份跳过原因（无 cwd / 宿主未落定）必须可读，而不是只显示"没有召回"。
              identityView.lastSkip && identityView.lastSkip.reason
                ? h('div', { style: css.warn },
                  t('overview.identitySkip') + ': ' + String(identityView.lastSkip.reason)
                  + (identityView.lastSkip.at ? ' · ' + fmtTime(identityView.lastSkip.at, locale) : ''))
                : null)
            : null,
          h('div', { style: css.tertiary }, t('overview.refreshed', { time: fmtTime(Date.now(), locale) }))),
        healthCheckCard,
        h(WrapCard, { t, locale, pollMs, version, visible }),
        jobsInfo ? h(Card, null,
          h(SectionTitle, null, t('overview.failures')),
          failures.length === 0
            ? h('div', { style: css.tertiary }, t('overview.failuresEmpty'))
            : h('div', { style: css.stack }, failures.map((row) => h('div', { key: row.key, style: css.failureRow },
              h('div', { style: css.failureHead },
                h('span', { style: css.failureKind }, row.kind),
                row.state ? h('span', { style: css.tertiary }, row.state) : null,
                h('span', { style: css.tertiary }, t('overview.failureAttempts', { n: fmtNum(row.attempts, locale) })),
                h('span', { style: css.muted }, fmtTime(row.at, locale))),
              row.errorShort ? h('div', { style: css.failureError, title: row.error }, row.errorShort) : null)))) : null,
        h(Card, null,
          h(SectionTitle, null, t('overview.recent')),
          recent.status === 'loading' ? h('div', { style: css.muted }, t('state.loading'))
            : recent.status === 'error' ? h('div', { style: css.error }, errText(t, recent.err))
              : recent.items.length === 0 ? h('div', { style: css.tertiary }, t('overview.recentEmpty'))
                : h('div', { style: css.stack }, recentRows)),
        recalls.status === 'error' ? h('div', { style: css.tertiary }, t('overview.kpiRecalls') + ': ' + errText(t, recalls.err)) : null)
    }

    // ----------------------------------------------------------------- memory

