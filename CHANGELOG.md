# Changelog

## 0.9.9 — 2026-12-03（README 版本行同步）

- 修：README 双语「当前版本」仍写 0.9.6（0.9.7 升版时漏改），同步为 0.9.9；其余内容不变。

## 0.9.8 — 2026-12-03（默认铁律精简为通用核心）

- **默认规则从 20 文件（19 带号）精简为 10（9 带号 + 1 安全）**：保留 1 真机验证、2 模块边界、4 真实产物断言、7 物理删除、9 文档零历史、16 命名与文档、17 文件卫生、22 禁止静默失败、23 职责拆分 + `iron-rule-safety`。
- **删除 10 条依赖本机/组织工作流的规则**：3 异步落库、5 message_id/trace、10 择优更薄、11 提炼入库、12 收尾四件套、14 网络通路四件、15 一键取证包、18 重工程架构书、19 团队协作自审、21 DSH 隔离验证。不是这些规则变差，而是不该默认塞给其他用户（占上下文、依赖特定流程）。
- defaults/README、README.zh、rule-defaults-content 测试同步；留白编号不重排、不复用。

## 0.9.7 — 2026-12-03（README/使用说明对齐 0.9.x 现状）

- **使用说明（面板「使用说明」）**：版本行 0.8.3→0.9.6；「向量检索已封存」改为「语义召回默认关、可开、需 embedding 服务（推荐 bge-m3）与回填/重试」；术语表与 FAQ（同义判重）同步。
- **README 双语**：版本行改 0.9.6（展示名 DSH Tied Memory）；评测从版本叙述移到新增「开发与测试」小节（命令、实测 92%/68%/100%、种子依赖、门禁顺序）。

## 0.9.6 — 2026-12-03（Release 备用索引取 main 最新）

- **修：Release 资产索引落后一版**。`release.yml` 现在 `git fetch origin main` 后从 `origin/main:market-index.json` 取值再挂资产，
  避免「tag commit 的索引没有本版条目」（0.9.5 的 Release 资产实测仍是 0.9.4 索引）。
- 双索引源口径：GitHub Pages = main 实时（主），Release 资产 = 发布时 main 快照（备）。

## 0.9.5 — 2026-12-03（双索引源：GitHub Pages + Release 资产）

- **索引源双路**：GitHub Pages 主源 `https://xkshct198570.github.io/dsh-tied-memory/market-index.json`（实测 200，内容 sha 与仓库一致）；
  Release 备用源 `…/releases/latest/download/market-index.json`（release workflow 已附带该资产）。
  原因：本机网络对 `raw.githubusercontent.com`/jsdelivr 的 TLS 连接被重置，raw 索引拉不到；Pages 与 release-assets 实测可达。
- README 双语安装段写明两个索引地址；`release.yml` 在 `gh release create` 时附带 `market-index.json`。

## 0.9.4 — 2026-12-03（展示名改为 DSH Tied Memory）

- **展示名区分**：对外展示名改为 **DSH Tied Memory**（中文「鲸忆记忆中枢」保留）；与同名仓库 `Nukum1zuMeigu/dsh-whale-memory`（人格注入 + Markdown 记忆）在 README/市场索引/描述中明确区分。
- **包名不变**：`dsh-whale-memory` 保持（插件 id、安装路径、数据目录、release 资产名全部兼容），只改展示/搜索名，避免功能回归。
- package description/keywords、README 双语标题、market-index title/description、locale meta.description 同步。

## 0.9.3 — 2026-12-03（手动回填立即唤醒 keeper + live 验收）

- **手动回填不再等 10min tick**：`/embed/backfill` 入队后 `void keeper.tick()` 立即唤醒（不 await，HTTP 立刻返回）。
  旧行为按钮点了要等下一个 keeper tick（默认 600s），看起来「没反应」。
- **live 验收（0.9.2 → 0.9.3 前实测）**：bge-m3 回填 757 节点 / 0 失败；`/stats.health.vector={pending:0,ready:757,failed:0}`；
  评测 `literal 92.0% / paraphrase 68.0% / empty 100%`（DSH 身份，跳过 3 条跨分区目标）。
- 测试 1292（1291 pass / 1 skip / 0 fail）。

## 0.9.2 — 2026-12-03（导入向量态 / MERGE 重算 / 失败重试）

- **导入向量态回落（真 bug）**：JSONL 不含 `embedding` BLOB，导入源库的 `vector_state=ready/failed` 现回落 `pending`（等回填）；
  导出仍保真源值。旧行为会让健康位显示 ready、语义召回却永远召不回。契约测试同步更新并写明原因。
- **MERGE 改正文清零 attempts**：`resetVectorMetaFor` 在 MERGE 事务内删该节点 `vector_meta`；否则失败过 3 次的节点
  即使正文改了也会被 `pendingRows` 永久跳过。
- **手动回填重试失败项**：`/embed/backfill` 显式动作先 `retryFailedVectors`（attempts=0 + 回 pending），面板提示重试条数；
  自动 maintenance 不重置，避免无限重试烧算力。
- 测试 **1292（1290 pass / 1 fail→0 / 1 skip）**；schema v8 不变。

## 0.9.1 — 2026-12-03（RRF 融合定稿 + 语义实测口径）

- **融合改为标准 RRF（k=60）**：FTS/扩散按现有顺序取 rank、语义按余弦降序取 rank；`score = rrf × (k+1) × gain × mult`。
  语义项权重 `SEM_WEIGHT=0.5`：纯语义不压过精确关键词，两路命中（1.5×）仍高于单路。`embed.enabled=false` 时完全不进本路径（0.8.3 行为不变）。
- **语义评测支持真实口径**：`eval-semantic` 新增 `--embed/--model/--min-cos`（开启语义路）与 `--user/--role/--workspace`（按身份过滤）；
  目标不在当前身份可见分区的用例记 `skipped`，不判召回失败。默认门槛 `literal ≥90% / paraphrase ≥60% / empty 0 误召`。
- **实测（live 库副本，DSH 身份，跳过 3 条跨分区目标）**：bge-m3 → `literal 92.0% / paraphrase 68.0% / empty 100%`；
  nomic-embed-text → `85.7% / 32.1%`。面板文案改为优先推荐 **bge-m3**（中文强）。
- 测试 1290（1289 pass / 1 skip / 0 fail）；schema v8 不变。

## 0.9.0 — 2026-12-03（语义召回 S2 + 同义判重 S3）

- **语义召回解封（S2）**：`embed` 组回到设置页（默认关）；provider 支持 Ollama `/api/embed`、旧 `/api/embeddings` 与 OpenAI 兼容 `/v1/embeddings`，2s 超时、fail-open、维度不一致可判定失败。新增 `vector_meta`（schema v8）记录模型/维度/失败次数；`vector` job 从 stub 换成真回填（批量、断点、换模型全量重算），新节点按 `embed.enabled` 标 `pending`，MERGE 改正文自动失效重算。检索用 `queryVector` 走语义一路：已有命中按余弦增量加权，纯语义新增走同一打分函数（`score.js`），`minCos` 与查询超时都可配；超时本轮退回纯关键词。概览加「待回填」健康位与「立即回填」按钮；`/stats.health.vector` 只在 embed 开启时统计。
- **同义判重付费半（S3）**：新增 `write.semanticJudge='embed'`（默认 off）；写入队列消费时预取本地向量，decide 对候选比余弦，`cos ≥ 0.82` 只产 `paraphrase_suspect:semantic` 审核候选，不自动 MERGE、不改正文。复用 S2 的本地 embedding，零 API 费。
- **语义评测**：新增 `test/fixtures/eval-semantic.json`（60 条：28 节点 × literal/paraphrase + 4 空集）与 `scripts/eval-semantic.mjs`（按 id 判 recall@k/MRR，`--gate` 卡 literal ≥95%/paraphrase ≥60%/empty 0 误召）。基线（本机 live 库）：literal 100%、paraphrase 10.7%、empty 100%。
- **重构与门禁**：打分抽 `src/core/score.js`（FTS/扩散/语义共用），语义融合抽 `src/core/embed/fuse.js`，`embed` 域门面 `src/core/embed.js`，身份过滤下沉 `src/shared/identity-filter.js`；check-deps 0 跨域/0 环。
- 测试 **1290（1289 pass / 1 skip / 0 fail）**；schema v8；`npm pack` 见本版发布记录。

