# Changelog

## 0.10.10 — 2026-12-30（审核弹层可见性修复）

- **修复**：写入与关系页点候选「接受/拒绝」或冲突卡「去审阅」后，审核表单原先渲染在长候选列表末尾；候选上百行时表单出现在视口外，看起来点了没反应，失败原因也落在屏外。现在审核表单改为固定遮罩弹层（`role=dialog`、`aria-modal`，Esc/遮罩/关闭可收起，保存中禁止关闭），打开即在视口内可见。
- **回执**：提交失败在弹层内以 `role=alert` 显示稳定错误码并保留弹层；提交成功收起弹层并显示视口内成功回执（4 秒自动收起）。
- **测试**：新增 `test/client/writes-review-modal.test.mjs`（接受/去审阅打开固定弹层、失败留在弹层、成功收起并回执）；`npm test` pass 1482 / skip 1 / fail 0（基线 1482）。
- schema 仍 **v9**（无迁移）；仅客户端 bundle 变化，live 换装后刷新页面/HMR 即可生效。

## 0.10.9 — 2026-12-29（身份提示会话级）

- **会话级 identity hint**：`whaleMemory.setIdentityHint(hint,{sessionId})` / `clearIdentityHint({sessionId})`；同会话优先、无会话 hint 回落全局；无 sessionId 旧调用保持全局兼容；清会话不影响全局与其他会话。
- **全消费点接 sessionId**：hook pre-step、首轮画像、`memory_*` 工具、会话采集/收尾、反思触发、搜索反哺均按当前会话取 hint；`sessionIdentityOf` 支持可选 sessionId 并保持零参调用兼容。
- **身份配置不再混入全局 hint**：`getIdentityCfg` 只返回 Config identity，显式 hint 统一由 `resolveIdentity` 接收，避免会话/控制面串身份。
- **测试**：新增会话 hint 优先级/回落/并发隔离/清理与采集透传/有界淘汰/能力标志用例；基线 1469 pass → 1478 pass（skip 1，fail 0）。
- schema 仍 **v9**（无迁移）；live 换装后需重启 DSH 生效。

## 0.10.8 — 2026-12-13（反思触发快照回写修复）

- **修复**：手动「立即反思」在触发快照与执行之间（秒级窗口）若又来了新 episode，`trigger` 的收尾回写会用触发时的旧 `materialHash` 盖掉 `run()` 实读的新进度 → 下一次自动触发会多跑一次反思（只多一次模型调用，出口去重仍保证不新增重复候选）。现在只由 `run()` 按**实读素材**更新进度，`trigger` 不再回写。
- **回归**：新增用例——触发时快照 H1、执行时实读 H2，下一次自动触发必须 `material_unchanged` 且零入队（`test/unit/reflect.test.mjs`）。
- schema 仍 **v9**（无迁移）；live 换装后需重启 DSH 生效。


## 0.10.7 — 2026-12-13（注入总账与预算暴露 + 反思收口）

设计/验收真源：`docs/鲸忆-注入总账与预算暴露-{架构书,施工计划}-v2-2026-12-13.md`（P0 实测在施工计划 §P0）。

- **注入总账（按步）**：进程内 64 步有界槽记四段字数——规则 / 召回 / 画像 / 规则提示（`【规则候选】`/`【规则已收录】`/`【规则待人工处理】`）；
  `hook` 只加记账调用点（有效行 662→665），画像由 `profile-context` 每步按"本步实际生效文本"记。
  合计在读取时求和，不缓存半更新态。
- **只读 API**：`GET /whale-memory/api/inject/status`；按 `identityState.lastRecall.sessionId` 只回本会话最近一步，空态 200 + `at:null`；
  远端（allowRemote）不给（响应含会话 id 与规则 key）；`/rules/health` 的 `inject_skipped` 黄灯契约不变。
- **面板总账**：召回页「注入预算」卡新增一行「最近一次注入：规则 X · 召回 Y · 画像 Z · 合计 N 字」+ 提示字数 + 预算对照 + `turn/step·时间`；空态/旧接口只降级不白屏。数字全部来自主机记账。
- **预算暴露**：设置 → 规则新增「规则注入预算」（0–4000，默认 600，0=关闭规则注入）与「摘要预算」（200–20000，默认 6000；AGENTS 常驻摘要，不是每轮注入）。两键本就存在于 Config schema，本批不改 schema、只做面板暴露与说明。
  保存摘要预算会**立即重渲染一次 AGENTS 摘要块**（原来只存值，文件仍是旧预算，面板显示已生效但摘要没变）；渲染失败只记日志，不把配置保存拖红。
- **反思收口（reflect）**：自动触发新增**素材指纹闸**——记住上次成功整理到的素材（最近 20 条 episodic 的 id 集合 + 最新 created_at），素材没变直接 skip（`material_unchanged`，入队前拦掉、不烧模型），出现新 episode 才照常整理；指纹随任务终态 payload 跨重启保留。手动「立即反思」绕过素材闸（显式动作）。
  反思出口新增**候选同文去重**：落库前比对「本分区 active 记忆 + 待审候选」的同一归一哈希，同文直接跳过（`duplicate_existing`）——只补候选层这道口子，不碰 `writer/decide` 的判重/准入面。
- **文案/接线修正**：设置页规则组说明不再把两个预算键写成"只能改配置文件"；召回页总账空态改为"本会话发一轮对话后再看"；`README` 预算行同步为面板可调；反射组说明讲清三条链（收尾=沉淀本次、自动记忆=后台收尾产 episode、反思=只读既有 episodic）。
- **口径统一**：新增 `src/shared/text-chars.js` 的 `charCount`（码点），规则/画像/召回审计/总账共用一处判据；`recalls.chars` 由 UTF-16 长度改为码点——对 CJK 逐字相等，只有非 BMP 字符（emoji 等）会差 1/个。
- **提案提示行改同步注入**：`【规则候选】`提示行现在与规则/召回同段进入本步 context（旧实现靠异步追加缓存，与请求装配存在竞态，偶发"候选已落盘但问句不显示"）；语义提炼（`rules.llm`）仍后台跑。
- **测试**：`npm test` **1469 / pass 1468 / skip 1 / fail 0**（2026-12-13 实跑）；新增总账纯函数、hook+profile 真链路对账、`/inject/status` 契约、召回页总账渲染、设置页两字段保存/越界、反思素材闸/候选去重/跨重启判据、摘要预算保存即重渲染等回归。
- **升级注意**：schema 仍 **v9**（无迁移）；live 由 0.10.6 换装后需重启 DSH 生效（重启由厂长执行）。


## 0.10.6 — 2026-12-13（W-01 收尾 token 记账链路修复）

0.10.5 发布后审查发现 W-01 两处“各自单测绿、串起来断”的死链；本版修复并补真链路回归。

- **修复 usage 二次归零**：`collectModelText` 已把上游 `TokenUsage` 归一成 `{in,out,cacheRead,cacheWrite}`，
  但 `addRunUsage` 只认上游 `inputTokens…` 键，导致归一对象再被归一成 NULL、token 永远不落库。
  `normalizeUsage` 现在同时接受上游形状与已归一形状（字段级 `??`），并补 collect→记账链路断言。
- **修复报告看不到用量**：`reportPhase` 用的是执行开始时的 run 快照，蒸馏/整合刚写入的 token 读不到；
  现在报告阶段自行刷新该 run（只取四列数字，不带正文），收尾报告恢复「模型用量」行。
- 新增回归：`distillPhase` 成功/坏 JSON 重试两次 usage 累加；真宿主 E2E（显式收尾 → status.latest.tokens → 报告 Markdown）。
- 升级：schema 仍 **v9**（无迁移）；0.10.5 的 W-01 显示 `—` 属已知缺陷，0.10.6 修复。测试：`npm test` 1435 / pass 1434 / skip 1 / fail 0（2026-12-13 实测）。


## 0.10.5 — 2026-12-13（面板可用性 + 收尾批次收口 + 记忆健康/冲突/Markdown 导出）

本版把「面板设置页优化」（已落 live、未发版）与 0.10.5 收尾批次一起发布。设计/验收真源：
`docs/鲸忆-0.10.5-{架构书,施工计划}-v1-2026-12-13.md`；来源取舍见 `docs/鲸忆-升级评估与取舍-v1-2026-12-13.md`。

- **面板设置页（S0–S3，纯 client）**：16 组/96 字段的设置页改为可搜索、日常组优先、收起态带现值摘要、组索引直达；保存底栏显示脏计数/放弃/恢复默认，失败定位到字段并高亮；危险项二次确认；保存后不丢页签/滚动位置。配置语义、默认值、schema 均未改。
- **W-03 启动续跑**：keeper 恢复崩溃残留 job 后主动 drain 一次**到期** job（`src/host/startup-kick.js`），不再等 10 分钟定时 tick；只跑已到期项，dispose 取消，失败留日志。真宿主集成判据：stale `running` job ≤10s 到 done。
- **W-02 纯检索测试身份**：`POST /recall-test` 回传 `identity`/`scope`；面板加「工作区」输入（默认跟随当前身份、空=共享），请求显式带 workspace；空命中显示「当前身份 X 下没有命中」，不再误判没入库。
- **W-01 收尾 token 记账**：采 DSH `llm.stream` 的 `usage` chunk → `wrap_runs` **schema v8→v9** 追加 `tokens_in/out/cache_read/cache_write`（可空，NULL=宿主未上报，不估算）；同一 run 的蒸馏首跑/重试与整合调用按字段累加；`/wrap/status.latest.tokens`、收尾卡用量行、报告元信息三处可见；无 usage 显示 `—`。
- **U1 记忆健康体检卡**：概览新增只读卡（重复 active / mutex 冲突 / 过期未归档 / 向量待补 / 最近失败 job / FTS 对齐 / 待审改写候选），数字来自 `/stats.health.integrity`（与 `/stats` 同口径、本机全库）；冲突/待审可跳「写入与关系」，向量复用 `Backfill now`，失败可展开最近错误。
- **U2 冲突与取代审阅视图**：新增只读 `GET /conflicts`（mutex 高置信边 / `paraphrase_suspect` 待审候选 / supersede 旧→新；身份分区过滤、counts 全量 + items 截断）；「写入与关系」顶部新增冲突卡，审阅**复用**既有 `/write/review`，不加 MERGE/编辑动词；支持跨页签「看旧条/看新条」直达记忆库详情。
- **U3 Markdown 导出**：新增只读 `GET /export/markdown`（active 节点按 level→type 分节，含身份/生成时间/条数；上限 5000，截断在文件头写明；不含凭据/内部字段）；危险区加「导出 Markdown」。JSONL 导入导出契约不变。
- **U4 引导与变化**：记忆库空态/搜索无结果给下一步；详情抽屉新增「这条记忆的变化」（`/evolution?node=<id>`，按节点过滤）。
- **边界**：不动判重/准入/embed/召回打分（封板面）；不新增 Config 组；不新增外部服务/模型调用；U2/U3 远端（allowRemote）不可读。
- **升级注意**：schema v8→v9 只加列；`openDb` 迁移前仍按既有闸门做整库快照（`data/backup/whale-*.db`）。**降级回 0.10.4 必须恢复该快照**：旧代码遇到版本 9 会以 `schema_incompatible` 拒绝打开，不能只装回旧包。
- 已知问题（0.10.6 修复）：W-01 的 usage 在记账端被二次归一为 NULL，token 不落库；收尾报告也因快照过期缺用量行。
- 测试：`npm test` **1431 / pass 1430 / skip 1 / fail 0**（2026-12-13 实测）；新增 startup kick、recall-test 身份、usage 归一/累加、schema v9 迁移、健康计数、冲突查询、Markdown 渲染/路由/按钮、详情变化等回归。


## 0.10.4 — 2026-12-09（日常自动记忆：只聊天/做文档也能在几天后被追问）

给只聊天、处理工作文档、很少手动「收尾」的用户补一条自动沉淀路径。设计/验收真源：
`docs/鲸忆-日常自动记忆-{架构书,施工计划书}-v1-2026-12-09.md`。

- **显式开关 `autoMemory`（默认关）**：打开即同时打开会话空闲/关闭自动收尾并视为成本确认；旧 `wrap.idle/disposed/autoCostAck` OR 语义保留。每次自动收尾一次模型调用，受 `wrap.maxRunsPerDay` 约束；概览卡显示「日常自动记忆：开/关 + 今日条数」。
- **episode 蒸馏契约**：收尾提示词在开关开启时增加 `kind=episode`（日期+对象+问题/结论，≤200 字，每次 ≤`maxPerRun` 条），沿用素材里的对象名/问题词；关闭时提示词与旧版逐字兼容。证据仍逐字校验。
- **摘要兜底**：自动触发但模型一条 episode 都没写时，用本次 run.summary 补 1 条日常记忆（补日期、≤200 字、零额外模型调用）；真机首跑只产 lesson/fact 的缺口由此兜住。
- **append-only 落库**：episode 以 `level=important / memory_type=episodic / layer=fact / origin=auto-memory` 写入，跳过价值/歧义/置信闸（身份闸、配额、隐私、审计保留），且不参与相似 MERGE/REVIEW/SUPERSEDE，不会改写既有用户记忆；同文重复只记 NOOP。该策略只由收尾内部构造，`/write`、模型工具、面板无法伪造。
- **保留期**：`autoMemory.retentionDays`（默认 30，0=不归档）超期的 `origin=auto-memory` 节点由 maintenance 归档（不物理删），写聚合审计；关闭开关不清空既有日常记忆。
- **追问召回修复**：中文自然问句此前因长片段整段匹配 + rel 分母上限 4 被 `minRel` 挡掉；本版对 episodic 意图的 CJK 长片段增加 bigram 覆盖率部分匹配（非 episodic/ASCII/标识符/IP 保持旧口径），并把「前几天/前些天」纳入回忆意图。
- **整合与规则边界**：episode 不进入 reconcile 决策；规则仍只生成提案，`~/.dsh/rules` 不被自动改写。
- **面板/三语/说明书**：设置新增「日常自动记忆」组（开关/成本文案/保留期/条数/模型）；三语文案与说明书同步。
- **并发/脏库/长会话复审修复（2026-12-10）**：同会话已有内存排队项且新材料 hash 不同时，不再插入无 spool/job 的幽灵 run 并谎报已排队，改为明确 `session_queue_full`；容量闸对所有触发前置到写 spool 之前，被拒的本次 run 收为 `failed/queue_rejected:<reason>` 并进 `lastSkip`/日志；keeper `wrap` handler 把预期外异常后仍 `running/queued` 的 run 收为 `failed/exception:<msg>`（`finalize_failed` 保持原状以便 DB 恢复后重试）。脏库自愈、FTS 不一致、vector 谎报、断点续跑、同摘要 NOOP、长会话裁剪、多身份分区均复核通过。
- **设置页补「排队上限」**：新增 `wrap.maxQueued`（1..32，默认 4）数字项；上限随配置运行期生效（不必重启），缩小上限不丢已排队项，只挡新触发。
- 独立第二执行体复核（2026-12-10）：P0/P1/P2=0；P3 五项已处置——容量拒绝不再重置 skipped/failed 终态行；`lastSkip` 两种容量原因补中文映射；`entryOf` 返回只读副本；收口加 job 归属判据；补 2 条回归。
- 库结构无变更（schema 仍 v8）；回退：关开关即停止新增，装回 0.10.3 无需迁移。

测试：`npm test` **1373 / pass 1372 / skip 1 / fail 0**（2026-12-10 实测）；新增 episode 蒸馏、append-only 落库、episodic 检索、开关编排、E2E、对抗审查修复、配置契约与并发/容量复审回归。

## 0.10.3 — 2026-12-09（对抗审查修复：成本闸/候选额度/观测）

0.10.2 发布后的独立对抗审查发现 7 条功能链断点，本版按严重度全修；0.10.2 的缺陷修复内容见下一节。

- **预热只对 Ollama 协议**：OpenAI 兼容端点（多为云端按量计费）不再每 4 分钟静默发预热请求；`warmMinutes` 仅对本地/自建 Ollama 生效（`skipped=non_local_protocol`）。
- **候选不占写额度**：`memory_remember` 返回 `CANDIDATE`（影子候选）时只记 rejected、不计成功；连续歧义候选不再耗尽 `maxWritesPerTurn`，真正 durable 写入不被误闸。
- **采集器同源成本闸**：`session-capture` 的 idle/disposed 默认值与 `session-wrap`/schema 对齐（false/false/4），并要求 `autoCostAck`；未确认时采集器不入队（此前靠下游二次闸兜住）。
- **回填入队只看到期**：catchup 用 `duePendingCount`（attempts 上限 + `next_at`）判定，节点全在退避时不产生空跑 `done` job；`/stats.health.jobs.last_error` 纳入退避中的 queued job，批次失败在失败窗口内即可见。
- **面板采纳三态**：召回表按 `used` 0/1/2 渲染「未知/已采纳/未采纳」，不再把"无回复证据"显示成已采纳。
- **身份跳过可见**：概览身份块显示 `lastSkip.reason`（no_cwd/host_pending/…），不再只有"没有召回"。
- **采纳回写失败可见**：backend 缺 `markRecallUsed` 或写回失败时记可判定日志（http/hybrid 远端限制不再静默）。

测试：`npm test` **1321 / pass 1320 / skip 1 / fail 0**（2026-12-09 实测）；新增候选额度、预热协议、回填到期、采集器成本闸回归。

## 0.10.2 — 2026-12-09（语义召回可用性 + 观测真实 + 成本闸）

语义召回此前"有功能但常不可用"：模型卸载后查询必超时、新写入要等次日回填、改正文不清旧向量、失败被记成 job 成功。
本版按 `docs/鲸忆补完-{架构书,施工计划书}-v1-2026-12-02.md` S7 全量修复，并补 0.10.1 hotfix 的默认值。

- **B1 冷启可用**：embed 请求带 `keep_alive`（默认 30m）；`embed.timeoutMs` 默认 15000、`queryTimeoutMs` 默认 2500；
  新增 `embed.warmMinutes`（默认 4）后台轻量预热，模型卸载后召回不再退化 FTS。召回总预算按语义配置推导，避免被更小的 abort 掐死。
- **B2 回填及时**：新增短周期 catch-up（60s，带 pending/在飞去重），新写入不再等 24h maintenance。
- **B4 改正文清向量**：`invalidateVectorsFor` 统一面板改正文 / 自动 MERGE / 候选 accept 三条路径；开关关闭也清（置 none），
  下次开启不会拿旧文本向量。
- **B5/B9 失败可见与自愈**：批次失败让 vector job 进 failed（stats「最近失败」可见）；节点级指数退避（30s→30min，8 次上限）
  自动窗口内恢复，超窗才 failed；手动回填仍可清零重试。
- **B3 观测真实**：embed 查询/预热失败进 `/stats.health.vector.semantic`（连续失败、last_error、last_ok），面板健康位红灯。
- **B6 面板召回分区**：`/config.runtimeIdentity` 改回会话身份（workspace 来自会话 cwd），面板 `/recalls` 不再空白；`GET /recalls` 回传 scope/identity。
- **B7 采纳三态**：`recalls.used` 语义为 0=未知 / 1=已采纳 / 2=已判定未采纳；采纳率分母只算已判定；回复缓冲按 session+turn+step 归属
  （用 assistant-stream 的 start 帧 attemptId 映射），无文本的工具步不再被当成"未采纳"。
- **B8 outbox 不静默**：统计读失败返回 null+error（不是 0）；flush `ok:false` 进 stats 且 watchdog 节流打日志。
- **B10 后台成本闸**：`wrap.autoCostAck`（默认 false）显式确认后 idle/disposed 才触发；`maxRunsPerDay` 默认 6→4、`maxQueued` 8→4；
  面板设置页新增成本确认开关，概览卡开自动收尾时一次动作同时确认。
- **B11 身份跳过可判定**：失败带 reason（no_cwd/host_pending/host_empty/identity_missing），日志与 `/stats.identity.lastSkip` 可查。
- **B12 写限次口径**：只对成功写入计数，失败/候选不占额并单独计 rejected；超限文案含成功/被闸/如何继续。

测试：`npm test` 1317 tests / pass 1316 / skip 1 / fail 0（2026-12-09 实测）。

## 0.10.1 — 2026-12-06（命名对照守卫与契约）

- **包名说明**：原包名 `dsh-whale-memory` 与另一作者的既有同名插件重名，为避免混淆改为 `dsh-tied-memory`；插件 id `whale-memory`、数据目录 `~/.dsh/whale-memory`、API 前缀 `/whale-memory/api` 保持不变（不搬库、不破坏既有脚本）。
- 新增 `test/contract/naming-identity.test.mjs`：锁 package name == cordis patch name == 客户端模块 id；同时钉住插件 id/路由前缀/数据目录的稳定值，防止以后只改一处。
- README 双语补「命名对照 / Naming map」与重名说明。
- `CONTRIBUTING.md` 补「Identity and naming」：重命名属于迁移，须备份/迁移/别名/回退；历史设计文档不改名。
- 包名清理：移除 package.json 中旧名 keyword。

## 0.10.0 — 2026-12-05（用户视角首屏 + 首访引导 + 试装反馈入口）

- **README 双语首屏重排**：痛点三条 → 一句话 → 安装（市场索引/一条命令/link）→ 90 秒上手，版本功能清单下沉；安装段注明包名与同名仓库无关。
- **面板首访引导**：概览页三步卡（记忆从哪来 / 去哪查 / 规矩去哪改），按钮直达记忆库与规则；`localStorage` 记已读，不写配置、不新增配置组。
- **页签叙事**：六个页签各一行用途说明，切页签即更新。
- **试装反馈入口**：`install-report` / `bug` / `feature` 三个 issue 模板 + README 反馈段 + Discussions；模板不要求上传记忆内容。
- 测试：新增 `test/client/first-run-guide.test.mjs`；全量 1293 tests / pass 1292 / skip 1 / fail 0（2026-12-05 实测）。

