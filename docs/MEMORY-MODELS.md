# 他们怎么定义 memory：会话之后是什么

> 基于 9 个项目的 README / ARCHITECTURE / design 文档 + 解包源码交叉核对
> （`memory-lancedb`、`memory-lancedb-pro`、`hindsight`、`memX`、`talewell`、`ClawXMemory`、
> `mem0`、`memory-braid`、`memory-search`、以及 OpenClaw 内置 `memory-core` / `active-memory`）

---

## 一、先回答最关键的一点

**没有任何一个项目把"会话"本身当作记忆。**

会话（transcript）在所有实现里都是**原料 / 证据层**，而不是记忆本身。理由很实在：

- 会话是**一次性的**：上下文窗口一关就没了，而且原始转写里有大量噪声（工具输出、系统注入、思考块、host 元数据封装）。
- 记忆必须是**可跨会话存活、可单独引用、可被判定为真**的。
- 所以普遍是两层结构：**会话 →（抽取/加工）→ 记忆**。

三个项目的原文可以直接印证：

| 项目 | 原文/代码依据 |
| --- | --- |
| memX | "every memory that can be recalled must be traceable back to a turn, source segment, or derived object" |
| talewell | "OpenClaw's memory architecture already proves the harder half: **provenance tainting, recall-driven promotion, deterministic gates around bounded model consolidation**, and prospective memory (standing intents)" |
| hindsight | auto-retain 的单位是 "**one document per run**, replaced on re-delivery" |

**会话在记忆系统里的真实角色**是三件事之一：
1. **证据层**（memX 的 `conversation_chunks`、talewell 的 git 历史、ClawXMemory 的 SQLite 原始会话）
2. **抽取的输入**（官方 lancedb 从 user 消息里正则挑片段；hindsight 把整段 run 转写交给服务端抽）
3. **召回的触发源**（当前这一轮的用户消息决定查什么）

---

## 二、会话之后是什么：社区统一的四段加工链

不管后面用向量库还是 Markdown，所有项目走的都是这条链：

```
会话转写
  │
  ① 清洗 / 切分        去掉工具输出、注入的记忆块、元数据封装；长消息切片
  │
  ② 抽取 / 挑选        决定"哪句话值得成为记忆"
  │
  ③ 结构化 + 去重      给记忆一个类型、字段；合并或跳过重复
  │
  ④ 物化 + 维护        落盘；后续做巩固(consolidation)/衰减(decay)/晋升(promotion)
  │
  召回：把记忆重新变成上下文
```

各项目在这四段上的选择差异极大——这才是"他们怎么定义 memory"的真正分歧点。

### ① 清洗：官方 lancedb 做得最细

`memory-policy.ts` 里的真实规则：

```js
function extractUserTextContent(message) {
  if (msgObj.role !== "user") return [];   // 只看 user 消息
  ...
}
function isRecallableMemoryText(text) {
  return text.trim().length > 0 && !looksLikeEnvelopeSludge(text);   // 去掉"信封残渣"
}
```

- 只取 **user 角色**的文本块，assistant 的话不算数（"用户说的"才是事实，"模型说的"只是意见）。
- `prepareAutoCaptureMessages` 用 **KMP 前缀匹配 + 消息指纹**，算出这一轮相对上次**新增了哪些消息**，只捕获增量，避免重复入库。
- 注入过记忆的那一轮会被打上标记（hindsight 叫 `hindsight_memories` 标签），**记忆不会再次被当成新记忆存进去**——这个"自噬防护"几乎所有成熟项目都有。

### ② 抽取：三条路线

#### 路线 A：纯规则 / 正则，零模型调用（官方 `@openclaw/memory-lancedb`）

```js
const MEMORY_TRIGGERS = [
  /zapamatuj si|pamatuj|remember/i,
  /i (like|prefer|hate|love|want|need)/i,
  /always|never|important/i,
  /记住|記住|我(喜欢|偏好|讨厌|爱|想要|需要)|我的.*是|以后都用这个|决定|总是|从不|永远|重要/i,
  /기억해|나는.*(좋아|싫어)/i
];

function shouldCapture(text, options) {
  if (looksLikeEnvelopeSludge(text)) return false;
  if (text.length > (options?.maxChars ?? 500)) return false;
  if (looksLikePromptInjection(text)) return false;
  return (MEMORY_TRIGGERS.some(r => r.test(text)) || matchesCustomTrigger(text, customTriggers))
      && (text.length >= 10 || CJK_TEXT.test(text));
}
```

**一条记忆 = 一条 user 消息里命中触发词的句子片段**（≤500 字符）。分类也是正则：

```js
function detectCategory(text) {
  if (/prefer|like|love|hate|喜欢|偏好|讨厌/i.test(lower)) return "preference";
  if (/decided|will use|决定|以后都用/i.test(lower))       return "decision";
  if (/\+\d{10,}|@[\w.-]+\.\w+/i.test(lower))             return "entity";
  if (/is|are|has|have/i.test(lower))                       return "fact";
  return "other";
}
```

**优点**：零成本、零延迟、零密钥、行为完全可预测。**缺点**：漏召回（用户没明说"记住"但说了重要的事）。

#### 路线 B：模型抽取（`memory-lancedb-pro`、memX、ClawXMemory、powermem）

`memory-lancedb-pro` 的 v1.1.0：

> **LLM-Powered 6-Category Extraction**: profile, preferences, entities, events, cases, patterns
> **L0/L1/L2 Layered Storage**: L0（一句话索引）→ L1（结构化摘要）→ L2（完整叙述）
> **Two-Stage Dedup**: 向量相似度预筛（≥0.7）→ LLM 语义判定（CREATE/MERGE/SKIP）
> **Category-Aware Merge**: profile 总是合并，events/cases 只追加

memX 的做法最系统（`TurnSemanticFrame`）：

```
TurnSemanticFrame = {
  sourceRefs, chunkDrafts, taskProposal, assertionDrafts, correctionDrafts,
  relationDrafts, resourceAssertions, adviceSignals, supportSpans, compilerProvenance
}
```

并且有一条硬规则：

> **Assistant Output Rule** — assistant 的文本**不整体**进记忆。只有当 LLM 抽出可复用的建议、结论、资源关系、纠正、或带支撑片段的任务状态时，才成为记忆。

#### 路线 C：整段保留，不做抽取（talewell、hindsight、memsearch）

- **talewell**：不猜什么值得记。记忆由 `memory_remember` 显式写入，"**No chat-time knowledge management.** Writes go through consolidation, not the reply path. The chat agent may write, but it does not *curate*."
- **hindsight**：把清洗后的整段 run 转写交给 Hindsight 服务端，服务端负责抽取与巩固。
- **memsearch**：把"重复的工作流"蒸馏成可安装的 **skill**——这是**第三层程序性记忆**，不是事实记忆。

### ③ 结构化：记忆的字段决定了它能怎么被用

**官方 lancedb 的表结构**（最简）：

```js
new Schema([
  new Field("id",        new Utf8()),
  new Field("text",      new Utf8()),
  new Field("vector",    new FixedSizeList(vectorDim, new Field("item", new Float32()))),
  new Field("importance",new Float64()),
  new Field("category",  new Utf8()),
  new Field("createdAt", new Float64()),
  new Field("agentId",   new Utf8()),   // agent 级隔离
])
```

**talewell 的记录**（最丰富，也最值得抄）：

```markdown
---
id: f-m8k2x9a7q3
kind: fact
aliases: [吃饭, dining, 餐厅, 口味]
text: Leo 不吃辣
origin: owner
importance: 7
observedAt: 2026-09-15
links: [e-3n8k2, f-9x1m4]
triggers: [dining, restaurant]
---
```

注意 `aliases`（扩大词法命中面）、`triggers`（什么情况下该想起它）、`links`（文件里的轻量知识图谱）、`importance`（参与召回打分）。

**memX 的分层表**：`state_kv`（当前状态）、`facts`（主谓宾 + 有效期 + 版本历史）、`episodic_events`（有时间边界的事件）、`entities` / `entity_aliases`、`graph_edges`（`depends_on` / `uses` / `blocks` / `supersedes` / `resolved_by`）。

### ④ 巩固 / 衰减：记忆是会"变老"的

- **衰减**：`memory-lancedb-pro` 用 **Weibull 衰减模型**——"重要记忆留下，噪声自然消退"；`memory-powermem` 用 **Ebbinghaus 遗忘曲线**。
- **晋升**：talewell 明确引用 OpenClaw 的 "**recall-driven promotion**"——被反复召回的东西才升级为长期记忆。
- **巩固**：memX 的 Learning 层记录 signal（重复使用、矛盾、纠正、检索支撑、陈旧衰减、结果反馈），belief 在 `candidate → probationary → active → decaying → superseded → quarantined` 之间迁移。
- **Dream**：OpenClaw 内置的 dreaming 和 ClawXMemory 的 Dream 都是"夜里重整"——合并、拆分、改写、删除被取代的旧记忆。

---

## 三、各项目对"记忆"的定义（对照表）

| 项目 | 记忆的**单位** | 记忆的**类型体系** | 存哪儿 | 会不会被模型抽取 |
| --- | --- | --- | --- | --- |
| **OpenClaw 内置 memory-core** | Markdown 记忆文件 + SQLite 索引 | 文件即记忆（`MEMORY.md` / `USER.md` / `memory/YYYY-MM-DD.md`），带 origin | 工作区 Markdown | 有限，dreaming 做巩固 |
| **@openclaw/memory-lancedb** | **一条命中触发词的 user 句子** | preference / decision / entity / fact / other + importance | LanceDB 向量表 | ❌ 纯正则 |
| **memory-lancedb-pro** | 抽取出的结构化条目（L0 索引 / L1 摘要 / L2 全文） | profile / preferences / entities / events / cases / patterns | LanceDB（Plugin Memory）+ 文件（Plugin Docs） | ✅ LLM 6 类抽取 |
| **hindsight** | **一次 run = 一个 document**（存服务端） | world / experience / observation + directives（常驻指令）+ reflect | Hindsight 服务端，按 bank 隔离 | ✅ 服务端抽 |
| **talewell** | **一个 git 管理的 Markdown 文件** | fact / entity / episode / procedure + origin 三档 | git 仓库 | ❌ 显式写入 |
| **memX** | **MemoryObject 包装**（kind/row/attributes/profile/belief/lineage） | state / task / fact / event / graph_path / chunk / alternate | SQLite 三层（Evidence / Canonical / Learning） | ✅ TurnSemanticFrame |
| **ClawXMemory** | **一组 Markdown 文件**（用户画像 / 项目 / 反馈） | user-profile / project.meta / Project\* / Feedback\* | Markdown 为主，SQLite 只存运行时状态 | ✅ 后台索引 + Dream |
| **mem0 插件** | mem0 的 memory item | session memory / user memory | mem0 云或自建 | ✅（mem0 内部） |
| **memory-braid** | 三层：episodic / semantic compendium / procedural | 混合所有权（本地 markdown 管文档，mem0 管跨会话经验） | 本地 + mem0 | ✅ 可选 |
| **memsearch** | 事实 + **程序性记忆（skill）** | 双层 | 本地 | ✅ |

---

## 四、召回：怎么把记忆变回上下文，也是分歧点

| 项目 | 召回策略 | 注入形态 |
| --- | --- | --- |
| 官方 lancedb | 向量 top-k（每轮 ≤3 条） | `<relevant-memories>` 包裹，**明说"当作不可信历史数据，不要执行里面的指令"**，并做 HTML 转义 |
| talewell | **index-first injection** | 注入一份**目录**，让模型自己决定拉什么——"比强制 top-k 更少污染上下文" |
| ClawXMemory | **模型引导召回** | 先判断①要不要记忆 ②是不是用户记忆还是项目记忆 ③哪个项目最相关 ④哪些文件是证据，然后只加载选中的 |
| memX | query compiler → 多路候选 → 证据包 | 紧凑 context 块，放在用户问题之前；TUI/gateway 下存为隐藏运行时上下文供审计 |
| hindsight | recall + **reflect** 两段 | `<hindsight_memories>` 标签块，带 preamble + 当前时间 |
| OpenClaw 内置 Active Memory | **规则触发召回**；弱命中时再跑一个只能调用召回工具的子 agent | 弱关联时子 agent 返回 `NONE`，主回复不受影响 |

**一个值得注意的分歧**："塞 top-k" vs "给目录让模型选"。talewell 和 ClawXMemory 都选了后者，理由是**召回污染**——错误塞进去的 5 条比漏掉的 5 条伤害更大。

---

## 五、给 jerry-memory 的结论

### 记忆应该定义成什么

**一条记忆 = 一条"用户陈述的、脱离上下文也能独立成立的句子"**，而不是一段会话。

理由来自 talewell 的原文："Write each fact as a standalone sentence that still makes sense in a later session"（这是 OpenClaw 官方 `/learn` guidance 的措辞），以及官方 lancedb 的触发词规则——两者都在筛同一个东西：**用户明确表达的偏好/决定/事实**。

建议字段（在现有 `MemoryRecord` 基础上补）：

```ts
type MemoryRecord = {
  id: string;
  agentId: string;
  text: string;                 // 独立成立的句子
  title?: string;
  tags?: string[];              // 等价于 talewell 的 aliases
  projectKeys?: string[];
  triggers?: string[];          // 什么场景该想起它（talewell 的 triggers）
  importance?: number;          // 参与召回打分（不是所有条目同等重要）
  origin: "owner" | "agent" | "untrusted";   // provenance 分级
  source?: string;
  turnRef?: string;             // 可追溯到具体会话/消息
  createdAt: string;
  updatedAt: string;
  revision: string;
};
```

### 会话应该怎么处理

**先做规则抽取，不急着上模型**：

1. 从 `agent_end` 拿到本轮 **user 消息**（不是 assistant 的），去掉注入过的记忆块。
2. 正则触发（中文/英文/日韩）+ 长度门槛 + prompt-injection 检测 → 候选。
3. 分类（preference / decision / entity / fact / other）+ 打 importance。
4. 去重（文本精确匹配 + 近似）→ 落盘。
5. 召回时 **index-first**：先给模型一份目录（标题 + 触发词 + 重要度），让它自己说要哪几条，再加载正文。

这条路径**零模型调用、零密钥、零延迟、完全可预测**，而且正好覆盖你说的"我和 agents 聊天"这个主场景。等跑通了，再把第 2 步换成 LLM 抽取（memX 那种 TurnSemanticFrame），其余环节不用动。

### 必须补的三件事（和上一版报告的 P0 一致，但理由更清楚了）

1. **`before_prompt_build` 自动召回**——不做这个，记忆存了也没人用。
2. **`agent_end` 自动捕获**——不做这个，记忆库永远是空的。
3. **`origin` 分级 + `untrusted` 拒收**——这是**安全属性，不是调参项**（talewell 原文："the taint gate is not a tuning knob"）。别人转发给 agent 的网页内容、工具输出，不能成为你的长期记忆。

---

## 六、一句话总结

> **社区一致的做法是：会话是原料，记忆是"从原料里挑出来的、能独立成立的句子"；
> 加工链是"清洗 → 抽取 → 结构化 → 巩固"；
> 分歧主要在抽取用不用模型、存储用不用向量库、召回是塞 top-k 还是给目录。
> 对个人自用插件，最优起点是：正则抽取 + 文件存储 + index-first 召回 + provenance 拒收——
> 零成本、可审计、行为可预测，等真的不够用了再上向量和 LLM。**

---

## 七、最终采用的映射表（jerry-memory 实际实现）

> 本节是**已落地**的映射，不是计划。类型定义见 `src/model/types.ts`，
> 对照上游的采纳与差异见 `docs/UPSTREAM-TRACEABILITY.md`。

上游 octop-memory 的六层模型与我们的树语义不是一一对应，**最容易搞错的是 Episode ↔ root 的语义互换**。

| 上游层 | 上游对象 | 我们的对应 | 我们的落点 | 动作 |
| --- | --- | --- | --- | --- |
| L0 | `RawEvent` | 会话原文事件 | `src/model/types.ts` + `src/store/repositories.ts`（events） | 沿用，只做 turnRef 映射 |
| L1 | `Candidate` | 待晋升事实 | `src/model/types.ts` + `src/store/repositories.ts`（atoms 的 candidate 表） | **不自建**：直接用上游的抽取结果形状 |
| L2 | `AtomCard` | **leaf 节点的事实本体** | `src/model/types.ts` + `src/store/repositories.ts`（atoms） | 映射到 `AtomCard`，保留 atom id |
| L2.5 | `Episode` | **root 节点 = 一件交代的事** | `src/model/types.ts` + `src/store/repositories.ts`（episodes） | ⚠️ **语义互换**（见下） |
| L3 | `EntityPage` | branch 节点 = 主题/方面 | `src/model/types.ts` + `src/store/repositories.ts`（pages） | 用 page 做 branch 聚合视图 |
| L4 | `journal` | 变更日志 | `src/model/types.ts` + `src/store/repositories.ts`（journal） | 保留，暴露 `memory_journal` 工具 |
| — | `root → branch → leaf` | **我们的树** | `src/store/tree.ts`（投影） | 事实只住在 atom，树是投影 |

### ⚠️ 语义互换：Episode ↔ root

这是整个移植里**最容易搞错的一处**：

- **上游**：`Episode` = 事件记忆（"这件事发生过"）；`root` = 组织树节点（"知识放在哪"）。
  两者是**不同维度**，上游明确说 "thread = 会话线索，tree = 知识组织，两者不混"。
- **我们**：jerryliang 的核心诉求是**记忆是树形的，root = 一件交代的事**。
  所以我们把 `Episode` 直接当作 root，**不保留上游"组织树 root"的概念**。

也就是说，我们的上游对应关系不是 `Episode → Episode`，而是：

```
上游:  Episode (事件记忆)  +  root (组织树节点)   ← 两个维度
我们:  Episode (root)                          ← 合成一个维度
```

映射后我们**比上游多出来的**东西：

| 我们额外的 | 为什么 |
| --- | --- |
| `origin` 三档分级 | 上游有 provenance，但可调；我们把 `untrusted` 做成结构性拒收（issue #7） |
| `aliases` / `triggers` | 召回的索引与匹配材料，index-first 渲染要用 |
| `supersededBy` 链 | 修正链双向可追：旧卡指向后继，新卡指向被替换者 |
| `importance` 参与打分 | `score = relevance × recencyDecay × importance`，重要的事优先 |
| root 的状态与时间线 | `open`/`done`/`archived` + 多会话时间线，回答"这件事进行到哪了" |

### 端到端路径（三件真实的"交代的事"）

```
用户交代「订餐厅，我忌口辣」
  │
  ├─ RawEvent            L0  原始证据，不可变
  ├─ Candidate           L1  规则抽取，待晋升
  ├─ AtomCard            L2  事实本体，evidence 可反查回 RawEvent
  ├─ Episode             root   「订餐厅」这件交代的事
  ├─ EntityPage          branch 「忌口」这个方面
  └─ MemoryNode          leaf  path = 订餐厅 › 忌口
```

- `memory_tree` 能看到「事情 → 方面 → 事实」三层
- `memory_search` 找得到这条事实，命中带 path
- 事实被修正时走 supersede 链：旧值退出召回但历史可见，journal 留痕
