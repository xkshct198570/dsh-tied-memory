    // ------------------------------------------------------- settings fields
    //
    // 字段 spec 是设置页的唯一真源：渲染（控件/标签/说明/边界）、范围校验、搜索索引、脏标记、
    // 恢复默认全部读这里。为什么不再按字段手写 builder 调用：
    //   1) 旧写法把「label/desc 文案、min/max、默认值、依赖」散在三处（builder 调用 / configIssue /
    //      SETTINGS_META），同一个事实要改三遍，漏一处就出现「控件能填 999 但校验范围 20」；
    //   2) 搜索和「恢复默认」都需要 id→(label,path,bounds) 的表，靠在渲染时反查 DOM 不可靠；
    //   3) 96 个字段 × 重复调用让 95-settings-02.js 涨到 730 行，越过铁律 23 的单文件预算。
    // 约束：本文件的字段契约被 test/client/settings-fields-snapshot.test.mjs 逐项锁死（重构前快照）。
    //
    // spec 字段说明：
    //   id       控件 DOM id（=`wm-<group>-<leaf>`，嵌套叶子用 `-` 连接，历史契约，勿改）
    //   path     配置叶子路径（数组；wrap.ingest.* 与 maintenance.suppressWindows 是嵌套/跨组）
    //   kind     switch|num|text|select|area
    //   min/max  控件边界（渲染用）；bounds=[min,max] 才是保存前范围校验（旧 configIssue 的 34 条）
    //   descKey  说明文案键；noteKey 备注文案键；note(draft) 返回动态备注键（key 而非文案）
    //   options  选项名（见 SETTINGS_OPTIONS 解析器），label 由解析器给（t 或原值）
    //   disabledWhen  依赖禁用条件（满足时控件置灰，如 identity.userId 在 mode=auto 时）
    //   danger   红框危险项；reset 不适用（恢复默认对危险项同用 SETTINGS_META.def）

    /** 选项名 → 解析器在 95-settings-03 的 renderOptions（spec 只存名字，保持纯数据）。 */
    const SETTINGS_FIELDS = Object.freeze({
      recall: Object.freeze([
        { id: 'wm-recall-enabled', path: ['recall', 'enabled'], kind: 'switch', labelKey: 'settings.recallEnabled', descKey: 'settings.recallEnabledDesc' },
        { id: 'wm-recall-maxHits', path: ['recall', 'maxHits'], kind: 'num', labelKey: 'settings.maxHits', descKey: 'settings.maxHitsDesc', min: 0, max: 20, bounds: [0, 20] },
        { id: 'wm-recall-charBudget', path: ['recall', 'charBudget'], kind: 'num', labelKey: 'settings.charBudget', descKey: 'settings.charBudgetDesc', min: 0, max: 8000, bounds: [0, 8000] },
        { id: 'wm-recall-intentBudget', path: ['recall', 'intentBudget'], kind: 'switch', labelKey: 'settings.intentBudget', descKey: 'settings.intentBudgetDesc' },
        { id: 'wm-recall-minRel', path: ['recall', 'minRel'], kind: 'num', labelKey: 'settings.minRel', descKey: 'settings.minRelDesc', min: 0, max: 1, step: 0.01, bounds: [0, 1] },
        { id: 'wm-recall-timeoutMs', path: ['recall', 'timeoutMs'], kind: 'num', labelKey: 'settings.recallTimeout', descKey: 'settings.recallTimeoutDesc', min: 100, max: 10000, bounds: [100, 10000] },
        { id: 'wm-recall-injectLevels', path: ['recall', 'injectLevels'], kind: 'text', labelKey: 'settings.injectLevels', descKey: 'settings.injectLevelsDesc', enumList: ['core', 'important', 'normal'], listSeparator: ',' },
        { id: 'wm-recall-showSources', path: ['recall', 'showSources'], kind: 'switch', labelKey: 'settings.showSources', descKey: 'settings.showSourcesDesc' },
      ]),
      embed: Object.freeze([
        { id: 'wm-embed-enabled', path: ['embed', 'enabled'], kind: 'switch', labelKey: 'settings.embedEnabled', descKey: 'settings.embedEnabledDesc' },
        { id: 'wm-embed-endpoint', path: ['embed', 'endpoint'], kind: 'text', labelKey: 'settings.embedEndpoint', descKey: 'settings.embedEndpointDesc', placeholder: 'http://172.28.64.1:11434/api/embed' },
        { id: 'wm-embed-model', path: ['embed', 'model'], kind: 'text', labelKey: 'settings.embedModel', descKey: 'settings.embedModelDesc', placeholder: 'nomic-embed-text' },
        { id: 'wm-embed-batch', path: ['embed', 'batch'], kind: 'num', labelKey: 'settings.embedBatch', descKey: 'settings.embedBatchDesc', min: 1, max: 128, bounds: [1, 128] },
        { id: 'wm-embed-timeoutMs', path: ['embed', 'timeoutMs'], kind: 'num', labelKey: 'settings.embedTimeout', descKey: 'settings.embedTimeoutDesc', min: 200, max: 60000, bounds: [200, 60000] },
        { id: 'wm-embed-queryTimeoutMs', path: ['embed', 'queryTimeoutMs'], kind: 'num', labelKey: 'settings.embedQueryTimeout', descKey: 'settings.embedQueryTimeoutDesc', min: 100, max: 60000, bounds: [100, 60000] },
        { id: 'wm-embed-keepAlive', path: ['embed', 'keepAlive'], kind: 'text', labelKey: 'settings.embedKeepAlive', descKey: 'settings.embedKeepAliveDesc', placeholder: '30m' },
        { id: 'wm-embed-warmMinutes', path: ['embed', 'warmMinutes'], kind: 'num', labelKey: 'settings.embedWarmMinutes', descKey: 'settings.embedWarmMinutesDesc', min: 0, max: 60 },
        { id: 'wm-embed-minCos', path: ['embed', 'minCos'], kind: 'num', labelKey: 'settings.embedMinCos', descKey: 'settings.embedMinCosDesc', min: 0, max: 1, step: 0.01, bounds: [0, 1] },
        { id: 'wm-embed-backfillBatches', path: ['embed', 'backfillBatches'], kind: 'num', labelKey: 'settings.embedBackfillBatches', descKey: 'settings.embedBackfillBatchesDesc', min: 1, max: 64, bounds: [1, 64] },
      ]),
      write: Object.freeze([
        { id: 'wm-write-enabled', path: ['write', 'enabled'], kind: 'switch', labelKey: 'settings.writeEnabled', descKey: 'settings.writeEnabledDesc' },
        { id: 'wm-write-reviewMode', path: ['write', 'reviewMode'], kind: 'select', labelKey: 'settings.reviewMode', descKey: 'settings.reviewModeDesc', options: 'reviewMode' },
        { id: 'wm-write-maxChars', path: ['write', 'maxChars'], kind: 'num', labelKey: 'settings.maxChars', descKey: 'settings.maxCharsDesc', min: 20, max: 500, bounds: [20, 500] },
        { id: 'wm-write-dailyCap', path: ['write', 'dailyCap'], kind: 'num', labelKey: 'settings.dailyCap', descKey: 'settings.dailyCapDesc', min: 1, max: 2000, bounds: [1, 2000] },
        { id: 'wm-write-searchFeed', path: ['write', 'searchFeed'], kind: 'switch', labelKey: 'settings.searchFeed', descKey: 'settings.searchFeedDesc' },
        { id: 'wm-write-searchTtlHours', path: ['write', 'searchTtlHours'], kind: 'num', labelKey: 'settings.searchTtlHours', descKey: 'settings.searchTtlHoursDesc', min: 1, max: 720, bounds: [1, 720] },
        { id: 'wm-write-judge', path: ['write', 'judge'], kind: 'select', labelKey: 'settings.judge', descKey: 'settings.judgeDesc', options: 'judge' },
        { id: 'wm-write-ignorePatterns', path: ['write', 'ignorePatterns'], kind: 'area', labelKey: 'settings.ignorePatterns', descKey: 'settings.ignorePatternsDesc', listSeparator: '\n' },
        { id: 'wm-write-model', path: ['write', 'model'], kind: 'text', labelKey: 'settings.writeModel', descKey: 'settings.writeModelDesc' },
      ]),
      tools: Object.freeze([
        { id: 'wm-tools-enabled', path: ['tools', 'enabled'], kind: 'switch', labelKey: 'settings.toolsEnabled', descKey: 'settings.toolsEnabledDesc' },
        { id: 'wm-tools-maxWritesPerTurn', path: ['tools', 'maxWritesPerTurn'], kind: 'num', labelKey: 'settings.toolsMaxWritesPerTurn', descKey: 'settings.toolsMaxWritesPerTurnDesc', min: 1, max: 50 },
      ]),
      identity: Object.freeze([
        { id: 'wm-identity-mode', path: ['identity', 'mode'], kind: 'select', labelKey: 'settings.identityMode', descKey: 'settings.identityModeDesc', options: 'identityMode' },
        {
          id: 'wm-identity-userId', path: ['identity', 'userId'], kind: 'text', labelKey: 'settings.identityUserId',
          disabledWhen: { path: ['identity', 'mode'], equals: 'auto' },
          note: (draft) => (draft.identity.mode === 'auto' ? 'settings.identityAutoNote' : 'settings.identityFixedNote'),
        },
        { id: 'wm-identity-roleId', path: ['identity', 'roleId'], kind: 'text', labelKey: 'settings.identityRoleId', descKey: 'settings.identityRoleIdDesc' },
        { id: 'wm-identity-workspace', path: ['identity', 'workspace'], kind: 'text', labelKey: 'settings.identityWorkspace', descKey: 'settings.identityWorkspaceDesc' },
      ]),
      rules: Object.freeze([
        { id: 'wm-rules-enabled', path: ['rules', 'enabled'], kind: 'switch', labelKey: 'settings.rulesEnabled', descKey: 'settings.rulesEnabledDesc' },
        { id: 'wm-rules-dir', path: ['rules', 'dir'], kind: 'text', labelKey: 'settings.rulesDir', descKey: 'settings.rulesDirDesc', placeholder: '~/.dsh/rules' },
        { id: 'wm-rules-requireGit', path: ['rules', 'requireGit'], kind: 'switch', labelKey: 'settings.rulesRequireGit', descKey: 'settings.rulesRequireGitDesc' },
        { id: 'wm-rules-askMode', path: ['rules', 'askMode'], kind: 'select', labelKey: 'settings.rulesAskMode', descKey: 'settings.rulesAskModeDesc', options: 'askMode' },
        { id: 'wm-rules-llm', path: ['rules', 'llm'], kind: 'switch', labelKey: 'settings.rulesLlm', descKey: 'settings.rulesLlmDesc' },
        { id: 'wm-rules-maxProposals', path: ['rules', 'maxProposals'], kind: 'num', labelKey: 'settings.rulesMaxProposals', descKey: 'settings.rulesMaxProposalsDesc', min: 1, max: 200, bounds: [1, 200] },
        { id: 'wm-rules-guardStrict', path: ['rules', 'guardStrict'], kind: 'switch', labelKey: 'settings.rulesGuardStrict', descKey: 'settings.rulesGuardStrictDesc' },
        { id: 'wm-rules-mirrorAuto', path: ['rules', 'mirrorAuto'], kind: 'switch', labelKey: 'settings.rulesMirrorAuto', descKey: 'settings.rulesMirrorAutoDesc' },
        { id: 'wm-rules-askCooldownDays', path: ['rules', 'askCooldownDays'], kind: 'num', labelKey: 'settings.rulesAskCooldownDays', descKey: 'settings.rulesAskCooldownDaysDesc', min: 0, max: 3650, bounds: [0, 3650] },
        { id: 'wm-rules-injectChars', path: ['rules', 'injectChars'], kind: 'num', labelKey: 'settings.rulesInjectChars', descKey: 'settings.rulesInjectCharsDesc', min: 0, max: 4000, bounds: [0, 4000] },
        { id: 'wm-rules-summaryBudgetChars', path: ['rules', 'summaryBudgetChars'], kind: 'num', labelKey: 'settings.rulesSummaryBudgetChars', descKey: 'settings.rulesSummaryBudgetCharsDesc', min: 200, max: 20000, bounds: [200, 20000] },
      ]),
      backend: Object.freeze([
        { id: 'wm-backend-mode', path: ['backend', 'mode'], kind: 'select', labelKey: 'settings.backendMode', descKey: 'settings.backendModeDesc', options: 'backendMode' },
        { id: 'wm-backend-id', path: ['backend', 'id'], kind: 'text', labelKey: 'settings.backendId', descKey: 'settings.backendIdDesc', placeholder: 'whale-local' },
        { id: 'wm-backend-url', path: ['backend', 'url'], kind: 'text', labelKey: 'settings.backendUrl', descKey: 'settings.backendUrlDesc', placeholder: 'http://127.0.0.1:8080' },
        { id: 'wm-backend-timeoutMs', path: ['backend', 'timeoutMs'], kind: 'num', labelKey: 'settings.backendTimeout', descKey: 'settings.backendTimeoutDesc', min: 200, max: 30000, bounds: [200, 30000] },
      ]),
      sync: Object.freeze([
        { id: 'wm-sync-enabled', path: ['sync', 'enabled'], kind: 'switch', labelKey: 'settings.syncEnabled', descKey: 'settings.syncEnabledDesc' },
        { id: 'wm-sync-mode', path: ['sync', 'mode'], kind: 'select', labelKey: 'settings.syncMode', descKey: 'settings.syncModeDesc', options: 'syncMode' },
        { id: 'wm-sync-intervalMin', path: ['sync', 'intervalMin'], kind: 'num', labelKey: 'settings.syncInterval', descKey: 'settings.syncIntervalDesc', min: 1, max: 10080, bounds: [1, 10080] },
        { id: 'wm-sync-httpTimeoutMs', path: ['sync', 'httpTimeoutMs'], kind: 'num', labelKey: 'settings.syncHttpTimeout', descKey: 'settings.syncHttpTimeoutDesc', min: 200, max: 30000, bounds: [200, 30000] },
        { id: 'wm-sync-batch', path: ['sync', 'batch'], kind: 'num', labelKey: 'settings.syncBatch', descKey: 'settings.syncBatchDesc', min: 1, max: 500, bounds: [1, 500] },
        { id: 'wm-sync-bridgeUrl', path: ['sync', 'bridgeUrl'], kind: 'text', labelKey: 'settings.syncBridgeUrl', descKey: 'settings.syncBridgeUrlDesc', placeholder: 'http://127.0.0.1:3099' },
        { id: 'wm-sync-dryRun', path: ['sync', 'dryRun'], kind: 'switch', labelKey: 'settings.syncDryRun', descKey: 'settings.syncDryRunDesc' },
      ]),
      reflect: Object.freeze([
        { id: 'wm-reflect-enabled', path: ['reflect', 'enabled'], kind: 'switch', labelKey: 'settings.reflectEnabled', descKey: 'settings.reflectEnabledDesc' },
        { id: 'wm-reflect-model', path: ['reflect', 'model'], kind: 'text', labelKey: 'settings.reflectModel', descKey: 'settings.reflectModelDesc' },
        { id: 'wm-reflect-idleMinutes', path: ['reflect', 'idleMinutes'], kind: 'num', labelKey: 'settings.idleMinutes', descKey: 'settings.idleMinutesDesc', min: 5, max: 1440, bounds: [5, 1440] },
        { id: 'wm-reflect-maxItems', path: ['reflect', 'maxItems'], kind: 'num', labelKey: 'settings.maxItems', descKey: 'settings.maxItemsDesc', min: 1, max: 32, bounds: [1, 32] },
        { id: 'wm-reflect-maxRunsPerDay', path: ['reflect', 'maxRunsPerDay'], kind: 'num', labelKey: 'settings.maxRunsPerDay', descKey: 'settings.maxRunsPerDayDesc', min: 1, max: 96, bounds: [1, 96] },
        // 峰时窗口跨组存放（maintenance.*）：编辑期按行原样保存（保留空行/尾随换行，Enter 才能新增行），
        // trim/去空行只在 submit 做——逐键归一化会把「23:00-07:00 + Enter + 08:00-12:00」拼成一条非法值。
        { id: 'wm-maintenance-suppressWindows', path: ['maintenance', 'suppressWindows'], kind: 'area', labelKey: 'settings.maintenanceWindows', descKey: 'settings.maintenanceWindowsDesc', listSeparator: '\n', keepRawLines: true },
      ]),
      wrap: Object.freeze([
        { id: 'wm-wrap-enabled', path: ['wrap', 'enabled'], kind: 'switch', labelKey: 'settings.wrapEnabled', descKey: 'settings.wrapEnabledDesc', noteKey: 'settings.wrapCostNote' },
        { id: 'wm-wrap-explicit', path: ['wrap', 'explicit'], kind: 'switch', labelKey: 'settings.wrapExplicit', descKey: 'settings.wrapExplicitDesc' },
        { id: 'wm-wrap-autoCostAck', path: ['wrap', 'autoCostAck'], kind: 'switch', labelKey: 'settings.wrapAutoCostAck', descKey: 'settings.wrapAutoCostAckDesc', noteKey: 'settings.wrapAutoCostAckNote' },
        { id: 'wm-wrap-idle', path: ['wrap', 'idle'], kind: 'switch', labelKey: 'settings.wrapIdle', descKey: 'settings.wrapIdleDesc' },
        { id: 'wm-wrap-disposed', path: ['wrap', 'disposed'], kind: 'switch', labelKey: 'settings.wrapDisposed', descKey: 'settings.wrapDisposedDesc' },
        { id: 'wm-wrap-idleMinutes', path: ['wrap', 'idleMinutes'], kind: 'num', labelKey: 'settings.wrapIdleMinutes', descKey: 'settings.wrapIdleMinutesDesc', min: 5, max: 1440, bounds: [5, 1440] },
        { id: 'wm-wrap-maxItems', path: ['wrap', 'maxItems'], kind: 'num', labelKey: 'settings.wrapMaxItems', descKey: 'settings.wrapMaxItemsDesc', min: 1, max: 32, bounds: [1, 32] },
        { id: 'wm-wrap-maxRunsPerDay', path: ['wrap', 'maxRunsPerDay'], kind: 'num', labelKey: 'settings.wrapMaxRunsPerDay', descKey: 'settings.wrapMaxRunsPerDayDesc', min: 1, max: 96, bounds: [1, 96] },
        { id: 'wm-wrap-maxQueued', path: ['wrap', 'maxQueued'], kind: 'num', labelKey: 'settings.wrapMaxQueued', descKey: 'settings.wrapMaxQueuedDesc', min: 1, max: 32 },
        { id: 'wm-wrap-ingest-mode', path: ['wrap', 'ingest', 'mode'], kind: 'select', labelKey: 'settings.wrapIngestMode', descKey: 'settings.wrapIngestModeDesc', options: 'ingest' },
        { id: 'wm-wrap-ingest-minConfidence', path: ['wrap', 'ingest', 'minConfidence'], kind: 'num', labelKey: 'settings.wrapIngestMinConfidence', descKey: 'settings.wrapIngestMinConfidenceDesc', min: 0, max: 1, step: 0.05 },
        { id: 'wm-wrap-ingest-dropTaskInstructions', path: ['wrap', 'ingest', 'dropTaskInstructions'], kind: 'switch', labelKey: 'settings.wrapIngestDropTask', descKey: 'settings.wrapIngestDropTaskDesc' },
        { id: 'wm-wrap-report', path: ['wrap', 'report'], kind: 'switch', labelKey: 'settings.wrapReport', descKey: 'settings.wrapReportDesc' },
        { id: 'wm-wrap-model', path: ['wrap', 'model'], kind: 'text', labelKey: 'settings.wrapModel', descKey: 'settings.wrapModelDesc' },
        { id: 'wm-wrap-maxMaterialChars', path: ['wrap', 'maxMaterialChars'], kind: 'num', labelKey: 'settings.wrapMaxMaterialChars', descKey: 'settings.wrapMaxMaterialCharsDesc', min: 1000, max: 50000, step: 1000, bounds: [1000, 50000] },
        { id: 'wm-wrap-spoolTtlHours', path: ['wrap', 'spoolTtlHours'], kind: 'num', labelKey: 'settings.wrapSpoolTtlHours', descKey: 'settings.wrapSpoolTtlHoursDesc', min: 1, max: 720, bounds: [1, 720] },
        { id: 'wm-wrap-retentionDays', path: ['wrap', 'retentionDays'], kind: 'num', labelKey: 'settings.wrapRetentionDays', descKey: 'settings.wrapRetentionDaysDesc', min: 0, max: 3650, bounds: [0, 3650] },
        { id: 'wm-wrap-timeoutMs', path: ['wrap', 'timeoutMs'], kind: 'num', labelKey: 'settings.wrapTimeoutMs', descKey: 'settings.wrapTimeoutMsDesc', min: 5000, max: 600000, step: 1000, bounds: [5000, 600000] },
      ]),
      autoMemory: Object.freeze([
        { id: 'wm-autoMemory-enabled', path: ['autoMemory', 'enabled'], kind: 'switch', labelKey: 'settings.autoMemoryEnabled', descKey: 'settings.autoMemoryEnabledDesc', noteKey: 'settings.autoMemoryCostNote' },
        { id: 'wm-autoMemory-retentionDays', path: ['autoMemory', 'retentionDays'], kind: 'num', labelKey: 'settings.autoMemoryRetention', descKey: 'settings.autoMemoryRetentionDesc', min: 0, max: 3650, bounds: [0, 3650] },
        { id: 'wm-autoMemory-maxPerRun', path: ['autoMemory', 'maxPerRun'], kind: 'num', labelKey: 'settings.autoMemoryMaxPerRun', descKey: 'settings.autoMemoryMaxPerRunDesc', min: 1, max: 5, bounds: [1, 5] },
        { id: 'wm-autoMemory-model', path: ['autoMemory', 'model'], kind: 'text', labelKey: 'settings.autoMemoryModel', descKey: 'settings.autoMemoryModelDesc' },
      ]),
      consolidate: Object.freeze([
        { id: 'wm-consolidate-enabled', path: ['consolidate', 'enabled'], kind: 'switch', labelKey: 'settings.consolidateEnabled', descKey: 'settings.consolidateEnabledDesc' },
        { id: 'wm-consolidate-intervalHours', path: ['consolidate', 'intervalHours'], kind: 'num', labelKey: 'settings.consolidateInterval', descKey: 'settings.consolidateIntervalDesc', min: 1, max: 168, bounds: [1, 168] },
      ]),
      privacy: Object.freeze([
        { id: 'wm-privacy-redact', path: ['privacy', 'redact'], kind: 'switch', labelKey: 'settings.privacyRedact', descKey: 'settings.privacyRedactDesc' },
        { id: 'wm-privacy-retentionDays', path: ['privacy', 'retentionDays'], kind: 'num', labelKey: 'settings.privacyRetention', descKey: 'settings.privacyRetentionDesc', min: 0, max: 3650, bounds: [0, 3650], danger: true, noteKey: 'settings.privacyDanger' },
        { id: 'wm-privacy-jobPayloadTtlDays', path: ['privacy', 'jobPayloadTtlDays'], kind: 'num', labelKey: 'settings.jobPayloadTtlDays', descKey: 'settings.jobPayloadTtlDaysDesc', min: 0, max: 3650, bounds: [0, 3650] },
      ]),
      edges: Object.freeze([
        { id: 'wm-edges-diffusion', path: ['edges', 'diffusion'], kind: 'switch', labelKey: 'settings.edgesDiffusion', descKey: 'settings.edgesDiffusionDesc' },
        { id: 'wm-edges-minConf', path: ['edges', 'minConf'], kind: 'num', labelKey: 'settings.edgesMinConf', descKey: 'settings.edgesMinConfDesc', min: 0, max: 1, step: 0.01, bounds: [0, 1] },
      ]),
      panel: Object.freeze([
        { id: 'wm-panel-pollMs', path: ['panel', 'pollMs'], kind: 'num', labelKey: 'settings.pollMs', descKey: 'settings.pollMsDesc', min: 5000, max: 600000, step: 1000, bounds: [5000, 600000] },
        { id: 'wm-panel-allowRemote', path: ['panel', 'allowRemote'], kind: 'switch', labelKey: 'settings.allowRemote', descKey: 'settings.allowRemoteDesc', note: (draft) => (draft.panel.allowRemote ? 'settings.allowRemoteWarn' : null) },
        { id: 'wm-panel-tab', path: ['panel', 'tab'], kind: 'select', labelKey: 'settings.panelTab', descKey: 'settings.panelTabDesc', options: 'tabs' },
      ]),
      advanced: Object.freeze([
        { id: 'wm-advanced-logLevel', path: ['advanced', 'logLevel'], kind: 'select', labelKey: 'settings.logLevel', descKey: 'settings.logLevelDesc', options: 'logLevel' },
        { id: 'wm-advanced-worker', path: ['advanced', 'worker'], kind: 'switch', labelKey: 'settings.worker', descKey: 'settings.workerDesc' },
        { id: 'wm-advanced-traceId', path: ['advanced', 'traceId'], kind: 'text', labelKey: 'settings.traceId', descKey: 'settings.traceIdDesc' },
        { id: 'wm-advanced-singleInstanceLock', path: ['advanced', 'singleInstanceLock'], kind: 'switch', labelKey: 'settings.singleInstanceLock', descKey: 'settings.singleInstanceLockDesc' },
        { id: 'wm-advanced-keeperHandlerTimeoutMs', path: ['advanced', 'keeperHandlerTimeoutMs'], kind: 'num', labelKey: 'settings.keeperHandlerTimeoutMs', descKey: 'settings.keeperHandlerTimeoutMsDesc', min: 0, max: 3600000 },
      ]),
    })

    /** 组级备注（渲染在字段之后）：键名即文案键，顺序即视觉顺序。 */
    const SETTINGS_GROUP_NOTES = Object.freeze({
      embed: Object.freeze(['settings.embedNote']),
      rules: Object.freeze(['settings.rulesConfigLayerNote']),
      reflect: Object.freeze(['settings.maintenanceWindowsNote']),
      wrap: Object.freeze(['settings.wrapNote']),
      autoMemory: Object.freeze(['settings.autoMemoryNote']),
      advanced: Object.freeze(['settings.restartNote']),
    })
