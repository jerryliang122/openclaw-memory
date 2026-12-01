# 吸收 octop-memory 的方案（决策稿）

日期：2026-12-01 ｜ 适用项目：`jerry-memory`
对方项目：<https://github.com/TencentCloud/octop-memory>（v1.0.7，2026-11-26）
对方 OpenClaw 插件：`plugins/openclaw/octopmemory`（v0.9.0，**未发布到 npm**）

---

## ADR-001：路线已决策为「纯 TS 移植，自主维护」

**状态**：已决策（2026-12-01，由 jerryliang 拍板） ｜ 记录 issue：#2

**决策**：不引入 octop-memory 的 Python 运行时（放弃路线 B 桥接），在 TypeScript 里自主实现
它的记忆模型，并由我们自己长期维护。上游 octop-memory 从"运行时依赖"降级为
**设计参考 + 开发期对照基线**。

**理由**：

1. **零外部运行时**——插件只依赖 Node，不依赖 Python 3.12、SQLite FTS5 的系统级安装、
   也不依赖一个未发 npm、需源码 build 的 0.9.0 插件。
2. **技术前提已验证**——Node 24 内置 `node:sqlite` **自带 FTS5**（SQLite 3.53.4，本机实测通过），
   检索能力不需要原生扩展，也不需要 npm 编译。
3. **维护权在自己手里**——不跟上游的发布节奏、bridge 协议漂移、Python 版本绑定绑定。
4. **保留最大价值**——吸收的是它的**模型设计**（六层记忆模型 + tool_hint 召回范式），
   这部分与语言无关，自己实现即可。

**代价（已知并接受）**：六层模型里的抽取/晋升/巩固/冲突替换需要自己写，上游踩过的坑要自己再踩一遍。
用 `docs/UPSTREAM-TRACEABILITY.md` 跟踪上游语义变更来对冲。

**落地文档**：[docs/TS-PORT-DESIGN.md](TS-PORT-DESIGN.md)（数据模型、存储、算法、里程碑 M0–M6）

> 本文其余部分保留为**决策前的分析记录**（四路线对比、风险登记册），保留价值在于说明
> "为什么否掉 B 桥接"，但**执行以 TS-PORT-DESIGN.md 与 issue #11–#17 为准**。

---

## 0. 决策前的分析（已被 ADR-001 取代，保留供追溯）

**当时的结论**：可以吸收，但应该吸收「模型层 + 协议层」，不要吸收「代码层」——除非确认要用 Python 运行时。
推荐路线是 B（桥接）为主、C（纯 TS 移植）为退路。

**现在的选择**：直接走 C（纯 TS 移植），不设 B 阶段。


---

## 1. 决策所需的事实清单

| 维度 | octop-memory 现状 | 对我们的含义 |
| --- | --- | --- |
| 语言/运行时 | Python **>= 3.12**，核心零依赖（stdlib + SQLite/FTS5） | 我们目前是纯 TS/Node；引入它 = 引入 Python 运行时 |
| 许可证 | **MIT**（Copyright (c) 2026 orcakit） | 允许吸收/改造，需保留版权声明 |
| 我们的许可证 | MIT | 双向兼容，无授权障碍 |
| PyPI | `octop-memory` **1.0.7**（2026-11-26），发布活跃 | 上游不是死项目，可依赖 |
| npm | **`@octop-memory/openclaw` 不存在**（404） | ⚠️ 官方插件**没发 npm**，只能从 git 源码 build（`dist/` 不在仓库里） |
| 插件版本 | 0.9.0（未到 1.0） | ⚠️ 插件侧 API 可能继续变 |
| host 兼容下限 | `pluginApi: >=2026.4.11` | ✅ **比我们的 11.10 更宽**，引入它不破坏我们的版本目标 |
| 工具面 | `memory_search`、`memory_get`（**没有写入工具**） | ⚠️ "让模型自己记东西" 需要我们自己补工具 |
| 召回模式 | `tool_hint` 默认 / `hybrid` 可选 | ✅ **正好符合 jerryliang「不主动召回、指示模型」的诉求** |
| LLM 依赖 | 自动抽取+晋升需要配 `llm.endpoint`；不配则只有手动存 + 词法搜 | 可先用零 LLM 路径跑通 |
| 配置档 | `balanced / low_latency / proactive / privacy / archive / eval` | `proactive` 才主动召回，其余偏保守 |
| 存储 | SQLite（默认）/ PostgreSQL；向量索引 experimental、默认关 | 后端可选，向量别指望 |
| 数据可移植 | JSONL export/import + `.hmpkg` portable 包 | ✅ 未来切换存储实现有出路 |

---

## 2. 四条吸收路线

### A. 直接依赖（官方插件当黑盒）

不写代码，装他们的插件、配 namespace、启用 slot。

- **jerry-memory 的定位变成**「配置 + 运维 + 未来可能的定制 fork」
- ✅ 上手最快、能力最全（抽取/晋升/冲突替换/journal 审计/实体页/多宿主）
- ❌ 我们完全受制于一个**未发 npm、需源码 build、0.9.0** 的插件
- ❌ 工具面缺写入工具，模型无法主动"记下来"
- ❌ 我们自己的树语义（root=交代的事）无处安放

### B. 桥接（我们的 TS 插件 + 他们的 Python runtime）—— **推荐**

`jerry-memory` 仍是 OpenClaw 侧唯一入口，内部 spawn `octopmemory-bridge` 子进程，
用它的 `capture / extract / promote / memory_search / memory_get / stats` 方法。

- ✅ 保住"属于我自己 agents 的专属插件"的定位：id、工具面、提示词、树语义都是我们的
- ✅ 复用它最贵的部分：抽取、晋升、冲突替换、实体页再生成、journal 审计
- ✅ 我们自己补齐它缺的：写入工具、树视图、按"交代的事"组织
- ⚠️ 依赖一个 Python 环境（uv/pipx 隔离）+ 一个子进程
- ⚠️ 桥接协议没有版本承诺，要 pin 版本并做契约测试

### C. 纯 TS 移植（用它们的模型重写存储层）

在 jerry-memory 里用 TS 实现同样的数据模型。

- ✅ 纯 Node，无 Python，无子进程，部署最简单
- ✅ 完全掌控存储格式与检索算法
- ❌ 工作量最大：6 层 pipeline（抽取/晋升/页面/episode/生命周期）+ 冲突替换 + journal + 实体消歧
- ❌ 上游 1.0.x 每周迭代，移植会长期落后

### D. Fork / vendor（把 Python 源码收进我们仓库）

**不推荐。** 双语言维护、双发布链、双依赖树，且 MIT 要求保留其版权声明。

### 对比

| | A 依赖 | **B 桥接** | C 移植 | D vendor |
| --- | --- | --- | --- | --- |
| 上手速度 | 1 天 | 3-5 天 | 3-6 周 | 1-2 周 |
| 能力上限 | 高 | 高 | 中高 | 高 |
| 长期维护成本 | 低（跟随上游） | 中（协议漂移） | 高（自己追） | 最高 |
| 依赖负担 | Python + 源码 build | Python | 无 | Python + 源码 |
| 定制自由度 | 低 | **高** | 最高 | 高 |
| 对"专属插件"定位的契合 | 低 | **高** | 高 | 中 |
| 退出成本 | 低 | 中（模型可移植） | 高 | 高 |

---

## 3. 分阶段计划

### Phase 0 · 决策试点（0.5–1 天）

**目标**：用最小成本确认 Python 路线在你的机器上可行，以及它的实际能力边界。

动作：

```bash
# 1. Python 环境
uv tool install 'octop-memory[cli]'        # 或 pipx install 'octop-memory[cli]'
octopmemory-bridge --probe                 # 验证 SQLite/FTS5 可用
octop-memory --db ./probe.sqlite --namespace probe memory store --content "leo 不吃辣"
octop-memory --db ./probe.sqlite --namespace probe memory tree     # 看树长什么样
octop-memory --db ./probe.sqlite --namespace probe recall "辣"

# 2. 从 git 构建 OpenClaw 插件
git clone --depth 1 https://github.com/TencentCloud/octop-memory
cd octop-memory/plugins/openclaw/octopmemory && npm ci && npm run build && npm pack
openclaw plugins install npm-pack:/path/octop-memory-openclaw-0.9.0.tgz --force
# 3. 把 slot 让给它，看它接管后 /learn、压缩前 flush、memory_search 是否正常
```

产出：一份**能力实测表**（哪些能用、哪些要 LLM、哪些是 0.9.0 的坑）。
验收：`octopmemory-bridge --probe` 通过；`memory tree` 能打印出树；OpenClaw 侧 `memory_search` 能返回带 path 的结果。
**退出条件**：若 Python 3.12 装不上 / FTS5 不可用 / 构建失败 → 直接跳到 Phase 4（纯 TS 路线），不要在依赖上纠缠。

### Phase 1 · 桥接打通（3–5 天）

**目标**：jerry-memory 以桥接方式跑起来，成为 slot owner。

动作：

1. 新增 `src/bridge/`：spawn `octopmemory-bridge`，实现 handshake + 请求/响应封装 + 超时 + 崩溃重启。
2. `providerRuntime.open()` 里做一次 `handshake`，把 `namespace` / `agentId` / `threadId` 映射到 bridge 参数。
   - namespace 约定：`jerry__<agentId>`
   - threadId：复用 OpenClaw 的 `sessionKey`（对齐他们的 thread 语义）
3. `search()` / `get()` 直接透传到 bridge 的 `memory_search` / `memory_get`，并把 `path`（如 `atom/<id>.md`）映射成 `MemoryReference`。
4. `promptBuilder` 用 **tool_hint** 模式（抄他们的做法）：只注入工具指引，不查库。
5. 工具面：`memory_search`、`memory_get`（schema 逐字抄 memory-core 的）、**外加我们自己的**：
   - `memory_remember` → bridge `capture`/`store`（补上他们缺的写入工具）
   - `memory_tree` → bridge `memory tree` 的 JSON 形态（列子树）
   - `memory_forget` → retire
6. 契约测试：锁一个 bridge 版本，对每个方法做 golden 测试（他们协议没版本承诺，必须自己锁）。

产出：可用的 jerry-memory v0.2（桥接版）。
验收：连续 20 轮真实对话后，`memory_search` 能召回本轮之前交代的事实；`memory_tree` 能列出"事情"。

### Phase 2 · 模型对齐（3–5 天）

**目标**：把 octop 的六层模型**翻译成我们的树语义**，并补上我们比他们强的地方。

要吸收的模型（对应我们的数据模型）：

| octop | 我们的对应 | 动作 |
| --- | --- | --- |
| `RawEvent` (L0) | 会话原文 | 直接用他们的 capture，我们只做 turnRef 映射 |
| `Candidate` (L1) | 待晋升事实 | 不自建，直接用 |
| `AtomCard` (L2) | **leaf 节点的事实本体** | 映射到我们的 `fact` 字段（保留 atom_id） |
| `Episode` (L2.5) | **root 节点 = 一件交代的事** | ⚠️ 语义互换：他们的 episode 变成我们的 root |
| `EntityPage` (L3) | branch 节点 = 主题/方面 | 用 entity/page 做 branch 的聚合视图 |
| `journal` (L4) | 我们的变更日志 | 保留他们的 journal，暴露 `memory_journal` 工具 |
| `root→branch→leaf` | **我们的树** | 叶子引用 atom_id，事实不复制（和 talewell 的 supersede 语义一致） |

我们比他们强、应该保留/新增的：

- `origin`（owner / agent / **untrusted**）三档分级 —— 他们有 provenance 但我们要更硬的拒收
- `aliases` / `triggers` —— talewell 式的词法命中面扩展
- `supersededBy` 链 —— 事实修正的历史可见
- `importance` 参与召回打分
- root 节点的**状态与时间线**（这件事进行到哪）—— 这是个人助理最需要的

产出：jerry-memory v0.3，树语义落地。
验收：用三件真实"交代的事"做端到端：交代 → 事实落到对应 root → 下次 `memory_tree` 能看到 → 模型用 `memory_search` 找得到。

### Phase 3 · 生产化（3–5 天）

- 插件 `compat` / `minHostVersion` 与上游版本对齐；把 `octop-memory` 的版本 pin 进 config
- 迁移工具：`jerry-memory import`（从我们的旧 JSONL / 从 octop JSONL / `.hmpkg` 导入）
- 回滚：切换 slot owner 一条命令；保留旧 JSONL 不删
- 运维 CLI：`jerry-memory status / tree / recall / forget / export / doctor`
- 健康检查：bridge 存活、FTS5 可用、抽取积压深度、LLM endpoint 可达性
- 失败模式演练：bridge 崩溃（子进程自动重启）、Python 缺失（插件降级为 disabled 并明确报错，不静默）

### Phase 4 · 退路：纯 TS 移植（仅当 Phase 0/1 判定 Python 不可接受时启动）

按 Phase 2 的数据模型在 TS 里实现 L0–L3 的最小可用子集：
`MemoryNode` 树 + 事实原子 + supersede 链 + 正则抽取 + index-first 召回 + origin 拒收。
**不实现** LLM 抽取、实体页再生成、向量检索、journal 全量审计（对应社区的"第一梯队"能力即可）。

---

## 4. 风险登记册

| # | 风险 | 影响 | 对策 |
| --- | --- | --- | --- |
| 1 | 官方 OpenClaw 插件**未发 npm**，需源码 build | 安装不可复现、易踩构建坑 | Phase 0 就验证；接受后自行 build + tarball 固化进我们的发布流程 |
| 2 | 插件 0.9.0，bridge 协议无版本承诺 | 上游升级可能静默破坏 | pin `octop-memory` 版本；写 golden 契约测试；升级前跑测试 |
| 3 | Python 3.12 + SQLite FTS5 硬依赖 | 换机器/换环境就挂 | Phase 0 早验；`--probe` 做安装期检查；失败即明确报错不静默降级 |
| 4 | 抽取/晋升需 LLM endpoint | 不配就只有手动存 + 词法搜 | 先用零 LLM 路径跑通；LLM 作为可选增强 |
| 5 | 两个上游依赖（openclaw + octop-memory）版本漂移 | 升级组合爆炸 | 单一 lock 文件 + 兼容矩阵文档；每次升级跑契约测试 |
| 6 | 语义错位：他们的 episode ≠ 我们的 root | 映射错了树就是乱的 | Phase 2 明确对照表 + 端到端验收用例 |
| 7 | 许可证 | 低 | MIT 双向兼容；改造时保留 `Copyright (c) 2026 orcakit` 声明，写进 NOTICE |
| 8 | 桥接子进程崩溃/泄漏 | 记忆功能间歇失效 | 惰性启动 + 健康检查 + 自动重启 + 显式降级 |

---

## 5. 需要你拍板的三个决定

1. **运行环境能否接受 Python 3.12+？**（决定 A/B 是否可行；不能接受就直接走 Phase 4）
2. **是否需要跨工具共享同一份记忆？**（Claude Code / Codex / Cursor / DSH —— 他们有 `plugins/harness` 一行安装；
   如果需要，Python runtime 几乎必须上，A 路线价值最大；如果不需要，Bridge 的 Python 依赖就只为 OpenClaw 服务，可以再想想）
3. **是否接受「官方插件未发 npm、需源码构建」的运维负担？**（影响是否走 A；走 B 我们可以自己 build 固化，负担可控）

---

## 6. 一句话建议

**先花一天做 Phase 0，把「能不能跑」这件事问清楚；同时把 Phase 4 的纯 TS 兜底方案留着。**
吸收的重点是他们的**六层记忆模型 + tool_hint 召回范式**，而不是他们的 Python 代码——
这样既拿到 6 层 pipeline 的能力（我们短期内写不出来），又保住「jerry-memory 是我自己的 agents 专属插件」的定位，
还留了一条不背 Python 债的退路。
