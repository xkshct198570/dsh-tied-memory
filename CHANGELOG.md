# Changelog

## 0.9.0 — 2026-12-03（语义召回 S2 + 同义判重 S3）

- **语义召回解封（S2）**：`embed` 组回到设置页（默认关）；provider 支持 Ollama `/api/embed`、旧 `/api/embeddings` 与 OpenAI 兼容 `/v1/embeddings`，2s 超时、fail-open、维度不一致可判定失败。新增 `vector_meta`（schema v8）记录模型/维度/失败次数；`vector` job 从 stub 换成真回填（批量、断点、换模型全量重算），新节点按 `embed.enabled` 标 `pending`，MERGE 改正文自动失效重算。检索用 `queryVector` 走语义一路：已有命中按余弦增量加权，纯语义新增走同一打分函数（`score.js`），`minCos` 与查询超时都可配；超时本轮退回纯关键词。概览加「待回填」健康位与「立即回填」按钮；`/stats.health.vector` 只在 embed 开启时统计。
- **同义判重付费半（S3）**：新增 `write.semanticJudge='embed'`（默认 off）；写入队列消费时预取本地向量，decide 对候选比余弦，`cos ≥ 0.82` 只产 `paraphrase_suspect:semantic` 审核候选，不自动 MERGE、不改正文。复用 S2 的本地 embedding，零 API 费。
- **语义评测**：新增 `test/fixtures/eval-semantic.json`（60 条：28 节点 × literal/paraphrase + 4 空集）与 `scripts/eval-semantic.mjs`（按 id 判 recall@k/MRR，`--gate` 卡 literal ≥95%/paraphrase ≥60%/empty 0 误召）。基线（本机 live 库）：literal 100%、paraphrase 10.7%、empty 100%。
- **重构与门禁**：打分抽 `src/core/score.js`（FTS/扩散/语义共用），语义融合抽 `src/core/embed/fuse.js`，`embed` 域门面 `src/core/embed.js`，身份过滤下沉 `src/shared/identity-filter.js`；check-deps 0 跨域/0 环。
- 测试 **1290（1289 pass / 1 skip / 0 fail）**；schema v8；`npm pack` 见本版发布记录。

