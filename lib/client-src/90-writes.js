    function WritesTab(props) {
      const { t, locale, version, onOpenNode } = props
      const [candidates, setCandidates] = useState({ status: 'loading', items: [] })
      const [writes, setWrites] = useState({ status: 'loading', items: [] })
      const [edges, setEdges] = useState({ status: 'loading', data: null })
      const [evolution, setEvolution] = useState({ status: 'loading', items: [] })
      const [conflicts, setConflicts] = useState({ status: 'loading', data: null })
      const [review, setReview] = useState({
        status: 'idle', id: null, code: '', openId: null, action: 'accept', reason: '', rewrite: '',
        source: null,
      })
      const [notice, setNotice] = useState({ kind: '', code: '' })
      const [onlyWrap, setOnlyWrap] = useState(false)
      const [reloadTick, setReloadTick] = useState(0)

      useEffect(() => {
        let alive = true
        // 候选只查 action=CANDIDATE（宿主支持服务端过滤），不再前端过滤最近 50 条。
        setCandidates((prev) => ({ ...prev, status: 'loading' }))
        callJson(withIdentity('/writes?action=CANDIDATE&limit=100')).then((body) => {
          if (alive) setCandidates({ status: 'ok', items: Array.isArray(body.items) ? body.items : [] })
        }).catch((err) => {
          if (alive) setCandidates({ status: 'error', items: [], err })
        })
        setWrites((prev) => ({ ...prev, status: 'loading' }))
        callJson(withIdentity('/writes?limit=50')).then((body) => {
          if (alive) setWrites({ status: 'ok', items: Array.isArray(body.items) ? body.items : [] })
        }).catch((err) => {
          if (alive) setWrites({ status: 'error', items: [], err })
        })
        setEdges((prev) => ({ ...prev, status: 'loading' }))
        callJson(withIdentity('/edges')).then((body) => {
          if (alive) setEdges({ status: 'ok', data: body })
        }).catch((err) => {
          if (alive) setEdges({ status: 'error', data: null, err })
        })
        setEvolution((prev) => ({ ...prev, status: 'loading' }))
        callJson(withIdentity('/evolution?limit=10')).then((body) => {
          if (alive) setEvolution({ status: 'ok', items: Array.isArray(body.items) ? body.items : [] })
        }).catch((err) => {
          if (alive) setEvolution({ status: 'error', items: [], err })
        })
        // U2：冲突/取代只读视图；失败只影响本卡，不拖垮候选/审计。
        setConflicts((prev) => ({ ...prev, status: 'loading' }))
        callJson(withIdentity('/conflicts?limit=50')).then((body) => {
          if (alive) setConflicts({ status: 'ok', data: body })
        }).catch((err) => {
          if (alive) setConflicts({ status: 'error', data: null, err })
        })
        return () => { alive = false }
      }, [version, reloadTick])

      const openReview = (item, action) => {
        setNotice({ kind: '', code: '' })
        setReview({
          status: 'idle', id: item && item.id, code: '',
          openId: item && item.id, action,
          reason: '',
          rewrite: action === 'accept' ? String((item && item.after_text) || '') : '',
          // 冲突卡进来的候选可能不在 /writes?limit=100 页里：留一份来源兜底，否则审阅弹层变空。
          source: item || null,
        })
      }

      const closeReview = () => setReview({
        status: 'idle', id: null, code: '', openId: null, action: 'accept', reason: '', rewrite: '',
        source: null,
      })

      // 审核弹层：Esc 关闭（保存中不打断），与面板其他抽屉一致。
      useEffect(() => {
        if (review.openId === null || review.openId === undefined) return undefined
        if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return undefined
        const onKeyDown = (event) => {
          if (event && event.key === 'Escape' && review.status !== 'saving') closeReview()
        }
        document.addEventListener('keydown', onKeyDown)
        return () => document.removeEventListener('keydown', onKeyDown)
      }, [review.openId, review.status])

      // 审核成功提示自动收起；测试双件没有 document，不挂定时器避免拖住进程。
      useEffect(() => {
        if (notice.kind !== 'ok') return undefined
        if (typeof document === 'undefined') return undefined
        const timer = setTimeout(() => setNotice({ kind: '', code: '' }), 4000)
        return () => clearTimeout(timer)
      }, [notice])

      // 审核提交：reject 带理由；accept 可带改写正文（接受后用 PATCH 落到节点上，留审计）。
      const submitReview = async () => {
        const id = review.openId
        if (id === null || id === undefined) return
        const action = review.action === 'reject' ? 'reject' : 'accept'
        setReview((prev) => ({ ...prev, status: 'saving', id, code: '' }))
        try {
          const body = await callJson('/write/review', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id, decision: action, reason: String(review.reason || '').slice(0, 200), identity: identityFields() }),
          })
          const candidate = candidates.items.find((item) => item && item.id === id) || review.source
          const original = String((candidate && candidate.after_text) || '')
          const rewritten = String(review.rewrite || '').trim()
          const nodeId = body && body.id !== undefined && body.id !== null ? body.id : null
          if (action === 'accept' && nodeId !== null && rewritten && rewritten !== original) {
            if (rewritten.length > 500) throw Object.assign(new Error('text_too_long'), { code: 'text_too_long' })
            await callJson('/nodes/' + encodeURIComponent(nodeId), {
              method: 'PATCH',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ patch: { text: rewritten }, ...(identityFields() || {}) }),
            })
          }
          // 成功即收起弹层并在视口内给回执；失败留在弹层里显示原因，不能只在屏外出现。
          setReview({ status: 'idle', id: null, code: '', openId: null, action: 'accept', reason: '', rewrite: '', source: null })
          setNotice({ kind: 'ok', code: '' })
          setReloadTick((x) => x + 1)
        } catch (err) {
          setReview((prev) => ({ ...prev, status: 'error', id, code: (err && err.code) || 'unknown_error' }))
        }
      }

      const wrapCandidates = candidates.items.filter((item) => item && item.origin === 'session-wrap')
      const visibleCandidates = onlyWrap ? wrapCandidates : candidates.items
      let pendingBody = null
      if (candidates.status === 'loading') pendingBody = h(StateBlock, { t, status: 'loading' })
      else if (candidates.status === 'error') pendingBody = h(StateBlock, { t, status: 'error', err: candidates.err })
      else if (visibleCandidates.length === 0) {
        pendingBody = h(StateBlock, {
          t, status: 'empty',
          empty: onlyWrap && candidates.items.length > 0 ? t('writes.pendingNoWrap') : t('writes.pendingEmpty'),
        })
      } else {
        pendingBody = h('div', { style: { overflowX: 'auto', overflowY: 'clip', scrollbarWidth: 'thin', scrollbarColor: 'var(--dsw-alias-border-l1) transparent' } },
          h('table', { style: css.table },
            h('thead', null, h('tr', null,
              h('th', { style: css.th }, t('writes.colTime')),
              h('th', { style: css.th }, t('writes.colText')),
              h('th', { style: css.th }, t('writes.colReason')))),
            h('tbody', null, visibleCandidates.map((item, index) => h('tr', { key: (item && item.id) || index },
              h('td', { style: css.td }, fmtTime(item && item.ts, locale)),
              h('td', { style: css.td },
                item && item.origin === 'session-wrap'
                  ? h('span', { style: css.badgeChip }, t('writes.originSessionWrap')) : null,
                String((item && item.after_text) || '—').slice(0, 140)),
              h('td', { style: css.td },
                h('div', { style: css.inline },
                  h('button', {
                    style: review.status === 'saving' && review.id === item.id ? css.buttonDisabled : css.buttonPrimary,
                    disabled: review.status === 'saving',
                    onClick: () => openReview(item, 'accept'),
                  }, t('writes.accept')),
                  h('button', {
                    style: review.status === 'saving' && review.id === item.id ? css.buttonDisabled : css.button,
                    disabled: review.status === 'saving',
                    onClick: () => openReview(item, 'reject'),
                  }, t('writes.reject')))))))))
      }

      // U2 冲突与取代：只读渲染 + 复用既有审阅（openReview）；查看动作跨页签直达详情。
      const cData = conflicts.status === 'ok' && conflicts.data ? conflicts.data : null
      const cItems = cData && cData.items && typeof cData.items === 'object' ? cData.items : {}
      const cCounts = cData && cData.counts && typeof cData.counts === 'object' ? cData.counts : {}
      const cTrunc = cData && cData.truncated && typeof cData.truncated === 'object' ? cData.truncated : {}
      const conflictCount = Number(cCounts.mutex || 0) + Number(cCounts.paraphrase || 0) + Number(cCounts.supersede || 0)
      const viewButton = (label, id) => (typeof onOpenNode === 'function' && id
        ? h('button', { style: css.button, onClick: () => onOpenNode(id) }, label)
        : null)
      const conflictGroup = (key, label, count, rows, renderRow) => {
        if (Number(count || 0) <= 0) return null
        return h('div', { key, style: css.stack },
          h('div', { style: css.tertiary }, label + ' · ' + fmtNum(count, locale) + (cTrunc[key] ? ' +' : '')),
          (Array.isArray(rows) ? rows : []).map(renderRow))
      }
      let conflictsBody = null
      if (conflicts.status === 'loading') conflictsBody = h('div', { style: css.muted }, t('state.loading'))
      else if (conflicts.status === 'error') {
        conflictsBody = h('div', { style: css.error },
          errText(t, conflicts.err),
          h('button', { style: css.button, onClick: () => setReloadTick((x) => x + 1) }, t('common.retry')))
      } else if (!cData || conflictCount === 0) {
        conflictsBody = h(StateBlock, { t, status: 'empty', empty: t('conflicts.empty') })
      } else {
        conflictsBody = h('div', { style: css.stack },
          conflictGroup('mutex', t('conflicts.mutex'), cCounts.mutex, cItems.mutex, (row) => h('div', {
            key: 'conf-mutex-' + String(row && row.id), style: { ...css.row, alignItems: 'flex-start' },
          },
          h('div', { style: css.stack },
            h('span', { style: css.cellText }, String((row && row.from && row.from.text) || '').slice(0, 160)),
            h('span', { style: css.tertiary }, '⇄ ' + String((row && row.to && row.to.text) || '').slice(0, 160)),
            h('span', { style: css.tertiary }, t('conflicts.conf', { n: fmtScore(row && row.conf, locale) }))),
          h('div', { style: css.inline },
            viewButton(t('conflicts.viewA'), row && row.from && row.from.id),
            viewButton(t('conflicts.viewB'), row && row.to && row.to.id)))),
          conflictGroup('paraphrase', t('conflicts.paraphrase'), cCounts.paraphrase, cItems.paraphrase, (row) => h('div', {
            key: 'conf-para-' + String(row && row.id), style: { ...css.row, alignItems: 'flex-start' },
          },
          h('div', { style: css.stack },
            h('span', { style: css.cellText }, String((row && row.after_text) || '').slice(0, 160)),
            h('span', { style: css.tertiary }, String((row && row.reason) || ''))),
          h('div', { style: css.inline },
            h('button', {
              style: review.status === 'saving' ? css.buttonDisabled : css.buttonPrimary,
              disabled: review.status === 'saving',
              onClick: () => openReview({ id: row && row.id, after_text: row && row.after_text }, 'accept'),
            }, t('conflicts.review')),
            viewButton(t('conflicts.viewNode'), row && row.node_id)))),
          conflictGroup('supersede', t('conflicts.supersede'), cCounts.supersede, cItems.supersede, (row) => h('div', {
            key: 'conf-sup-' + String(row && row.id), style: { ...css.row, alignItems: 'flex-start' },
          },
          h('div', { style: css.stack },
            h('span', { style: css.tertiary }, t('conflicts.old')),
            h('span', { style: css.cellText }, String((row && row.from && row.from.text) || '').slice(0, 160)),
            h('span', { style: css.tertiary }, '→ ' + t('conflicts.new')),
            h('span', { style: css.cellText }, String((row && row.to && row.to.text) || '').slice(0, 160))),
          h('div', { style: css.inline },
            viewButton(t('conflicts.viewOld'), row && row.from && row.from.id),
            viewButton(t('conflicts.viewNew'), row && row.to && row.to.id)))),
          Object.keys(cTrunc).some((key) => cTrunc[key])
            ? h('div', { style: css.tertiary }, t('conflicts.truncated', { n: fmtNum(50, locale) })) : null)
      }
      const conflictsCard = h(Card, null,
        h(SectionTitle, null, t('conflicts.title')),
        h(Note, null, t('conflicts.note')),
        conflictsBody)

      const pendingCard = h(Card, null,
        h(SectionTitle, null, t('writes.pendingTitle')),
        h(Note, null, t('writes.pendingNote')),
        h('div', { style: css.inline },
          h('button', {
            style: onlyWrap ? css.buttonPrimary : css.button,
            onClick: () => setOnlyWrap((value) => !value),
          }, t('writes.filterWrap', { n: wrapCandidates.length }))),
        pendingBody)

      // 审核表单是定高层：候选列表可能上百行，若留在原地渲染，点「接受/去审阅」后弹层出现在
      // 视口之外，看起来就是没反应；失败原因也会落在屏外。固定遮罩让入口与回执都可见。
      const openCandidate = review.openId === null || review.openId === undefined
        ? null
        : (candidates.items.find((item) => item && item.id === review.openId) || review.source)
      const reviewModal = openCandidate
        ? h('div', { style: css.reviewMask, onClick: review.status === 'saving' ? undefined : closeReview },
          h('aside', {
            style: css.reviewPanel,
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': t('writes.reviewFormTitle'),
            tabIndex: -1,
            autoFocus: true,
            onClick: (e) => e.stopPropagation(),
            onKeyDown: (event) => trapDialogFocus(event),
          },
          h('div', { style: css.inline },
            h('div', { style: { flex: 1, fontSize: '14px', fontWeight: 600 } }, t('writes.reviewFormTitle')),
            h('button', {
              style: css.button,
              disabled: review.status === 'saving',
              onClick: closeReview,
            }, t('common.close'))),
          h('div', { style: { ...css.muted, whiteSpace: 'pre-wrap', wordBreak: 'break-word' } },
            String(openCandidate.after_text || '—').slice(0, 500)),
          h('label', { style: css.field },
            h('span', { style: css.fieldLabel }, t('writes.rewrite')),
            h('textarea', {
              style: css.textarea, rows: 5, value: review.rewrite,
              disabled: review.action !== 'accept',
              onChange: (e) => setReview((prev) => ({ ...prev, rewrite: e.target.value })),
            })),
          h('div', { style: css.tertiary }, t('writes.rewriteHint')),
          h('label', { style: css.field },
            h('span', { style: css.fieldLabel }, t('writes.rejectReason')),
            h('input', {
              style: css.input, value: review.reason,
              onChange: (e) => setReview((prev) => ({ ...prev, reason: e.target.value })),
            })),
          review.status === 'error'
            ? h('div', { style: css.error, role: 'alert' },
              t('writes.reviewFailed') + ' — ' + errText(t, { code: review.code }))
            : null,
          h('div', { style: css.inline },
            h('button', {
              style: review.status === 'saving' ? css.buttonDisabled : (review.action === 'reject' ? css.buttonWarn : css.buttonPrimary),
              disabled: review.status === 'saving', onClick: submitReview,
            }, review.status === 'saving' ? t('common.saving') : t('writes.confirmReview')),
            h('button', {
              style: css.button,
              disabled: review.status === 'saving',
              onClick: closeReview,
            }, t('common.cancel')))))
        : null

      let body = null
      if (writes.status === 'loading') body = h(StateBlock, { t, status: 'loading' })
      else if (writes.status === 'error') body = h(StateBlock, { t, status: 'error', err: writes.err })
      else if (writes.items.length === 0) body = h(StateBlock, { t, status: 'empty', empty: t('writes.empty') })
      else {
        body = h('div', { style: { overflowX: 'auto', overflowY: 'clip', scrollbarWidth: 'thin', scrollbarColor: 'var(--dsw-alias-border-l1) transparent' } },
          h('table', { style: css.table },
            h('thead', null, h('tr', null,
              h('th', { style: css.th }, t('writes.colTime')),
              h('th', { style: css.th }, t('writes.colAction')),
              h('th', { style: css.th }, t('writes.colNode')),
              h('th', { style: css.th }, t('writes.colReason')))),
            h('tbody', null, writes.items.map((item, index) => h('tr', { key: (item && item.id) || index },
              h('td', { style: css.td }, fmtTime(item && item.ts, locale)),
              h('td', { style: css.td }, actionLabel(t, item && item.action)),
              h('td', { style: css.td }, String((item && item.node_id) || '—').slice(0, 32)),
              h('td', { style: css.td }, String((item && item.reason) || '—').slice(0, 120)))))))
      }

      const edgeStats = edges.status === 'ok' ? edges.data : null
      const byType = edgeStats && Array.isArray(edgeStats.by_type) ? edgeStats.by_type : []
      let edgesBody = null
      if (edges.status === 'loading') edgesBody = h(StateBlock, { t, status: 'loading' })
      else if (edges.status === 'error') edgesBody = h(StateBlock, { t, status: 'error', err: edges.err })
      else if (byType.length === 0) edgesBody = h(StateBlock, { t, status: 'empty', empty: t('writes.edgesEmpty') })
      else {
        edgesBody = h('div', { style: { overflowX: 'auto', overflowY: 'clip', scrollbarWidth: 'thin', scrollbarColor: 'var(--dsw-alias-border-l1) transparent' } },
          h('table', { style: css.table },
            h('thead', null, h('tr', null,
              h('th', { style: css.th }, t('writes.colType')),
              h('th', { style: css.th }, t('writes.colCount')))),
            h('tbody', null, byType.map((row, index) => h('tr', { key: (row && row.etype) || index },
              h('td', { style: css.td }, String((row && row.etype) || '—')),
              h('td', { style: css.td }, fmtNum(row && row.n, locale)))))))
      }
      const edgesCard = h(Card, null,
        h(SectionTitle, null, t('writes.edgesTitle')),
        h('div', { style: css.tertiary }, t('common.total', { total: fmtNum(edgeStats ? edgeStats.edges : null, locale) })),
        edgesBody)

      let evolutionBody = null
      if (evolution.status === 'loading') evolutionBody = h(StateBlock, { t, status: 'loading' })
      else if (evolution.status === 'error') evolutionBody = h(StateBlock, { t, status: 'error', err: evolution.err })
      else if (evolution.items.length === 0) evolutionBody = h(StateBlock, { t, status: 'empty', empty: t('writes.evolutionEmpty') })
      else {
        evolutionBody = h('div', { style: css.stack }, evolution.items.slice(0, 10).map((item, index) => h('div', {
          key: (item && item.id) || index, style: css.row,
        },
        h('span', { style: css.muted }, fmtTime(item && item.ts, locale)),
        h('span', { style: css.rowValue },
          shortId(item && item.from_id) + ' → ' + shortId(item && item.to_id)
          + (item && item.field ? ' · ' + String(item.field) : '')),
        item && (item.old_value !== undefined || item.new_value !== undefined)
          ? h('div', { style: css.tertiary },
            t('writes.oldValue') + ': ' + String(item.old_value ?? '—').slice(0, 80)
            + ' · ' + t('writes.newValue') + ': ' + String(item.new_value ?? '—').slice(0, 80))
          : null)))
      }
      const evolutionCard = h(Card, null,
        h(SectionTitle, null, t('writes.evolutionTitle')),
        evolutionBody)

      return h('div', { style: css.stack },
        h('div', { style: css.kpiGrid },
          h(Kpi, { label: t('writes.edges'), value: edgeStats ? fmtNum(edgeStats.edges, locale) : '—' }),
          h(Kpi, { label: t('writes.recentCount'), value: fmtNum(writes.status === 'ok' ? writes.items.length : null, locale) })),
        conflictsCard,
        pendingCard,
        h(Card, null,
          h(SectionTitle, null, t('writes.recent')),
          h(Note, null, t('writes.note')),
          body),
        edgesCard,
        evolutionCard,
        reviewModal,
        notice.kind === 'ok'
          ? h('div', { style: css.toast, role: 'status' }, t('writes.reviewDone')) : null)
    }

    // --------------------------------------------------------------- settings

    // >>> settings:contract
    // 设置项单一元数据表：默认值 / 生效方式 / 徽标 / 依赖。UI 与 client 契约测试共用。
    // effect: instant=即时，reload=重挂，daily=每日；badge: general/local/needsConfig。
    // 默认值以 src/host/config.js 的 `.default(...)` 为基线；effect 以 `.volatile()` 为准，
    // 例外：privacy.retentionDays 由每日 job 消费（daily），panel.tab 保存后由面板立即切换。
    /** 设置分组顺序：召回→写入→身份→规则→接入→同步→反思→巩固→隐私→边界→面板→高级→未启用能力。 */
