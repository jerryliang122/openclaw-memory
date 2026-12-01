# jerry-memory

Jerry 的专属 OpenClaw 长时记忆插件（memory slot owner）。

它接管 `plugins.slots.memory`，为每个 agent 提供独立的长期记忆：按 agent 隔离的记录存储、
词法检索召回、以及压缩前的静默落盘（pre-compaction flush）。

## 能力概览

| 能力 | 说明 |
| --- | --- |
| Memory slot | `kind: "memory"`，通过 `plugins.slots.memory` 选中后独占记忆槽位 |
| Provider runtime | 使用 `providerRuntime`（provider-neutral）而非旧的 file-shaped `runtime` |
| 检索 | `search` / `get` / `health` / `candidates` / `refresh`，声明 `sources: ["memory"]` |
| 工具 | `memory_recall`（检索）、`memory_remember`（写入） |
| 压缩前落盘 | `providerFlushPlanResolver` 走 tools arm，由 host 补齐 timing |
| `/learn` | 注册 `medium: "memory"` 的 learn contribution |

## 目录结构

```
src/
├── index.ts            # definePluginEntry：注册 memory capability / 工具 / learn / gateway method
├── config.ts           # 配置归一化与默认值
├── provider/
│   ├── types.ts        # 从公开的 MemoryPluginCapability 派生的类型（不依赖内部模块名）
│   ├── runtime.ts      # providerRuntime：open / close 生命周期
│   ├── handle.ts       # MemoryProviderHandle 实现（search/get/health/candidates）
│   └── authority.ts    # audience / authority 判定
├── store/
│   ├── types.ts        # MemoryRecord 与 MemoryStore 接口
│   ├── jsonl-store.ts  # 默认本地实现：每 agent 一个 JSONL 追加文件
│   └── index.ts
├── tools/
│   ├── recall.ts       # memory_recall 工具
│   └── remember.ts     # memory_remember 工具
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
        },
      },
    },
  },
}
```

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

配置 schema 同时写在 `openclaw.plugin.json#configSchema`（host 在加载前用它做校验）。

## 设计约束（对齐 OpenClaw host 契约）

1. **记忆属于 agent，不属于会话。** 每条记录带 `agentId`，查询始终在打开 lease 时绑定的
   agent 范围内进行。
2. **audience 由 host 铸造。** 插件不根据 sessionKey / 记录 id 反推权限：session 调用方
   必须带有 `memoryAudience`，operator 与 host 权限分别按契约处理。
3. **读可以宽，写要严。** `conversation` audience 可读不可写；写入需要 `owner-private`。
4. **拒绝不能伪装成空结果。** `get()` 明确返回 `not_found`；越权与失效引用直接抛错。
5. **不越权声明能力。** 当前只声明 `sources: ["memory"]`，不返回会话转写命中；
   `supportsPrivateTranscriptRecall` 保持 `false`。

## 兼容性

支持 OpenClaw `>= 2026.11.10`（含 11.13 与 12.1-beta.x）。详见
[docs/COMPATIBILITY.md](docs/COMPATIBILITY.md)。

## 工作方式

- **Issue 驱动**：所有计划、任务、决策都走 GitHub Issues，不写在聊天里。标签体系（`type:` / `area:` / `phase:` / `status:` / `priority:`）见 [AGENTS.md](AGENTS.md)。
- **CI 验证**：本机资源小，完整验证在 GitHub Actions 上跑（三个宿主版本的类型自检 + 构建 + manifest 校验）。本地只做 `npm run typecheck`。
- **路线图**：issue #1–#10 按 phase-0 → phase-4 排列；方案见 [docs/ADOPT-OCTOP-PLAN.md](docs/ADOPT-OCTOP-PLAN.md)。

## 当前状态

这是**骨架**：类型与契约已对齐真实 SDK，但检索仍是本地词法打分，没有向量检索、
没有 embedding、没有自动 capture hook、没有跨设备同步。

后续可扩展点：

- `src/store/` 换成向量库（LanceDB / sqlite-vec）实现
- `src/util/text.ts` 换成 embedding 召回 + 重排
- `src/provider/handle.ts` 的 `candidates` 增加 `trigger` 类型
- 补 `assets/icon.png` 与 `assets/activity.svg`（插件图标）
