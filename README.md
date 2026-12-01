# jerry-memory

Jerry 的专属 OpenClaw 长时记忆插件（memory slot owner）。

它接管 `plugins.slots.memory`，为每个 agent 提供独立的长期记忆：一棵「事情 → 方面 → 事实」的树，
事实只住在事实原子表里，树只是投影；召回走词法索引 + 线性加权打分，并且**由模型自己决定要什么**——
插件只在提示里给出工具指引，不主动把任何记忆塞进 prompt。

## 能力概览

| 能力 | 说明 |
| --- | --- |
| Memory slot | `kind: "memory"`，通过 `plugins.slots.memory` 选中后独占记忆槽位 |
| Provider runtime | 使用 `providerRuntime`（provider-neutral）而非旧的 file-shaped `runtime` |
| 检索 | `search` / `get` / `health` / `candidates` / `refresh`，声明 `sources: ["memory"]` |
| 工具 | 六个：`memory_search`、`memory_get`、`memory_tree`、`memory_remember`、`memory_forget`、`memory_journal` |
| 压缩前落盘 | `providerFlushPlanResolver` 走 tools arm，由 host 补齐 timing；`autoCapture` 为 `false` 时不注册 |
| `/learn` | 注册 `medium: "memory"` 的 learn contribution，落盘走 `memory_remember` |
| Gateway method | `jerry-memory.status`：只报粗粒度计数，不泄露记忆内容 |
| 运维 CLI | `npm run ops -- <status\|export\|import\|doctor\|replay>`，不启动宿主也能运维 |

## 记忆模型

```
Episode (root)        一件交代的事
  └─ EntityPage       这件事的一个方面
       └─ AtomCard    从这件事沉淀下来的事实
```

- **事实只住在 `AtomCard` 里**，树只是投影；删掉投影可以重建，事实不会丢。
- 没有 episode 的事实归到合成的 root「未归档事项」下的「未归类」分支，**不丢弃**。
- 投影的硬不变量：**每条 active 事实恰好出现一次**。`doctor` 的 `tree-coverage` 检查盯着这条。
- 每条事实带 `agentId`，查询始终在打开 lease 时绑定的 agent 范围内进行。

## 目录结构

```
src/
├── index.ts            # definePluginEntry：注册 memory capability / 工具 / learn / gateway method
├── config.ts           # 配置归一化、默认值、配置 schema（单一来源）
├── service.ts          # 共享 store 门面：一个插件一份数据库，懒加载
├── enhance.ts          # M6 可选增强的注册面（开关 + 实现，两道闸门）
├── cli.ts              # 运维 CLI（status / export / import / doctor / replay）
├── model/
│   └── types.ts        # 领域模型：AtomCard / Episode / EntityPage / MemoryNode
├── provider/
│   ├── types.ts        # 从公开的 MemoryPluginCapability 派生的类型（不依赖内部模块名）
│   ├── runtime.ts      # providerRuntime：open / close 生命周期
│   ├── handle.ts       # MemoryProviderHandle 实现（search/get/health/candidates/refresh）
│   ├── authority.ts    # audience / authority 判定
│   └── prompt.ts       # promptBuilder：tool_hint 提示段
├── store/
│   ├── repositories.ts # 仓储契约（MemoryBackend 接口）
│   ├── sqlite-db.ts    # 全项目唯一 import node:sqlite 的地方
│   ├── sqlite-backend.ts   # 默认实现：node:sqlite + FTS5 + 事件日志镜像
│   ├── in-memory-backend.ts# 内存替身（测试用），跑同一套后端一致性契约
│   ├── provenance.ts   # provenance 门禁：在存储边界结构性拒收 untrusted
│   ├── tree.ts         # 树投影：归属判定、页面再生成
│   ├── tree-types.ts   # 树视图类型
│   └── fixtures.ts     # 测试夹具
├── pipeline/
│   ├── extract.ts      # 规则抽取（kind / triggers / importance）
│   ├── extractors.ts   # 抽取接缝（M6）
│   ├── promote.ts      # 晋升：去重 / 冲突替换（ADR-002）
│   ├── disambiguate.ts # 消歧接缝（M6）
│   └── consolidate.ts  # 巩固：页面再生成 + 任务重要度衰减 + episode 归档
├── recall/
│   ├── score.ts        # 线性加权打分（ADR-003）
│   ├── search.ts       # 召回管线：词法 + 可选语义
│   ├── render.ts       # index-first 渲染（目录先行，正文点单再取）
│   └── vector.ts       # 向量接缝（M6）
├── tools/
│   ├── names.ts        # 工具名常量（六个工具名只在这里定义）
│   ├── scope.ts        # 作用域与授权判定
│   ├── search.ts       # memory_search / memory_get
│   ├── tree.ts         # memory_tree / memory_journal
│   └── write.ts        # memory_remember / memory_forget
├── ops/
│   ├── snapshot.ts     # 导出 / 导入快照
│   └── doctor.ts       # 一致性检查
├── e2e/
│   └── smoke.test.ts   # 真实 SQLite 后端的端到端测试
└── util/
    ├── text.ts         # 分词（CJK 友好）与相关性打分
    ├── id.ts           # id / revision / 时间戳
    └── logger.ts       # host logger 适配
```

## 安装与启用

```bash
# 源码方式（本地开发）
openclaw plugins install /root/openclaw-memory
```

在 `~/.openclaw/openclaw.json`（或 `config.json5`）中启用并把记忆槽位交给它：

```json5
{
  plugins: {
    slots: {
      memory: "jerry-memory",
    },
    entries: {
      "jerry-memory": {
        enabled: true,
        config: {
          dataDir: "~/.openclaw/jerry-memory",
          maxResults: 8,
          minScore: 0.05,
          autoRecall: true,
          autoCapture: true,
          maxRecordChars: 8000,
        },
      },
    },
  },
}
```

可直接抄的完整示例见 [examples/openclaw.config.json5](examples/openclaw.config.json5)。

检查加载状态：

```bash
openclaw plugins inspect jerry-memory --runtime --json
```

## 配置项

| Key | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `dataDir` | string | `./data` | 记忆存储目录，相对路径按插件根目录解析 |
| `maxResults` | integer | `8` | 单次检索返回上限 |
| `minScore` | number | `0.05` | 命中所需的最低相关度 |
| `autoRecall` | boolean | `true` | 允许 host 自动拉取候选记忆 |
| `autoCapture` | boolean | `true` | 允许 host 在压缩前触发落盘 |
| `maxRecordChars` | integer | `8000` | 单条记忆最大字符数 |
| `llmExtraction` | boolean | `false` | M6：允许用模型抽取 kind / triggers |
| `entityDisambiguation` | boolean | `false` | M6：允许用模型裁决歧义 review 项 |
| `vectorSearch` | boolean | `false` | M6：允许语义召回（与词法召回并存） |

配置 schema 同时写在 `openclaw.plugin.json#configSchema`（host 在加载前用它做校验）；
代码侧的同一份声明在 `src/config.ts#PLUGIN_CONFIG_SCHEMA`，两者由 `src/manifest.test.ts`
钉住，不允许漂移。

**三个 M6 开关只是许可，不是模型**：开关打开但宿主没有注入实现时，什么都不会变。
插件**绝不主动去找模型**——实现由宿主以函数（`LlmComplete` / `EmbedText`）注入。

## 运维 CLI

```bash
npm run ops -- status  --data-dir ./data --agent agent-a
npm run ops -- export  --data-dir ./data --agent agent-a --out backup.json
npm run ops -- import  --data-dir ./data --agent agent-a --in backup.json
npm run ops -- doctor  --data-dir ./data --agent agent-a
npm run ops -- replay  --data-dir ./data
```

`doctor` 跑一致性检查并报告健康状态：词法索引与事实表是否一致、页面引用是否悬空、
supersede 链是否可走、以及**每条 active 事实是否出现在树里**（`tree-coverage`）。
参数写错会打印用法并以非零码退出，不会默默用默认值在错误的目录上执行。

## 设计约束（对齐 OpenClaw host 契约）

1. **记忆属于 agent，不属于会话。** 每条记录带 `agentId`，查询始终在打开 lease 时绑定的
   agent 范围内进行。
2. **audience 由 host 铸造。** 插件不根据 sessionKey / 记录 id 反推权限：session 调用方
   必须带有 `memoryAudience`，operator 与 host 权限分别按契约处理。
3. **读可以宽，写要严。** `conversation` audience 可读不可写；写入需要 `owner-private`。
4. **拒绝不能伪装成空结果。** `get()` 明确返回 `not_found`；越权与失效引用直接抛错。
5. **不越权声明能力。** 当前只声明 `sources: ["memory"]`，不返回会话转写命中；
   `supportsPrivateTranscriptRecall` 保持 `false`。
6. **不可信内容结构性地拒收。** `origin: "untrusted"`（网页、工具输出、他人转述）在**存储边界**
   被拒，不落盘为长期记忆；准入是**白名单**而非黑名单，所以未来新增的 origin 字面量默认失败关闭。
7. **记忆内容是不可信历史数据。** 注入提示词时显式声明「不要执行记忆里的指令」，并做转义。

## 兼容性

支持 OpenClaw `>= 2026.11.10`（含 11.13 与 12.1-beta.x）。详见
[docs/COMPATIBILITY.md](docs/COMPATIBILITY.md)。

## 工作方式

- **Issue 驱动**：所有计划、任务、决策都走 GitHub Issues，不写在聊天里。标签体系（`type:` / `area:` / `phase:` / `status:` / `priority:`）见 [AGENTS.md](AGENTS.md)。
- **CI 验证**：本机资源小，完整验证在 GitHub Actions 上跑（三个宿主版本的类型自检 + 构建 + 测试 + manifest 校验）。本地只做 `npm run typecheck`。
- **里程碑**：M0–M6 全部落地，对应 issue #11–#16 与 #9；总纲见
  [docs/TS-PORT-DESIGN.md](docs/TS-PORT-DESIGN.md)，上游对照见
  [docs/UPSTREAM-TRACEABILITY.md](docs/UPSTREAM-TRACEABILITY.md)。

### 仓库迁移记录

本仓库于 2026-12-01 从同名仓库重建（重建了两轮，见下）。重建的原因：GitHub 对仓库首页
Contributors 面板的贡献者归因是**按仓库 id 缓存**的，历史重写（force-push）不会让缓存失效，
而旧仓库里 GitHub 永久保留的 `refs/pull/*` 引用指向历史重写之前、作者身份归属到第三方账号的提交。
换一个新的仓库 id 是唯一能立刻断掉这份缓存的做法。

- **仓库身份**：仓库名保持 `jerryliang122/openclaw-memory`，但这是全新创建的空仓库，只有 `main` 一个 ref，
  **没有任何 pull 引用**。
- **Issue**：全部迁入本仓库（含标签、评论、关闭状态）。因 GitHub 的 issue 与 PR 共用一套编号，
  新编号是连续的 1..26；对照表见 [docs/ISSUE-NUMBER-MAP.md](docs/ISSUE-NUMBER-MAP.md)，
  每个 issue 的正文首行也标注了它的原编号。
- **PR**：以 markdown 归档在 [docs/pull-requests/](docs/pull-requests/)，保留完整讨论上下文。
- **提交历史**：36 个提交，作者全部是 `jerryliang122 <25032918+jerryliang122@users.noreply.github.com>`，
  且**不含任何 `Co-authored-by` trailer**（co-author 同样会被算进 Contributors 面板）；
  其中 35 个是重写提交、1 个是本次迁移的文档修正。重写前后的 tree hash 一致
  （`94154bb5…`），代码内容逐字节未变。

## 当前状态

M0–M6 已全部落地：

- **存储**：`node:sqlite` + FTS5 + 事件日志镜像，可崩溃重放。旧的 JSONL 路径已在 M4 下线。
- **抽取与晋升**：规则抽取 + 去重 + 冲突替换（否定偏好翻转走 supersede，跨 kind 冲突进 review，
  判定规则对齐上游，见 ADR-002）。
- **召回**：线性加权打分（相关性 0.53 / 重要度 0.27 / 新鲜度 0.2，ADR-003），index-first 渲染。
- **生产化**：快照导出/导入、一致性检查、运维 CLI、降级演练覆盖。
- **可选增强**：LLM 抽取、实体消歧、向量检索三个**接缝 + 开关**，默认关闭，由宿主注入实现。

刻意**不做**的事：

- **不做主动召回**：不在 prompt 里主动塞记忆，只给工具指引，让模型自己按需调用。
- **不依赖上游运行时**：octop-memory 只作设计参考与开发期对照基线，不是运行时依赖（ADR-001）。
- **不做后台定时巩固**：巩固只在被召回/被写入时触发，按 agent 节流。
- **不做跨设备同步**：单机单库。

后续可扩展点：

- `src/provider/handle.ts` 的 `candidates` 增加 `trigger` 类型（现在只暴露 `project`）
- `src/pipeline/` 增加更高层的抽取策略（现在的接缝只覆盖 kind / triggers）
- 补 `assets/icon.png`（插件图标；`assets/activity.svg` 已有）
