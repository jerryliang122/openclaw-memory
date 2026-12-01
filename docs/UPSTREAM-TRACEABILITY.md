# 上游对照表（UPSTREAM-TRACEABILITY）

上游：<https://github.com/TencentCloud/octop-memory>（研读基线 v1.0.7）

本文记录**我们采纳了上游的哪些设计决策**、每条对应上游的哪个文件，以及**我们有意不同**的地方。

## 为什么要这张表

ADR-001 决定我们**自己维护**记忆模型，不依赖上游的 Python 运行时。
自己维护的真正风险不是"写不动"，而是**悄悄落后**——上游基本每周发版，
如果他们改了语义而我们不知道，等于在用一个有 bug 的记忆模型，而且**没有任何东西会报错**。

所以这张表的作用是：**当上游改了语义时，我们要能立刻发现并判断要不要跟。**

## 检查节奏

- **每两周一次**：读上游 CHANGELOG / release notes，只看**语义变更**（模型语义、契约、状态机），
  纯实现变更（重构、性能、依赖升级）不跟。
- **判定标准**：只有当上游的改动会让我们当前实现产出**不同的事实或不同的召回行为**时，才需要更新本表。
- **我们自己的设计变更**走 `docs/adr/`（ADR-002 起），与上游解耦——我们改自己的，不需要上游同意。
- **发现差异后**：先判断是"上游修了个 bug 我们也有"还是"上游做了个我们不需要的选择"。
  前者要跟（写 ADR），后者记入下方「我们有意不同」一节，并说明理由。

## 一、我们采纳的上游设计决策

| # | 上游设计 | 上游出处 | 我们的落点 | 采纳日期 |
| --- | --- | --- | --- | --- |
| 1 | 事实住在 `AtomCard`，树叶子只引用 `atom_id`，不复制事实 | `docs/agent/PROJECT_MAP.md`（"Long-term memory flow"） | `src/model/types.ts` `AtomCard` + `MemoryNode.atom`；`src/store/tree.ts` 投影层 | 2026-12-01 |
| 2 | 修正 = 追加后继卡 + 旧卡失效（`superseded`），旧值退出召回但历史可见 | `docs/agent/PROJECT_MAP.md` AtomCard 段 | `AtomCard.supersedes` / `supersededBy` / `status`；`src/pipeline/promote.ts` | 2026-12-01 |
| 3 | 六层模型 L0–L4（RawEvent → Candidate → AtomCard → Episode → EntityPage → journal） | `docs/agent/GLOSSARY.md` | `src/model/types.ts` 逐层对应 | 2026-12-01 |
| 4 | journal 是**业务决策与生命周期记录**，不是全量 SQL 日志 | `docs/agent/PROJECT_MAP.md` | `JournalEntry.action` 限定为 promote/merge/supersede/retire/page_regen/reject | 2026-12-01 |
| 5 | 召回默认 `tool_hint`：只在系统提示里注入工具指引，**不主动查库** | `plugins/openclaw/octopmemory/src/prompt-section.ts`（`DEFAULT_RECALL_MODE = "tool_hint"`） | `capability.promptBuilder`（issue #4） | 2026-12-01 |
| 6 | promptBuilder 与 flushPlanResolver 都是**同步、静态**的，不走存储层 | 同上 | `MemoryPromptSectionBuilder` 是同步签名，只渲染指引不做 IO | 2026-12-01 |
| 7 | 召回是 atom-only：只注入规范化事实，不把原始会话当兜底塞进提示 | `plugins/openclaw/octopmemory/src/auto-recall.ts` | 召回只返回 `AtomCard` 支撑的节点（issue #14） | 2026-12-01 |
| 8 | 工具 schema **逐字复制** memory-core 的 `MemorySearchSchema` / `MemoryGetSchema` | `plugins/openclaw/octopmemory/src/index.ts` 注释 | `src/tools/search.ts`（`memory_search` 与 `memory_get` 同文件）（issue #5） | 2026-12-01 |
| 9 | 叶子带路径（`root › branch › leaf`），模型拿到结果就知道"这件事的哪个方面" | `docs/agent/GLOSSARY.md` | `MemoryNode.path`；召回结果带 path（issue #14） | 2026-12-01 |
| 10 | thread = 会话线索，tree = 知识组织，两者不混 | `docs/agent/PROJECT_MAP.md` | `RawEvent.threadId` 与树结构分离，`Episode.threadId` 可选 | 2026-12-01 |
| 11 | 只抽取 user 消息；模型说的话只是意见 | `docs/agent/GLOSSARY.md`（RawEvent 角色区分） | `src/pipeline/extract.ts` 只取 `role === "user"`（issue #12） | 2026-12-01 |
| 12 | 人工文档（`USER.md` / `MEMORY.md`）优先级高于自动抽取 | `docs/agent/PROJECT_MAP.md` 治理段 | 手动写入的 `origin: "owner"` 事实优先于 `origin: "agent"` 推导事实 | 2026-12-01 |
| 13 | 冲突时旧 atom 软退役 + 生成 review candidate + 留 journal 痕迹 | `docs/agent/PROJECT_MAP.md` 治理段 | `PromoteResult.review` 队列（同名不同类不自动合并） | 2026-12-01 |
| 14 | CJK 需要 bigram 匹配，纯 unicode61 不够 | 上游 FTS5 使用经验 | 索引与查询共用 `src/util/text.ts` 的 `tokenize`（字符 + bigram） | 2026-12-01 |
| 15 | 向量检索标 experimental，默认不开 | 上游 README 标注 | M6 已落地为**接缝 + 开关**（`src/recall/vector.ts` + `vectorSearch`），默认关闭；词法优先的默认行为不变 | 2026-12-01 |
| 16 | 召回打分是**多因子线性加权和**（bm25 / importance / confidence / recency / layer_prior），不是乘积 | `octop_memory/pipeline/recall/rerank.py`（`DEFAULT_WEIGHTS`） | `src/recall/score.ts`：三个适用因子归一化后 `0.53 / 0.27 / 0.20`（issue #20，ADR-003） | 2026-12-01 |

## 二、我们有意不同的地方

这一节同样重要：**上游"纠正"我们时，不应该照单全收。** 下面每条都有理由。

| # | 差异 | 上游怎么做 | 我们怎么做 | 理由 |
| --- | --- | --- | --- | --- |
| 1 | **Episode ↔ root 语义互换** | `Episode` = 事件记忆；`root` = 组织树节点 | **`Episode` = root** = 一件交代的事 | jerryliang 的核心诉求：记忆是树形的，root 必须是"一件事"而不是"一个知识分类"。这是最容易搞错的一处，见 issue #6 |
| 2 | **树是任务树，不是组织树** | root→branch→leaf 是**组织树**（知识放哪） | root = 一件事，branch = 这件事的方面，leaf = 沉淀的事实 | 个人助理的用法是"交代一件事 → 推进它"，事实天然属于某件事，不该漂浮 |
| 3 | **provenance 三档** | 有 provenance，但作为可调参数 | `owner` / `agent` / `untrusted`，**`untrusted` 结构性拒收**，不可绕过 | 上游作者自己说 "the taint gate is not a tuning knob"。我们把它做成安全属性：写入路径唯一入口 + 允许清单（issue #7） |
| 4 | **纯 TypeScript 实现** | Python runtime + JSON-RPC bridge 子进程 | 零 Python、零子进程、零原生扩展 | ADR-001。部署最简单，不受上游发版节奏绑架 |
| 5 | **index-first 注入** | tool_hint / hybrid 两种模式 | 只做 `tool_hint`，但召回结果**先给目录再给正文** | talewell 的理由：错塞 5 条比漏 5 条伤害更大。目录 = 标题 + 触发词 + 重要度 + path，模型点单再取正文 |
| 6 | **不移植后台 dream 审核** | 后台任务做实体消歧 | 同名不同类进 review 队列，人工或模型处理 | 个人助理单机场景不需要常驻 dreaming 进程 |
| 7 | **只做 SQLite** | SQLite + PostgreSQL 双后端 | 只做 SQLite | 个人助理单机场景；引入多后端会让存储层抽象变成负担 |
| 8 | **importance 参与打分** | 打分以 BM25 为主 | `score = 0.53×relevance + 0.27×importance + 0.20×recency`（线性加权和，ADR-003） | 我们要的是"重要的事优先"，不只是"字面相似优先"。用**加权和**而非乘积：乘积会让 11 个月前的事实得分 `0.00024`，直接低于 `minScore` 被丢弃——长期记忆不能因为旧就忘掉 |
| 9 | **agentId 作为隔离主键** | namespace | agentId，且所有索引以它打头 | 我们的隔离键与 OpenClaw 的 agent 概念对齐，不额外引入 namespace 概念层 |
| 10 | **语义命中不参与 BM25 归一化** | 上游没有向量召回 | 语义命中的 relevance 用上游 FTS rank 同款形状 `1 / (1 + rank)`，但**不进** BM25 归一化集 | 语义命中没有 BM25 分，让它参与归一化会挪动词法命中的刻度，把「词法上更差的结果」抬上去 |
| 11 | **模型只能补，不能决定** | 上游用模型做实体消歧 | 模型在 M6 里只能选「合并 / 独立 / 放弃」三个动作，且每个决定都写 journal | 事实的身份（是不是同一条）错了，比少存一条严重得多；模型的判断必须留痕可查 |

## 三、跨版本语义变更记录

上游每次出现**语义**变更时在此追加一行。

| 日期 | 上游版本 | 变更 | 我们的处置 | 关联 ADR |
| --- | --- | --- | --- | --- |
| 2026-12-01 | v1.0.7（基线） | 建立本表 | — | ADR-001 |

## 四、复查清单（每两周）

- [ ] 读上游 CHANGELOG / releases，有无**语义**变更
- [ ] 有变更时：逐条对照本表第一节，判断是否需要跟
- [ ] 跟的：更新第一节表格（补采纳日期）+ 第三节变更记录 + 写 ADR
- [ ] 不跟的：在第二节补一行，写明理由
- [ ] 顺便核对第二节「我们有意不同」是否仍成立（例如上游若改了 Episode 语义，我们的互换映射要重新审视）
- [ ] 检查 `docs/TS-PORT-DESIGN.md` 是否与上游语义漂移

## 相关文档

- `docs/ADOPT-OCTOP-PLAN.md` — ADR-001 与路线决策
- `docs/TS-PORT-DESIGN.md` — 当前执行文档（数据模型、存储、算法、里程碑）
- `docs/OCTOP-TREE-MODEL.md` — 上游树形模型研读笔记
- `docs/MEMORY-MODELS.md` — 各项目对"记忆"的定义对照
- issue #17 — 本表的建立与维护
- issue #1 — 把上游当开发期对照基线（oracle），验证我们的语义没有跑偏
