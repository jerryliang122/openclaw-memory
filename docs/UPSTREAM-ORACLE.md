# 上游行为观测记录（oracle）

> 用途：**用上游的真实行为校准我们的实现**，避免"按文档想象"导致语义偏差。
> 上游：<https://github.com/TencentCloud/octop-memory>（`octop-memory==1.0.7`，Python 3.12）
> 观测环境：开发机，未接入任何 LLM（因此 LLM 抽取路径无法运行——这本身是一条结论）

---

## 一、怎么复现

```bash
uv tool install 'octop-memory[cli]'
export PATH="$HOME/.local/bin:$PATH"

# 建库 + 存事实
octop-memory --db ./oracle.sqlite --namespace oracle memory store \
  --content "leo 不吃辣" --topic "订餐厅" --level leaf

# 看树
octop-memory --db ./oracle.sqlite --namespace oracle memory tree

# 召回
octop-memory --db ./oracle.sqlite --namespace oracle memory recall "辣"
octop-memory --db ./oracle.sqlite --namespace oracle --json memory recall "辣"
```

---

## 二、观测结论

### 2.1 树结构长什么样

`memory tree` 的输出是**缩进树**，叶子用 `└── ` 前缀，兄弟节点之间空一行：

```
leo 不吃辣 [订餐厅] (leaf) <08b0e689-196f-4f0c-916b-2bb690b81c21>

订餐厅这件事 [订餐厅] (root) <0b27e92b-b3f8-4ee9-9cec-5b84068b1579>

忌口方面 [忌口] (branch) <98a4918c-a150-4b72-8713-32231049567c>

项目A [项目A] (root) <7c67a9ae-557e-4861-90ec-5bff6cc212b9>
`-- 子方面 [子方面] (branch) <29d70245-cb8b-4cfe-b7c7-f9ee54d1d64a>
    `-- 叶子事实 [叶子] (leaf) <a719cd06-c92a-4bd9-b0af-1c329418d75c>
```

每行格式：`<content> [<topic>] (<level>) <uuid>`。

**关键观测**：

1. **只有显式传 `--parent` 才形成父子关系。** 不传 `--parent` 的节点 `parent_id` 是 `null`，
   即使 `--level root` 也不会自动成为别人的父节点。**树是显式构造的，不是自动归位的。**
   → 这与我们「root 的自动归位」是**有意不同**（见 `docs/UPSTREAM-TRACEABILITY.md` 第二节）。

2. **level 与 parent 是两个独立字段。** `--level root` 只是标记层级，不建立父子关系。
   我们的 `MemoryNode.kind` 把两者合成一个字段（root/branch/leaf），
   父子关系靠 `parentId` 表达——语义等价。

3. **JSON 形态的节点**（`--json memory recall`）字段为：
   `id` / `parent_id` / `level` / `content` / `topic` / `conversation_id` / `created_at` / `updated_at` / `metadata`。
   → 我们的 `MemoryNode` 用 `id` / `parentId` / `kind` / `title` / `path`，语义对应。

### 2.2 recall 的排序与截断

- 默认 `--limit 5`。
- 中文查询「辣」能命中「leo 不吃辣」——**上游的检索对 CJK 有效**。
  （它的 FTS5 索引怎么建的见 §2.5。）
- **注意一个坑**：`--json memory recall "忌口"` 返回 `{"nodes": []}`，
  而不带 `--json` 的同一查询返回了结果。原因是**「忌口」是 branch 的 topic，不是 leaf 的 content**，
  JSON 模式只返回 leaf 节点（`nodes` 数组），文本模式则会把 branch 也列出来。
  → 我们的 `memory_search` 必须明确：**只召回 leaf（事实）**，branch/root 只由 `memory_tree` 暴露。
  这是上游给的一个明确信号。

### 2.3 冲突替换后旧值的表现 —— ⚠️ 与我们的设计不同

**实测**：先存「leo 不吃辣」，再存「leo 不吃香菜」（同 topic `订餐厅`，同 level leaf）：

```
octop-memory memory store --content "leo 不吃香菜" --topic "订餐厅" --level leaf
```

结果：

```
$ octop-memory memory tree
leo 不吃辣 [订餐厅] (leaf) <08b0e689...>
leo 不吃香菜 [订餐厅] (leaf) <65552fbd...>     ← 两个都还在！

$ octop-memory atom list
9b887732  [medium/high  ]  entity=03e65ea7  leo 不吃香菜
746b267a  [medium/high  ]  entity=03e65ea7  leo 不吃辣

$ octop-memory memory recall "辣"
leo 不吃辣 [订餐厅]                             ← 旧值仍可召回
$ octop-memory memory recall "香菜"
leo 不吃香菜 [订餐厅]                           ← 新值也可召回
```

**结论**：`memory store` 这条**显式写入路径不做冲突替换**——两个值并存、都可召回。

原因在 journal 里写得很清楚：

```
2026-12-01T10:23:04 promote by user cand=aa034a48 atom=9b887732 ent=03e65ea7
  Manual Memory.store() write promoted directly to AtomCard.
```

`Memory.store()` 是**绕过候选队列直接晋升成 AtomCard** 的快捷路径，
它不做去重也不做冲突替换。

**冲突替换发生在候选晋升路径上**（`candidate promote`，5-check worker），
不在 store 路径上。→ **我们必须区分这两条路径**：
`memory_remember` 工具（显式写入）走哪条语义，需要在 issue #5 里明确。
当前设计里显式写入也走去重+supersede，是**我们比上游更严格**的地方。

### 2.4 journal 记了什么

`journal list` 的每行格式：

```
<ISO 时间>  <action>  by <actor>  cand=<candidate_id> atom=<atom_id> ent=<entity_id>  <detail>
```

观测到的 action 只有 `promote`，detail 是人可读的解释。

**journal 是业务决策记录，不是全量 SQL 日志**——每次写入都留一条，
包括 `Manual Memory.store()` 这种直接晋升。

### 2.5 抽取路径需要 LLM（我们的规则抽取是有意取舍）

```
$ octop-memory candidate extract --session sess-oracle-1
candidate extraction LLM call failed
LLMClientError: no LLM backend configured — install host LLM adapter or pass --dev-llm to use Ollama
```

**上游的 L1 抽取完全依赖 LLM**（生产环境由 OpenClaw/Hermes host adapter 注入 LLM client，
开发期可以用 `--dev-llm=ollama:qwen3:4b`）。

我们第一版走**规则抽取**（社区路线 A，官方 memory-lancedb 同款思路），LLM 抽取放到 M6 作为**同构替换**。
这个取舍在上游这里得到了印证：上游没有 LLM 就完全跑不动抽取，而我们的规则抽取零依赖、行为可预测。

### 2.6 晋升的 5-check 规则（权威来源）

来源：`octop_memory/pipeline/promotion/checks.py`（v1.0.7）

| # | 检查 | 语义 | 结果 kind |
| --- | --- | --- | --- |
| 1 | `check_value` | 候选值本身是否合法 | `drop` |
| 2 | `check_evidence` | 是否有原始事件证据支撑 | `drop` |
| 3 | `check_entity` | 能否解析出实体 | `drop` / `review` |
| 4 | `check_duplicate` | 是否与已有 atom 重复 | `merge` |
| 5 | `check_conflict` | 是否与已有 atom **直接矛盾** | `conflict` → `review` |

**去重（check 4）的真实规则**：

- 用 **assertion signature**（归一化后的断言签名）做**精确匹配**，不是相似度阈值。
- 先在**同 entity 内**找（上限 200 条），找不到再**全局**扫。
- 全局扫**只对 `User` 实体类型生效**——因为 User 是单例，同一个事实不该在多个 User entity 下重复存；
  而 Project / Person 下同一断言可以合法地各存一份。
- 语义级去重不在 check 4，而在 `consolidate` 里用 LLM 的 `same_assertion` 判定。

**冲突（check 5）的真实规则 —— 这是最重要的一条**：

> Pure-rule signal: **same entity + overlapping subject + opposite negation polarity**.
> 比较新候选断言与同 entity 下已有 atom 的 **negation flag**，
> 只有当两者**共享 ≥3 个有意义的 token** 且**否定极性相反**时，才判定为 conflict。

否定词表（`_NEGATION_TOKENS`）：

- 中文：`不` `没` `别` `勿` `暂不`
- 英文：`not` `won't` `wont` `no `（带尾空格，避免误匹配 noise/norm）`avoid` `never` `don't` `dont` `isn't` `isnt` `aren't` `arent`

「有意义的重叠」（`_shares_meaningful_overlap`）：

- 分词：ASCII 按空白切 + **CJK 按单字切**
- 去掉中英文停用词（中文如 `的/了/是/在/我/你/他/她/我们/他们/和/与/或/也/都/就/要/把/对/用/被/让/给`；
  英文如 `the/a/an/is/are/was/were/be/to/of/for/and/or/but/in/on/at/by/with/i/you/he/she/we/they/it/this/that/these/those`）
- **重叠数 ≥ 3** 才算同一个话题

上游注释里那句自我评价很关键：

> Conservative — we'd rather **miss a true conflict** than flag two unrelated atoms.

---

## 三、我们该怎么用这些观测

### 3.1 必须跟的

1. **冲突判定用「否定极性翻转」，不用「主语键」**——这是上游最核心的语义。
   「leo 不吃辣」→「leo 不吃香菜」**不是**极性翻转（都是 NEG），上游不会判为 conflict；
   而「leo 不吃辣」→「leo 吃辣」才是。
   ⚠️ **我们正在实现的 promote.ts 用的是「subject key 相同但值不同」的启发式，与上游不同。**
   需要决定：是跟上游（否定极性翻转），还是保留我们的启发式并在文档里记为「有意不同」。

2. **去重用精确签名匹配 + 停用词过滤的内容 token 重叠**，而不是相似度阈值。
   上游明确认为语义去重属于 `consolidate`（LLM 阶段），不在晋升里做。

3. **停用词表要抄**——它直接决定「≥3 个有意义 token 重叠」的判定，
   不去停用词会把「我住在杭州」和「我工作在杭州」误判成冲突。

### 3.2 有意不同的（已在 `docs/UPSTREAM-TRACEABILITY.md` 第二节登记）

1. **显式写入路径也走去重 + supersede**——上游的 `memory store` 不做（§2.3）。
2. **root 自动归位**——上游要求显式 `--parent`（§2.1）。
3. **我们用 `importance` 参与打分**，上游的 importance 只是 atom 上的一个属性。

### 3.3 待定（需要 issue 决策）

- **冲突判定规则二选一**：跟上游的否定极性翻转，还是保留我们的 subject-key 启发式？
  两者语义差别很大：我们的启发式会把「leo 不吃辣」→「leo 不吃香菜」判成 conflict（值变了），
  上游不会。这直接决定「事实被修正」这件事怎么判定——
  而这恰恰是 jerryliang 场景里最常见的操作（「我以前忌辣，现在不忌了」）。

---

## 四、对照断言（防止我们实现漂移）

以下几条可以直接写成我们测试里的固定断言：

| 断言 | 来源 |
| --- | --- |
| `memory_search` 只返回 leaf，不返回 branch/root | §2.2 |
| 中文查询「辣」能命中「leo 不吃辣」 | §2.2 |
| 默认 limit 为 5 | §2.2 |
| 显式写入后的旧值**是否**退出召回 —— 我们与上游不同，按我们的设计断言 | §2.3 |
| 「leo 不吃辣」与「leo 不吃香菜」**不是**冲突（极性相同）—— 若我们跟上游 | §2.6 |
| 「leo 不吃辣」与「leo 吃辣」**是**冲突（极性相反）—— 若我们跟上游 | §2.6 |
| 「我住在杭州」与「我工作在杭州」**不是**冲突（去停用词后重叠 < 3） | §2.6 |

---

## 相关文档

- `docs/UPSTREAM-TRACEABILITY.md` — 采纳/差异对照表与复查清单
- `docs/TS-PORT-DESIGN.md` — 当前执行文档
- `docs/OCTOP-TREE-MODEL.md` — 上游树形模型研读笔记
- issue #1 — 本记录
