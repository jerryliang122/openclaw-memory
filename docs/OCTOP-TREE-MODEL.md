# octop-memory 的树形记忆模型（研读笔记）

来源：<https://github.com/TencentCloud/octop-memory/tree/main>（v1.0.7）
研读范围：README、docs/agent/GLOSSARY.md、docs/agent/PROJECT_MAP.md、
plugins/openclaw/octopmemory/{README.md,src/index.ts,src/prompt-section.ts,src/auto-recall.ts}

---

## 一、结论：核心确实是 `root → branch → leaf`

三处原文佐证：

> **🌳 Structured organization** — `AtomCard` facts, `EntityPage` summaries, `Episode` records,
> and a **`root → branch → leaf` memory tree** keep context navigable.
> （README, Highlights 表）

> | root / branch / leaf | Organization-tree levels; leaves reference facts through `atom_id` |
> （GLOSSARY.md）

> `root → branch → leaf` is an **organization tree**; leaf `atom_id` projects the canonical
> assertion **without a second fact copy**.
> （PROJECT_MAP.md, "Long-term memory flow"）

CLI 里有对应命令：

```bash
octop-memory --db ./demo.sqlite --namespace demo memory tree
```

## 二、但它把三个维度拆开了——这是最值得学的地方

```
RawEvent ──extraction──→ Candidate ──promotion──→ AtomCard ──dirty/regeneration──→ EntityPage
    └──episode extraction──→ Episode                └──atom_id reference──→ tree leaf
```

| 层 | 对象 | 是什么 | 类比 |
| --- | --- | --- | --- |
| L0 | `RawEvent` | 不可变的原始证据（会话片段） | 原料 |
| L1 | `Candidate` | 抽取结果，待审核/晋升，带证据引用 | 待定稿的事实 |
| L2 | `AtomCard` | **规范化事实**；修正 = 追加后继卡 + 旧卡失效 | 事实本体 |
| L2.5 | `Episode` | **事件记忆**，带绝对时间（UTC aware） | "这件事发生过" |
| L3 | `Entity` / `EntityPage` | 实体锚点 / 版本化、可再生的汇总页 | 主题的浓缩视图 |
| L4 | `journal` | 业务决策与生命周期记录（不是全量 SQL 日志） | 审计账 |

**三个正交维度**：

1. **事实本体** = `AtomCard`——事实住在这里，有 id、可被引用、可被修正、可被退役。
2. **事件 / 由头** = `Episode`——事情本身，带时间线。
3. **组织结构** = `root → branch → leaf`——**事实放在哪**，叶子只是 `atom_id` 引用，不复制事实。

关键约束（PROJECT_MAP）：

> Facts live canonically in `AtomCard`; tree leaves reference atoms without copying facts.

以及 PROJECT_MAP 的操作表：

| 操作 | 落点 |
| --- | --- |
| 显式存一条事实 `Memory.store()` | 直接创建 `RawEvent`/`Candidate`/`AtomCard` + 一个 **leaf 引用** |
| 基础事实检索 `Memory.recall()` | 返回 **atom-backed tree leaves**（带树路径的叶子） |

另外它还有一层 **thread**（线程）概念：`memory_search` 请求里带 `thread_id`
（`ctx.threadId || ctx.sessionId`），CLI 有 `thread` 子命令，并有 thread cache / thread cleanup。
**thread = 会话线索，tree = 知识组织**，两者不混。

## 三、对 jerry-memory 最关键的一条移植点：他们的默认召回就是"指示模型"

`plugins/openclaw/octopmemory/src/prompt-section.ts`：

```ts
export const DEFAULT_RECALL_MODE: RecallMode = "tool_hint";
const DEFAULT_MAX_PROMPT_CHARS = 1200;

// OpenClaw's current promptBuilder contract is synchronous, so this module
// deliberately does NOT call the Python bridge. Actual recall content normally
// flows through `memory_search` / `memory_get`; when future hosts prefetch
// recall results before prompt build, this builder can render those results
// into the hybrid prompt section.
```

也就是：

| 模式 | 行为 |
| --- | --- |
| `off` | 不注入任何东西 |
| **`tool_hint`（默认）** | 只在系统提示里注入 `## Memory Recall` + 工具使用指引，**不主动查库** |
| `hybrid` | 异步预取召回结果（`atomOnly: true`），再渲染进提示 |

**这正好就是 jerryliang 说的"自动召回可以不必，我们可以指示模型"。**
实现成本远低于 `before_prompt_build` 钩子路线，而且行为更可控。

第二个可抄的点——**工具 schema 逐字复制官方 memory-core**：

```ts
// Tool schemas — verbatim copies of memory-core's MemorySearchSchema /
// MemoryGetSchema (extensions/memory-core/index.ts) so any host that
// already supports memory-core's contract keeps working with us.
```

保证任何支持 memory-core 契约的 host 都能无缝用上这个插件的工具。

第三个可抄的点——**引用用虚拟路径**，让模型能回溯：

```
atom/<id>.md   page/<id>.md   raw/<date>/<id>.md   memory/<date>.md
```

并且有独立的引用策略开关 `citationsMode: "off"`（host 不要路径和行号时就不提）。

## 四、它整体是怎么搭的（OpenClaw 侧）

`plugins/openclaw/octopmemory/src/index.ts` 的架构注释：

```
┌─────────────────────────────────────────────────────────────┐
│ OpenClaw host                                               │
│  ├── promptBuilder ─────► sync prompt section               │
│  ├── flushPlanResolver ─► static (flush-plan.ts, sync)      │
│  ├── memory_search tool ─► Python bridge (search recall)    │
│  ├── memory_get tool ────► Python bridge (path projection)  │
│  └── agent_end hook ────► Python bridge (D52-C capture)     │
└─────────────────────────────────────────────────────────────┘
                     │ stdin/stdout JSON-RPC
                     ▼
          octopmemory-bridge (Python)
                     ▼
          octop-memory SQLite store
```

- **kind: "memory"**，独占 `plugins.slots.memory`（Replace 模式，2026-06-04 锁定）。
- Python bridge 是**子进程**，首次工具/钩子调用时才惰性启动，插件注册不阻塞。
- promptBuilder 与 flushPlanResolver 都是**同步、静态**的，不走 bridge。
- 召回是 **atom-only**（`atomOnly: true`）：自动召回只注入规范化事实，
  **不把原始会话和页面摘要当兜底塞进提示**。
- 治理上：**人工文档（`USER.md` / `MEMORY.md`）优先级高于自动抽取**，
  冲突时旧 atom 软退役 + 生成替换用的 review candidate + 留 journal 痕迹。

## 五、对 jerry-memory 树形模型的启发

### 5.1 该抄的

1. **树只做索引，事实住在原子卡上**——避免同一事实在多个节点存多份、修正时改不干净。
2. **叶子带路径**（`root › branch › leaf`），模型拿到结果就知道"这件事的哪个方面"。
3. **保留 Episode/thread 这一层**：个人助理交代的每件事是有起点和结论的，
   光有事实树会丢"这件事进行到哪了"。
4. **recall 默认 tool_hint**：不主动召回，只在提示里告诉模型有哪些工具、怎么用。
5. **人工文档优先**：用户手写的 `MEMORY.md` / `USER.md` 覆盖自动抽取的结果。

### 5.2 该改的（jerryliang 的个人助理场景）

octop 的树是**组织树**（知识放哪），而 jerryliang 描述的是**任务树**（事情的由头与分支）。
两者可以合并：

```
root   = 一件交代的事（Episode / task）
  branch = 这件事的一个方面（子任务、阶段）
    leaf = 从这件事里沉淀出的事实（Atom）
```

这样：
- 事实天然带"出处"——它属于哪件事，而不是漂浮的标签。
- 事实可以被修正（改当前值 + 保留历史），和 talewell 的 supersede 语义一致。
- 召回时先定位到"事"，再取"事实"，比全局相似度搜索更符合个人助理的用法。
- 同一件事的多次会话可以挂在同一个 root 下，形成时间线。

### 5.3 jerry-memory 树形数据模型草案

```ts
type MemoryNode = {
  id: string;
  parentId: string | null;          // null = root
  kind: "root" | "branch" | "leaf";
  title: string;                    // 人类可读，注入提示时用
  path: string[];                   // ["订餐厅", "忌口"]
  body?: string;                    // 分支/根的说明
  fact?: {                          // 叶子才有
    text: string;
    origin: "owner" | "agent" | "untrusted";
    importance: number;             // 0..1
    aliases?: string[];
    triggers?: string[];
    tags?: string[];
    projectKeys?: string[];
    turnRef?: string;               // 可追溯到具体会话
    supersededBy?: string;          // 被修正后指向后继
  };
  createdAt: string;
  updatedAt: string;
  revision: string;
};
```

工具面（沿用 memory-core 的 schema 命名，便于兼容）：

| 工具 | 作用 |
| --- | --- |
| `memory_search` | 按 query 搜事实与节点，返回带 path 的命中 |
| `memory_get` | 按 path / id 取节点正文 |
| `memory_tree` | 列某节点的子树（目录式浏览） |
| `memory_remember` | 写一条事实，可指定挂到哪个节点下 |
| `memory_forget` | 退役一条事实或一个分支 |

`promptBuilder` 用 `tool_hint` 模式，注入类似：

```
## Memory Recall
记忆以树形组织：root 是一件交代的事，branch 是它的方面，leaf 是沉淀的事实。
- 先用 memory_tree 看有哪些事（root）
- 再用 memory_search 找相关事实
- 用 memory_get 取正文
```

### 5.4 落地顺序建议

1. **树形 store**：`MemoryNode` + 父子索引 + path 计算（替换现在的扁平 JSONL）。
2. **promptBuilder（tool_hint）** + 四个工具——这一步做完，"树"就能被模型用起来，
   不需要任何主动召回钩子。
3. **`agent_end` 捕获**：把会话里的用户陈述挂到当前活跃 root 下。
4. **压缩前 flush**：沿用现在的 `providerFlushPlanResolver`（tools arm）。
5. 之后再谈向量检索、巩固、衰减。

## 六、注意事项

- octop-memory 的 OpenClaw 插件是 **Python 后端 + JSON-RPC bridge 子进程**，
  依赖 Python 3.12+ 与 SQLite FTS5；jerry-memory 是纯 TS 插件，路线不同，
  抄的是**模型设计**不是架构实现。
- octop 的向量检索是 **experimental**，默认不开，真实 Chroma/Qdrant 集成未验证。
- octop 的 `Memory.store()` 显式存事实**不需要模型调用**，可作为无 LLM 路径的基线。
