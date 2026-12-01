# 纯 TS 移植设计（jerry-memory 自主实现）

决策：**不依赖 octop-memory 的 Python 运行时**，在 TypeScript 里自主实现它的记忆模型，
并自己长期维护。上游 octop-memory 从"运行时依赖"降级为"**设计参考与对照基线**"。

关联：ADR-001（见 `docs/ADOPT-OCTOP-PLAN.md`）｜ issue #2（决策，已关闭）、#18（本文落地的记录 issue）、#1（对照基线）、#11–#17（实施）

---

## 一、为什么这条路可行（三个已验证的技术前提）

| 前提 | 状态 | 说明 |
| --- | --- | --- |
| SQLite FTS5 可用且**零原生依赖** | ✅ 已在本机验证 | Node 24 内置 `node:sqlite`（SQLite 3.53.4）**自带 FTS5**，`node --experimental-sqlite` 都不需要。不用 `better-sqlite3`，不用编译 |
| TypeScript 严格模式够用 | ✅ 已验证 | 三个宿主版本（11.10 / 11.13 / 12.1-beta.3）类型自检全绿 |
| 上游模型可读 | ✅ | octop 是 MIT，GLOSSARY / PROJECT_MAP / ADR 公开，我们按设计复刻而非抄代码 |

**结论**：移植的难点不在存储和检索，在于**记忆生命周期语义**（抽取/晋升/冲突替换/巩固）。
这部分我们按上游的设计意图自己实现。

## 二、移植范围：上游六层 → 我们的模块

| 上游 | 我们的对应 | 模块 |
| --- | --- | --- |
| `RawEvent` (L0) | 会话原文事件 | `src/model/types.ts` + `src/store/repositories.ts`（events 仓储） |
| `Candidate` (L1) | 抽取候选，待晋升 | `src/model/types.ts` + `src/store/repositories.ts`（atoms 的 candidate 表） |
| `AtomCard` (L2) | **规范化事实**（含 supersede 链） | `src/model/types.ts` + `src/store/repositories.ts`（atoms 仓储） |
| `Episode` (L2.5) | **root 节点 = 一件交代的事** | `src/model/types.ts` + `src/store/repositories.ts`（episodes 仓储） |
| `EntityPage` (L3) | **branch 节点 = 主题/方面** | `src/model/types.ts` + `src/store/repositories.ts`（pages 仓储） |
| `journal` (L4) | 决策与生命周期审计 | `src/model/types.ts` + `src/store/repositories.ts`（journal 仓储） |
| `root→branch→leaf` | **我们的树** | `src/store/tree.ts`（投影） |
| 抽取 / 晋升 / 巩固 | 流水线 | `src/pipeline/` |
| 召回 / 排序 | 检索 | `src/recall/` |

**不移植**（明确裁剪，避免变成无止境的复刻）：

- LLM 抽取（上游接 LLMClient 做语义抽取）→ 我们先用**规则抽取**（社区路线 A），LLM 作为可选增强（M6）
- 实体消歧的后台 dream 审核 → 简化为"同名实体进入 review 队列"
- 向量检索 → 上游自己都标 experimental，我们保持 `lexicalOnly` 优先
- PostgreSQL 后端 → 只做 SQLite（个人助理单机场景）
- LangGraph checkpoint / 跨宿主 MCP server / token 签发 → 与本插件无关

## 三、数据模型（TS）

```ts
/** L0 不可变原始证据 */
type RawEvent = {
  id: string;
  agentId: string;
  sessionKey: string;
  threadId?: string;
  role: "user" | "assistant";
  text: string;
  turnRef?: string;
  createdAt: string;
};

/** L1 抽取候选，待晋升 */
type Candidate = {
  id: string;
  agentId: string;
  text: string;
  kind: "Fact" | "Preference" | "Decision" | "Task";
  evidence: string[];          // RawEvent id 列表
  aliases?: string[];
  triggers?: string[];
  importance?: number;         // 0..1
  origin: "owner" | "agent" | "untrusted";
  state: "pending" | "promoted" | "merged" | "dropped";
  createdAt: string;
};

/** L2 规范化事实。修正 = 追加后继 + 旧卡 superseded */
type AtomCard = {
  id: string;
  agentId: string;
  text: string;
  kind: Candidate["kind"];
  origin: Candidate["origin"];
  importance: number;
  aliases: string[];
  triggers: string[];
  projectKeys: string[];
  status: "active" | "superseded" | "retired";
  supersedes?: string;
  supersededBy?: string;
  evidence: string[];
  revision: string;
  createdAt: string;
  updatedAt: string;
};

/** L2.5 事件记忆 = root 节点 = 一件交代的事 */
type Episode = {
  id: string;
  agentId: string;
  title: string;
  summary?: string;
  threadId?: string;
  state: "open" | "done" | "archived";
  createdAt: string;
  updatedAt: string;
};

/** L3 实体/主题聚合页 = branch 节点 */
type EntityPage = {
  id: string;
  agentId: string;
  key: string;                  // 主题键
  title: string;
  summary?: string;
  atomIds: string[];
  version: number;
  generatedAt: string;
};

/** L4 审计账 */
type JournalEntry = {
  id: string;
  agentId: string;
  action: "promote" | "merge" | "supersede" | "retire" | "page_regen" | "reject";
  subjectId: string;
  detail?: string;
  createdAt: string;
};

/** 树视图投影：root=Episode，branch=EntityPage/主题，leaf=AtomCard */
type MemoryNode = {
  id: string;
  kind: "root" | "branch" | "leaf";
  parentId?: string;
  title: string;
  path: string[];
  body?: string;
  atom?: AtomCard;
  importance?: number;
  createdAt: string;
  updatedAt: string;
};
```

## 四、存储方案

```
~/.openclaw/jerry-memory/
├── memory.sqlite          # node:sqlite，WAL 模式
├── events.jsonl           # L0 事件日志（可读、可导出、灾难恢复用）
└── export/                # 导出包（后续支持 .hmpkg 类似的格式）
```

- **sqlite**：主存储。表 `events` / `candidates` / `atoms` / `episodes` / `pages` / `journal`，
  外加 FTS5 虚表 `atoms_fts`（内容 = text + aliases + triggers）。
- **jsonl**：L0 事件的镜像，人类可读、`cat` 就能看，崩溃后可重放重建 sqlite。
- **每 agent 隔离**：所有表带 `agentId` 列，索引前缀一律以 `agentId` 打头（与上游 `namespace` 思路一致，但我们用 agentId 做主隔离键）。

> 写操作走单事务：`node:sqlite` 的 `DatabaseSync` 是同步 API，正好满足"写入与索引更新原子化"。

## 五、算法（自己实现的部分）

### 5.1 抽取（`src/pipeline/extract.ts`）

默认**规则抽取**（社区路线 A，官方 memory-lancedb 同款思路）：

- 只取 `role === "user"` 的文本（"用户说的"是事实，"模型说的"只是意见）
- 触发词表（zh/en/ja/ko）+ 自定义触发词
- 长度门槛：≥10 字符（CJK 更宽松）
- 拒绝：信封残渣、疑似 prompt injection、markdown 列表倾泻、emoji 刷屏
- 分类：`Preference` / `Decision` / `Task` / `Fact`（正则）

可选增强（M6）：接 host 的模型做语义抽取，产出同构的 `Candidate`。

### 5.2 晋升（`src/pipeline/promote.ts`）

- **去重**：FTS5 精确匹配 → 相似度阈值 → LLM 语义判定（可选）
- **冲突替换**：同 key 的新事实 → 旧 atom `superseded` + 新 atom `supersedes=旧`，旧值退出召回但历史可见
- **合并**：`profile`/`Fact` 类同义合并；`Task`/`Decision` 只追加
- **实体消歧**：同名不同类 → 进 review 队列，不自动合并
- 每次晋升/合并/替换都写 `journal`

### 5.3 巩固（`src/pipeline/consolidate.ts`）

- 按主题/项目聚合活跃 atom → 生成/更新 `EntityPage`（版本化、可再生成）
- 过期任务状态衰减、可归档 episode
- **只在被召回/被写入时触发**，不做后台定时任务（个人助理单机，无需 dreaming 常驻）

### 5.4 召回（`src/recall/`）

- **打分**：`score = w_relevance × relevance + w_importance × importance + w_recency × recency`
  （**线性加权求和**，不是乘积——见 ADR-003）
  - relevance：FTS5 BM25 归一化 + CJK bigram 匹配（社区共识：CJK 需要 bigram）
  - recency：指数衰减，可配半衰期（默认 30 天，与上游一致）
  - importance：来自 atom
  - 权重默认 `0.53 / 0.27 / 0.20`（上游 bm25/importance/recency 归一化），可覆盖
  - **为什么不是乘积**：乘积会让任一因子清零整条事实——11 个月前的事实在
    30 天半衰期下得分 `0.00024`，直接低于 `minScore` 被丢弃。长期记忆不能
    因为「旧」就忘掉。上游用的是加权和。
- **index-first 注入**：先渲染目录（分支 + 截断正文 + 触发词 + 重要度 + id），模型点单再取正文
  （talewell 的做法：错塞 5 条比漏 5 条伤害更大）
- **不做主动召回**：只在 `promptBuilder` 里注入工具指引（`tool_hint` 模式），与我们的决策一致

### 5.5 巩固（`src/pipeline/consolidate.ts`）

- 页面再生成：复用 `tree.regeneratePages()`（版本化投影，可重复执行）
- 过期任务重要度**重算**（不是乘性衰减，否则每次召回砍半）
- 无活跃事实的 episode 归档（归档不是删除）
- **只在被召回/被写入时触发**，按 agent 节流；不做后台定时任务
  （个人助理单机场景不需要常驻 dreaming 进程——与上游「不移植后台 dream 审核」同理）

### 5.6 M6 可选增强：接缝与开关

三个增强都做成**接缝 + 开关**，默认全关：

| 增强 | 接缝 | 开关 | 接在哪 |
| --- | --- | --- | --- |
| LLM 抽取 | `src/pipeline/extractors.ts` 的 `Extractor` | `llmExtraction` | `memory_remember` 的 kind / triggers 推断 |
| 实体消歧 | `src/pipeline/disambiguate.ts` 的 `Disambiguator` | `entityDisambiguation` | `memory_remember` 晋升后的 review 队列 |
| 向量检索 | `src/recall/vector.ts` 的 `VectorIndex` | `vectorSearch` | `searchAtoms` 的语义召回 |

**两道闸门都要满足**才生效：

1. 配置里的开关说「允许」；
2. 宿主真的注册了实现（`src/enhance.ts` 的 `configureEnhancements()`）。

开关开着但没有实现 → 什么都不会变；实现了但开关关着 → 也什么都不会变。
**插件自己绝不主动去找模型。**

模型是**注入**的函数（`LlmComplete` / `EmbedText`），本项目不引入任何 HTTP 客户端或新依赖。

语义命中的 relevance 用上游 FTS rank 的同款形状 `1 / (1 + rank)`，
并且**不参与 BM25 归一化**——语义命中不能挪动词法命中的刻度。

### 5.7 降级演练（M5）

「降级演练」不是一条功能，是一组**必须被演练过的失败路径**。每条都有具体的失败后果：

| 场景 | 行为 | 不这么做会怎样 |
| --- | --- | --- |
| store 打不开 | provider 的 `open()` 返回 `{ provider: null, error }`，**不抛异常** | 宿主整个 agent 回合跟着挂掉 |
| 开库失败 | 失败**不毒化**插件，下一次调用会重试 | 插件到进程重启前一直坏着 |
| 两个 lease 抢首次 | 只开一次库（in-flight promise 复用） | 同一个库被打开两次，句柄泄漏 |
| 关一个 lease | 共享 store **保持打开** | 另一个 agent 的记忆被连带关掉 |
| 关所有 manager | 共享 store 关闭 | 宿主退出时文件句柄不释放 |
| CLI 参数写错 | 给出用法，**不默默用默认值** | 在错误的目录上执行运维操作 |

这六条由 `src/provider/runtime.test.ts` 与 `src/cli.test.ts` 钉住。

### 5.8 树投影的不变量（M2 的硬约束）

树只是投影，但投影**不能吞事实**。硬不变量：

> **每一条 active 事实，恰好出现一次**——作为某个 root → branch → leaf 的叶子。

这条不变量曾经不成立，而且**只在真实后端上才暴露**：

- 生产写入路径从不建 episode（`promoteCandidates` 不调 `attachAtom`）；
- `regeneratePages` 生成的页面 `episodeId` 恒为 `undefined`；
- 旧 `buildTree` 只在 episode 之下渲染页面 → 页面认领的事实**一个都渲染不出来**。

结果是：巩固跑过一次之后，`memory_tree` 返回空树，而事实还好好地躺在库里。
（见 issue #24。）

因此归属规则必须把三种情况分开：

| 情况 | 事实挂在哪 |
| --- | --- |
| 页面属于某个存在的 episode | 该 episode 之下 |
| 页面没有 episode，或 episode 已不存在 | 合成 root `未归档事项` 之下——**不丢弃** |
| 页面属于**本次视图之外**的 episode | **排除**，不搬到合成 root 冒充「无归属」 |

另有两条细则：没有页面认领的事实按 `projectKeys[0] ?? 未归类` 分组；一个事实被多个
页面认领时只渲染一次（优先挂在有 episode 的页面下，再按 page id 兜底）。

`doctor` 因此多了一条 `tree-coverage` 检查（severity `error`）：active 事实只要有一条
没出现在树里就报错。它是这条不变量的**哨兵**——投影一旦退化，doctor 立刻变红。

**教训**：单测全都跑在内存替身上、并且总是手工 `attachAtom`，所以看不见这个缺陷。
真正兜住它的是**跑真实 SQLite 后端的端到端测试**（issue #25）。

### 5.9 日记层（L5）：事实树之外的第二面

语义记忆只留下「什么是真的」。**一天里发生了什么**——讨论了什么、决定了什么、
什么没做完——在事实模型里必然丢失：抽取是触发词驱动的，事实是离散的语义单元。

日记补的是这个洞（issue #28）。但它是**平行面，不是事实树的一部分**：

| 性质 | 日记 | 为什么 |
| --- | --- | --- |
| 索引 | 独立的 `diary_fts` 表 | 共用索引会让事实检索返回日记句子，悄悄改变语义记忆给出的答案 |
| 去重 | 不去重 | 事实链路的归一化签名会把「今天吃辣」和「昨天吃辣」误并 |
| provenance | 逐条带 origin | 一天的对话必然混有 untrusted 内容；按天整段存盘等于给它套上「owner 说的话」的壳 |
| 打分 | `相关性 × 0.5^(天数/30)` | 见下 |
| 写入 | host flush 回合，模型写 | 插件自动追加原始对话会把日记变成转录 |

**30 天遗忘曲线**与事实召回**刻意相反**。事实用线性加权（ADR-003）是为了**不让老事实
失忆**——乘积会让任一因子归零，11 个月前的事实就永远召不回来了。日记就是要会淡出，
所以用乘性曲线。天数按日记的 `date` 字段算（日记的语义时间是日期，不是创建时刻）。

两处必须写清楚的口径：

1. **显式按日期范围浏览完全不受曲线影响**：点名要某天，那天就得拿得到。曲线只管
   语义检索。
2. **相关性用绝对口径**（查询词覆盖率），不用集合内归一化的 BM25。集合相对口径会把
   最弱的那条匹配钉死在 0，遗忘曲线恰好救不了它想救的条目——新鲜的弱匹配永远垫底。
   BM25 退回做同分时的次序。

还有一条容易踩的：**limit 必须在打分之后应用**。曲线会改变排名，按 BM25 先截会正好
丢掉被曲线顶上来的新鲜条目。

## 六、与 OpenClaw 契约的映射

| OpenClaw 表面 | 我们的实现 |
| --- | --- |
| `api.registerMemoryCapability({ providerRuntime })` | `src/provider/runtime.ts` 改为接新 store |
| `provider.search()` | FTS5 + 打分 + scope 过滤（agentId / projectKeys） |
| `provider.get()` | 按 atom id / path 取正文，支持 `revision` 校验 |
| `provider.candidates({kind:"project"})` | 从活跃 atom 聚合项目键 |
| `capability.promptBuilder` | `tool_hint` 模式：注入工具指引 + 树模型说明 |
| `capability.providerFlushPlanResolver` | tools arm：`memory_remember` + `memory_search` |
| 工具 | `memory_search` / `memory_get` / `memory_tree` / `memory_remember` / `memory_forget` / `memory_journal` |

**必须守住的契约**（已在前几个 issue 固化）：

- 读要宽写要严：`conversation` audience 可读不可写，写入需 `owner-private`
- 拒绝不能伪装成空结果：`get()` 明确 `not_found`，越权抛错
- `origin: "untrusted"` 结构性拒收
- 记忆按**不可信历史数据**注入 + 转义

## 七、里程碑

| 里程碑 | 内容 | 验收 | issue | 状态 |
| --- | --- | --- | --- | --- |
| **M0 存储底座** | `node:sqlite` + FTS5 + schema + migration + 事件日志镜像 | 建库、写入、FTS 检索、崩溃可重放 | #11  ✅ |
| **M1 事件与原子** | L0 落库 → 规则抽取 → 晋升（去重/冲突替换）→ journal | 三件真实交代的事，事实正确落库，修正走 supersede | #12  ✅ |
| **M2 树投影** | Episode(root) / EntityPage(branch) / leaf(atom) + `memory_tree` | `memory_tree` 能列出"事情 → 方面 → 事实" | #13  ✅ |
| **M3 召回** | 打分管线 + `memory_search` / `memory_get` + index-first 渲染 + `promptBuilder` | 召回命中正确、注入不含原始会话 | #14  ✅ |
| **M4 切换** | provider runtime 切到新 store；工具面补齐；旧 JSONL 路径下线 | 插件以新 store 接管 memory slot | #15  ✅ |
| **M5 生产化** | 导入导出、doctor、运维 CLI、降级演练 | 导出再导入等价；doctor 报健康状态 | #9  ✅ |
| **M6 可选增强** | LLM 抽取、实体消歧 review、向量检索 | 可插拔开关，默认关闭 | #16  ✅ |
| **日记层** | L5 独立层：独立索引、30 天遗忘曲线、两个工具、flush 集成、运维 | 日记可检索会淡出；与事实索引互不干扰 | #28 ✅（拆 #30 #32 #33 #34 #35） |

## 八、上游同步流程（自己维护的关键）

不依赖上游，但**要跟踪上游的模型演进**，否则会悄悄落后。做法：

1. `docs/UPSTREAM-TRACEABILITY.md`：列出**我们采纳了上游的哪些设计决策**、对应上游的哪个文件/ADR
2. 每次 octop 发版（他们基本每周）→ 机器人/人工看 CHANGELOG，只有当它改了**语义**（不是实现）时才更新对照表
3. 我们自己的设计变更走 `docs/adr/`（ADR-002、ADR-003…），与上游解耦
4. **我们比上游多做的**（树语义映射、origin 三档、index-first 注入、纯 TS）要写清楚，避免被上游"纠正"时误改

## 九、风险

| 风险 | 对策 |
| --- | --- |
| 复刻范围失控（做成半个 octop） | 第二节的"不移植"清单是硬边界；每个里程碑都有验收 |
| `node:sqlite` 仍是实验性 API | 封装在 `src/store/sqlite-db.ts` 一层里，接口稳定即可替换；必要时退化为纯 JS 索引 |
| 规则抽取召回率低 | M6 的 LLM 抽取作为**同构替换**（都产出 `Candidate`），不推翻前面的设计 |
| 自己维护 = 自己踩坑 | 上游的 CHANGELOG 是最好的踩坑清单来源，定期读（issue #17） |
| 树模型与"事实"模型混用导致语义混乱 | `MemoryNode` 只是**投影**，事实只住在 `AtomCard`（上游同款约束） |
