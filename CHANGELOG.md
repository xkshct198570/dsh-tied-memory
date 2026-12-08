# Changelog

## 0.10.2 — 未发布（语义召回 hotfix，2026-12-08）

- **修复语义一路恒死**：`prefetchQueryVector` 把自己的扁平 `cfg` 再喂给 `embedTexts`，被二次 `embedConfig()` 解算成
  `embed.enabled=undefined` → 每次召回都抛 `embed_disabled`、只走 FTS（真机日志实锤）。改为传插件 `config`，
  查询超时仍用 `queryTimeoutMs` 覆盖。回归：`test/unit/embed-query.test.mjs`（旧代码必红）。
- **回填超时放宽**：`embed.timeoutMs` schema 默认 2000ms 低于 bge-m3 冷启（实测 10.9s），keeper 每批都 `embed_timeout`；
  live profile patch 显式设 15000ms（查询侧仍是 800ms fail-open）。发布前需把该值落进 schema 默认。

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

