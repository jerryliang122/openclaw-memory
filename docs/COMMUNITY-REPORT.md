# OpenClaw 记忆管理生态调研报告

调研日期：2026-12-01 ｜ 调研对象：`jerry-memory` 骨架的对照参考

## 一、调研方法与样本

| 来源 | 样本量 | 方式 |
| --- | --- | --- |
| npm registry | 搜索 `openclaw memory` 命中 77k，筛出 **25+ 个** memory 插件包 | `registry.npmjs.org` 搜索 API + 逐包元数据 |
| GitHub | `openclaw memory plugin` 搜索命中 **381 个**仓库，按 star 排序 | GitHub Search API |
| 源码解包 | **6 个**代表性包（官方 lancedb、hindsight、mem0、everos、memory-braid、next-wiki） | `npm pack` + 解包读取 `dist/*.js`、`openclaw.plugin.json` |
| 官方文档 | `sdk-overview/memory-and-context`、`manifest`、`sdk-setup`、`memory-lancedb` | docs.openclaw.ai + 仓库 `docs/` |

解包样本的 `openclaw.plugin.json` 与 `dist/index.js` 均已逐行核对，下文结论均来自实际代码，不是 README 转述。

---

## 二、生态地图：六个流派

### A. 向量库派（LanceDB 系）—— 事实标准

| 项目 | Star | 特点 |
| --- | --- | --- |
| [`CortexReach/memory-lancedb-pro`](https://github.com/CortexReach/memory-lancedb-pro) | **4446** ⭐（723 fork） | 混合检索（Vector + BM25）+ cross-encoder 重排 + Weibull 遗忘曲线 + 6 类 LLM 抽取 + 多作用域隔离 |
| [`@openclaw/memory-lancedb`](https://www.npmjs.com/package/@openclaw/memory-lancedb) | 官方 | auto-recall / auto-capture / 向量检索，`peer: >=2026.11.13` |
| `openclaw-memory-alibaba-local` | npm | 本地 LanceDB + DashScope embedding + node-llama-cpp 本地推理 |
| `openclaw-memory-alibaba-mysql` / `@tablestore/...` | npm | 阿里云 RDS MySQL 向量 / TableStore |

**这是社区默认选择**，4446 star 远超其他 memory 项目。原因：OpenClaw 官方文档直接把 `memory-lancedb` 当作外部插件范例。

### B. 云服务 / 托管派

`@memtensor/memos-cloud-openclaw-plugin`（373⭐）、`@everos-ai/openclaw-plugin`（EverOS，3.0.4）、
`@shareclz/openclaw-mem0-plugin`（mem0，1.1.7）、`@etzelm/openclaw-memory-hindsight`（0.11.0）、
`@mysten-incubation/oc-memwal`（Walrus 加密去中心化）、`@alicloud-ai-search/openclaw-memory`（REST）、
`supermemoryai/openclaw-supermemory`、`mem9-ai/mem9`、`activeloopai/hivemind`。

特点：记忆存服务端的控制面，插件只是薄适配层；普遍提供 API key + org/project/user 多级作用域。

### C. Markdown / 文件优先派 —— 与我们的骨架同源

| 项目 | Star | 特点 |
| --- | --- | --- |
| [`LeoYeAI/talewell`](https://github.com/LeoYeAI/talewell) | 548 ⭐ | **一条记录 = 一个文件，每次写入 = 一次 git commit**。检索纯本地确定性打分（相关性 × 时间衰减 × 重要度），无向量库无 API key。提出 provenance 分级：`owner`（用户陈述）可存，`untrusted`（网页/工具输出/他人）**结构性拒绝**。同时是 MCP server 和 OpenClaw plugin |
| [`OpenBMB/ClawXMemory`](https://github.com/OpenBMB/ClawXMemory) | 50 ⭐ | 清华 THUNLP 等联合开发。**markdown-first + SQLite 只存运行时状态**。三层记忆：user-profile.md / project.meta.md / Project+Feedback 文件。Dream 阶段重组合并，**模型引导召回**（先判断要不要记忆 → 选一个最相关项目 → 只加载选中证据） |
| `zilliztech/memsearch` | — | 跨平台（Claude Code/Codex/OpenClaw…）语义记忆 + "Skills from Memory"（把重复工作流蒸馏成可安装 skill，第三层程序性记忆） |
| `ElonAug7/Mnemosyne...` | — | 四层纯 Markdown 存储，复合线索公式排序，**无 embedding 无向量库** |
| `ob-labs/memory-powermem` | 32 ⭐ | 智能抽取 + **Ebbinghaus 遗忘曲线**召回 + 多 agent 隔离 |
| `thedotmack/claude-mem` | — | capture → compress → reinject |

**这条线的核心主张**：可审计、可回滚、可 `cat` 出来看，比向量库更重要。

### D. 图 / 知识图谱派

`johnymontana/openclaw-neo4j-agent-memory-plugin`（35⭐，short-term + long-term + reasoning 三层图）、
`memorycrystal/memorycrystal`（向量索引的知识图谱）、`NeoLi00/memX`（400⭐，graph-memory + embeddings）。

### E. 治理 / 控制面派

`aetna000/atmem`（2.3.18，host-neutral "Agent Black Box" + **可逆 shadow mode** + provenance receipts + 审计面板）、
`@memoryrelay/plugin-memoryrelay-ai`（22 个工具 + pinned ICM context）。

### F. 官方内置

`memory-core`（内置 slot 默认 owner）+ Active Memory（自动召回）+ dreaming（夜间整理）+ `memory-wiki`。
**注意**：官方文档明确 dreaming 是独立能力，不属于 provider runtime；选别的 memory 插件不会自动继承 dreaming。

---

## 三、真实代码里的 SDK 用法（解包统计）

对 6 个解包样本 grep `dist/*.js` 的结果：

| SDK 表面 | lancedb | hindsight | mem0 | everos | memory-braid | next-wiki |
| --- | --- | --- | --- | --- | --- | --- |
| `registerMemoryCapability` | ✅ | ✅×2 | ❌ | ✅ | ❌ | ❌ |
| `providerRuntime` | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ |
| `flushPlanResolver` | ❌ | — | ❌ | ✅（旧 file arm） | ❌ | ❌ |
| `providerFlushPlanResolver` | ❌ | ✅ | ❌ | ❌ | ❌ | ❌ |
| `registerMemoryPromptSupplement` | ❌ | ✅×3 | ❌ | ❌ | ❌ | ❌ |
| `registerMemoryCorpusSupplement` | ❌ | ✅×3 | ❌ | ❌ | ❌ | ❌ |
| `registerLearnContribution` | ❌ | ✅×3 | ❌ | ❌ | ❌ | ❌ |
| `recallToolNames` | ❌ | ✅ | ❌ | ❌ | ❌ | ❌ |
| `publicArtifacts` | ✅ | ❌ | ❌ | ✅ | ❌ | ❌ |
| `api.on(...)` 生命周期钩子 | ✅×3 | ✅×4 | ✅×2 | — | — | — |
| `registerCli` | ✅ | ✅ | ✅ | — | — | — |

**结论**：只用 `registerMemoryCapability` 是最小可用形态；成熟插件普遍再叠 **hooks（自动召回/自动捕获）+ CLI + prompt/corpus supplement**。

### 3.1 manifest 写法是全行业共识

```json
{
  "id": "memory-lancedb",
  "kind": "memory",
  "categories": ["memory"],
  "contracts": { "tools": ["memory_forget", "memory_recall", "memory_store"] },
  "toolMetadata": { "memory_store": { "sideEffecting": true } },
  "activation": { "onStartup": false, "onCommands": ["ltm"] },
  "uiHints": { "embedding.apiKey": { "sensitive": true } }
}
```

- `kind: "memory"` 放在 **manifest**（runtime `kind` 已于 2026-07-25 废弃，移除门槛 2026-10-01）——**我们做对了**。
- `contracts.tools` 必须列全，否则 host 无法在不加载 runtime 的情况下发现工具归属。
- `toolMetadata.<tool>.sideEffecting: true` 标注写类工具——**我们漏了**。
- `uiHints` 标 `sensitive: true` 处理密钥——**我们漏了**（我们暂时无密钥，但 `dataDir` 之类也该给 hint）。

### 3.2 自动召回：主流是 `before_prompt_build` 钩子，不是 provider runtime

官方 `memory-lancedb` 的实际写法（`dist/index.js:334`）：

```js
api.on("before_prompt_build", async (event, ctx) => {
  if (isIncognitoSessionKey(ctx.sessionKey)) return;          // 1. 隐身会话跳过
  if (!currentCfg.autoRecall) return;
  const toolAuthority = ctx.toolAuthority;
  if (!toolAuthority) return;                                  // 2. 无 turn 权限 → 不召回
  toolAuthority.assertActive();                                // 3. 校验权限仍有效
  if (!toolAuthority.allows("memory_recall")) return;          // 4. 工具策略不允许 → 跳过
  const recall = await recallOperation.result;                 // 5. 带超时的召回
  toolAuthority.assertActive();                                // 6. await 之后再校验一次
  return { prependContext: context };                          // 7. 注入而非拼进 user message
}, { requiresToolAuthority: true });
```

同时内置了：**召回冷却**（失败后 N 秒内不再试）、**超时上限**（超时跳过注入，避免拖慢 agent 启动）、**结果条数上限**。

### 3.3 自动捕获：`agent_end` + 按会话游标的去重队列

```js
api.on("agent_end", async (event, ctx) => {
  if (captureStopped || !ctx.agentId?.trim() || !event.success || !event.messages?.length) return;
  const cursorKey = ctx.sessionKey ? `${agentId}:${ctx.sessionKey}` : agentId;
  await enqueueKeyedTask({ tails: autoCaptureTasks, key: cursorKey, task: async () => {
    const session = autoCaptureSessions.get(cursorKey) ?? { messages: [], completedTexts: new Set() };
    // prepareAutoCaptureMessages：只取新增消息，已处理的文本用 Set 去重
  }});
});
api.on("session_end", ...)   // 清理会话缓存
```

要点：**不阻塞响应**（`enqueueKeyedTask` 后台跑）、**同一会话串行**、**已捕获文本去重**、**失败不抛**。

### 3.4 工具命名：没有统一标准，但 `memory_*` 是事实前缀

| 插件 | 工具 |
| --- | --- |
| 官方 memory-lancedb | `memory_recall` / `memory_store` / `memory_forget` |
| mem0 插件 | `memory_search` / `memory_store` / `memory_get` / `memory_list` / `memory_forget` |
| hindsight | `hindsight_recall` / `hindsight_retain` / `hindsight_reflect` / `memory_search` / `memory_get` |
| talewell | `memory_recall` / `memory_index` / `memory_get` / `memory_remember` / `memory_forget` / `memory_graph` |
| memX / memsearch | 自有前缀 |

**`memory_forget`（删除）是共识里最常被漏掉的一个** —— 有了写入就必须有删除。

### 3.5 slot 角色：owner / sidecar / backend 三种

hindsight 是唯一把三种都做全的：

```js
// 作为被动后端加载时
if (api.registrationMode === "memory-backend") {
  api.registerMemoryCapability({ providerRuntime: createHindsightProviderRuntime({ store: true }) });
  return;   // 只保留 providerRuntime，工具/钩子/CLI 全部关闭
}
// 作为 slot owner 被拒绝时
api.logger.error("host refused the memory capability ... this plugin owns plugins.slots.memory but serves no memory runtime");
```

**"被拒绝就大声报错，不要假装自己是 sidecar"** —— 这条判断标准很值得抄。

### 3.6 新版 host 的能力：`capabilities.store` 与 `params.backends`

hindsight 的 provider runtime 里：

```js
capabilities: {
  sources: ["memory"], pagination: false, candidates: [], projectFilter: false,
  ...(storeBank ? { store: true } : {}),   // 仅当 lease 是可写 bank 时才声明
}
provider.store = async (request) => ({ status: "stored", reference } | { status: "rejected", reason });
```

以及 `params.backends`（融合其它 memory 后端，RRF 融合，`RRF_K = 60`）。

**注意**：我在 11.10 / 11.13 的 `MemoryProviderCapabilities` 类型里**没有** `store` 字段，11.10 的 `MemoryProviderOpenParams` 也**没有** `backends`。这两个是更新的 host 能力。hindsight 的写法是**条件声明 + 特性探测**——正好是跨版本兼容该有的样子。

---

## 四、社区共识（可以直接抄的 12 条）

1. **manifest 声明 `kind: "memory"`，独占 `plugins.slots.memory`**。
2. **`contracts.tools` 列全 + `toolMetadata.sideEffecting` 标注写操作**。
3. **存储后端可插拔**（LanceDB / SQLite / Markdown / pgvector / Neo4j / 云服务），但检索结果必须是 provider-neutral 的 `MemoryProviderHandle`。
4. **按 agent 隔离是硬要求**，多数实现还额外做 user / project / session 多级作用域。
5. **自动召回用 `before_prompt_build`，自动捕获用 `agent_end`**，且都要 `toolAuthority.assertActive()`。
6. **召回必须有时限和冷却**，宁可这一轮不注入，也不能拖慢 agent 启动。
7. **写入要有幂等键**，避免重试产生重复记忆（hindsight 用 "同 bank 同文本同文档 → 覆盖自己"）。
8. **遗忘/删除是必备工具**，并且要有衰减策略（Weibull / Ebbinghaus）。
9. **先纯文本再 embedding**：社区有明显一派坚持"不用向量库也能用"，用确定性打分（相关性 × 衰减 × 重要度）+ Markdown/git 存储。
10. **可审计性被高度看重**：文件、git 历史、provenance 分级、shadow mode、审计面板。
11. **manifest 里给 `uiHints`**，密钥标 `sensitive`，用 SecretRef 而不是明文。
12. **CLI 是标配**：`ltm`、`hindsight`、`memory` 等，供人工巡检和排障。

---

## 五、jerry-memory 现状差距

| 维度 | 社区主流 | jerry-memory 现状 | 差距 |
| --- | --- | --- | --- |
| manifest 写法 | kind/categories/contracts/toolMetadata/uiHints | kind/categories/contracts ✅ | 缺 `toolMetadata`、`uiHints` |
| provider runtime | `providerRuntime` | ✅ 已用，且类型全派生自公开契约 | 领先（版本兼容性好） |
| 自动召回 | `before_prompt_build` 钩子 | ❌ 未实现 | **最大缺口** |
| 自动捕获 | `agent_end` 钩子 | 只有 `providerFlushPlanResolver`（压缩前） | 缺日常捕获 |
| 工具 | recall/store/get/forget/list | recall/remember | 缺 forget / get |
| 召回质量 | 向量+BM25+重排，或确定性打分 | 纯词法 token 重合 | 中等（可接受，先跑起来） |
| 作用域 | agent + user/project | agent only | 够用，可后加 |
| 遗忘 | 衰减/删除 | ❌ | 缺 |
| CLI | 有 | 只有 gateway method | 可后加 |
| 存储 | 向量库/Markdown | JSONL | 文件优先派，方向正确 |

**客观说**：jerry-memory 目前处于"能编译、能注册、契约正确"的骨架状态，**功能上落后于社区中位数**。真正的差距集中在三件事：**自动召回钩子、自动捕获钩子、遗忘工具**。

---

## 六、踩坑记录（社区踩过的坑，别再踩）

1. **钩子名迁移**：`before_agent_start` 已废弃 → `before_prompt_build`。社区里 `shareclz/openclaw-mem0-plugin` 至今还在用废弃的 `before_agent_start`（`dist/index.js:4218`），这是明确的反面样本。
2. **AVX 崩溃**：LanceDB 原生向量检索在不支持 AVX2 的 Linux x64 上会 `SIGILL`（memory-lancedb-pro issue #419/#644），需 `retrieval.disableNativeCosine` 或纯 JS cosine 回退。
3. **peerDependencies 普遍缺失**：抽样的 12 个包里，`@shareclz/openclaw-mem0-plugin`、`@mysten-incubation/oc-memwal`、`memory-braid` 的 peer 是 `{}`，`openclaw-memory-alibaba-local` / `openclaw-memory-decay` 是 `"*"`。**host 的安装兼容性判定看的是 `package.json#openclaw.compat.pluginApi`，不是 peerDependencies**——我们把两者都写对了。
4. **slot 抢占**：安装新 memory 插件会把原 owner 禁用并告警；被抢占了还在跑的插件应当大声报错而不是静默降级。
5. **嵌入服务静默失败**：API key 缺失/超时不报错，召回质量悄悄归零。必须像官方 lancedb 那样做健康检查 + 冷却 + 降级日志。
6. **tool 缺 `label`**：host 的 `AnyAgentTool` 要求 `label` 字段，缺了在 11.10 直接编译不过（我们第一版就踩了，已修）。
7. **runtime `kind` 已废弃**：必须在 manifest 写，新版 host 会因为 runtime `kind` 触发额外加载路径。

---

## 七、给 jerry-memory 的建议路线（按优先级）

**P0 —— 让它真的记得住（对齐社区中位数）**
1. 加 `api.on("before_prompt_build")` 自动召回：带 `requiresToolAuthority`、`toolAuthority.assertActive()`、超时、冷却、条数上限、`prependContext` 注入。
2. 加 `api.on("agent_end")` 自动捕获：后台 `enqueueKeyedTask`、按 `${agentId}:${sessionKey}` 串行、`completedTexts` 去重、失败不抛。
3. 加 `memory_forget` 工具 + `memory_get` 工具（与现有 `memory_recall`/`memory_remember` 并列）。
4. manifest 补 `toolMetadata`（写类工具 `sideEffecting: true`）和 `uiHints`。

**P1 —— 检索质量**
5. `MemoryStore` 接口加 `delete(id)` / `update(id)`；JSONL 实现改为"最新一条覆盖同 id"。
6. 确定性打分升级：`相关性 × 时间衰减 × 重要度`（talewell / powermem 的公式），保留"无向量库也能用"这条本地优先路线。
7. 保留 `MemoryStore` 可插拔，为将来换 LanceDB / sqlite-vec 留口。

**P2 —— 治理与可运维**
8. `memory_forget` 之外加"按 tag/project 批量清理"。
9. 加 CLI（`jerry-memory` 或 `jm` 子命令：status / list / search / forget / export）。
10. 记录 provenance 字段（`source` 已有，再补 `origin: owner | agent | untrusted`），untrusted 来源默认不落盘——talewell 的结构性拒绝是最值得抄的安全设计。

**P3 —— 版本策略**
11. 保持 `>=2026.11.10` 下限，但每次升级 host 后重跑三版本类型自检（脚本化）。
12. 若要用 `capabilities.store` / `params.backends`（融合其它 memory 插件），必须**先提升下限版本**并做特性探测。

---

## 八、参考链接

- 官方 memory slot 契约：<https://docs.openclaw.ai/plugins/sdk-overview/memory-and-context>
- 官方 manifest 规范：<https://docs.openclaw.ai/plugins/manifest>
- 官方外部范例：`@openclaw/memory-lancedb`
- 社区 star 榜：<https://github.com/CortexReach/memory-lancedb-pro>（4446⭐）、<https://github.com/LeoYeAI/talewell>（548⭐）、<https://github.com/NeoLi00/memX>（400⭐）、<https://github.com/MemTensor/MemOS-Cloud-OpenClaw-Plugin>（373⭐）
- 策展清单：<https://github.com/alvinreal/awesome-openclaw>（"Memory & Context Systems" 章节）
- 本地优先两篇值得读：<https://github.com/OpenBMB/ClawXMemory>（模型引导召回）、<https://github.com/LeoYeAI/talewell>（git-backed + provenance）
