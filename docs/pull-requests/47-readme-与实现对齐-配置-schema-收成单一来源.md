# PR #47 — [docs] README 与实现对齐；配置 schema 收成单一来源

- **状态**：closed
- **创建**：undefined
- **关闭**：—
- **原链接**：https://github.com/jerryliang122/openclaw-memory/pull/47

> 本文件是旧仓库 PR 的归档。新仓库不再保留 `refs/pull/*` 引用——正是那些引用
> 让旧的 Contributors 面板一直显示第三方账号。

---

## 问题

`README.md` 还停留在**移植前**的样子，描述的是一套已经不存在的架构。一份对用户撒谎的 README 比没有 README 更糟。

## README 的 6 处矛盾（逐条核实过）

| # | 原来 | 实际 |
| --- | --- | --- |
| 1 | 路线图是「issue #1–#10」 | M0–M6 的里程碑 issue 是 **#11–#16 与 #9** |
| 2 | 「这是**骨架**…没有向量检索、没有 embedding、没有自动 capture hook」 | M6 向量接缝已完整实现（`src/recall/vector.ts`，124 行，11 条测试）并已接进 `src/recall/search.ts`；`autoCapture` 默认 `true` |
| 3 | 工具是 `memory_recall` + `memory_remember` | `memory_recall` **在 `src/` 和 manifest 里都不存在**；实际是六个工具 |
| 4 | 列了 `src/store/types.ts`、`jsonl-store.ts`、`src/store/index.ts`、`src/tools/recall.ts`、`remember.ts` | 这五个文件**都不存在**；而 `model/`、`pipeline/`、`recall/`、`ops/`、`cli.ts` 全漏了 |
| 5 | `jsonl-store.ts` 是「默认本地实现」 | JSONL 路径在 M4 已下线；默认是 `node:sqlite` + FTS5。这是对存储架构的**错误陈述** |
| 6 | 配置表只有 6 项 | 漏了 manifest 声明的三个 M6 开关 |

README 现在按已核实的实现重写，并补了两节：**记忆模型**（root/branch/leaf、投影不变量）和
**运维 CLI**；「当前状态」不再自称骨架，而是写清楚**做了什么**与**刻意不做什么**
（不做主动召回、不依赖上游运行时、不做后台定时巩固、不做跨设备同步）。

## 顺带修掉的真问题：入口 schema 与 manifest 漂移

`openclaw.plugin.json#configSchema` 声明 **9** 个配置项，`src/index.ts` 里的
`CONFIG_SCHEMA` 只声明 **6** 个 —— 三个 M6 开关不在其中，而**两处都是
`additionalProperties: false`**。

宿主若也校验入口 schema，`llmExtraction: true` 会被**直接拒收** —— M6 整个功能
在生产里就关不上。

修法是**收成单一来源**：JSON schema 提到 `src/config.ts` 的 `PLUGIN_CONFIG_SCHEMA`
（该文件保持零依赖），`src/index.ts` 改为 import。新增 `src/manifest.test.ts` 断言：

- manifest 与代码声明**完全相同的配置键**（双向）
- 每个 property 定义 **deep-equal**
- 每个 schema 选项在 `DEFAULT_CONFIG` 里都有值，且每个默认值都有 schema 选项

漂移从此不可能再发生。`openclaw.plugin.json` 未改动（它本来就是对的）。

## docs 里的 14 处死指针

全量扫了 `docs/**/*.md` 与 `AGENTS.md`，发现 **14 处**指向从未存在的文件
（`src/store/events.ts`、`atoms.ts`、`episodes.ts`、`pages.ts`、`journal.ts`、
`src/store/db.ts`、`src/tools/get.ts`）—— 都是**移植计划里**的路径，实际落点被合并成
`src/model/types.ts`（类型）+ `src/store/repositories.ts`（仓储契约）+
`src/store/sqlite-db.ts`。已全部指向真实位置。`AGENTS.md` 补上漏掉的 `src/model/` 与 `src/e2e/`。

## 验证

- `npm test` → **276 passed / 0 failed**（原 272 + 新增 4）
- `npm run typecheck` → 无诊断
- `npm run build` → 通过
- `node scripts/ci/check-manifest.mjs` → manifest ok
- 独立脚本逐条核对 README 的 **53 项事实性声明**（工具名、文件路径、配置项与默认值、
  里程碑 issue、打分权重、能力表面、doctor 检查、链接可达性）→ **53 ok / 0 failed**
- manifest 与代码的 configSchema 序列化后**完全相同**

## 审查记录

代码部分（schema 收成单一来源 + 新测试）由子代理（GLM-5）完成，总管审查。子代理
主动报告了两处与指令不符之处并给出了理由：manifest 路径应为 `../` 而非 `../../`
（`src/manifest.test.ts` 比 `src/tools/names.test.ts` 浅一层），以及它修正了
`src/config.ts` 里那句已经变假的模块注释（「manifest 是 source of truth」）。
README 与 docs 由总管亲自写——逐条对着代码核实，不让模型编造事实。

Refs #46

Closes #46


### 评论 — sourcery-ai[bot]（undefined）

Sorry @jerryliang122, you've used your own review budget of 250,000 diff characters for the last 7 days.

You can request another review in 4 days and 23 hours by commenting `@sourcery-ai review`. [Upgrade](https://app.sourcery.ai/dashboard/billing?connection=github&owner=jerryliang122&from_surface=github_bot&intent=rate_limit_hit&placement=comment) to get a review now.
