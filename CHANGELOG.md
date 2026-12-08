# Changelog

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

