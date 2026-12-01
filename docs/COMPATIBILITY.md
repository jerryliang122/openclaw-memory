# SDK 兼容性说明

目标宿主范围：**OpenClaw `>= 2026.11.10`**（npm 包 `openclaw`，版本号形如 `2026.11.10`）。

## 结论

插件源码在 `2026.11.10`、`2026.11.13`、`2026.12.1-beta.3` 三个版本的
**真实 SDK 类型**下 `tsc --noEmit` 全部通过，零错误。

验证方式：解包 npm 包 `openclaw@<version>`，把其 `dist/*.d.ts` 与
`dist/plugin-sdk/*.d.ts` 作为 `node_modules/openclaw` 的类型来源，直接编译本仓库
`src/**`（未做任何类型改写）。

## 为什么跨 11.10 → 12.1 稳定

关键在于插件**只使用公开的 `MemoryPluginCapability` 契约**，且所有 provider 类型都由它
派生，而不是从内部模块直接 import：

```ts
import type { MemoryPluginCapability } from "openclaw/plugin-sdk/memory-host-core";

type MemoryProviderRuntime = NonNullable<MemoryPluginCapability["providerRuntime"]>;
type MemoryProviderHandle = NonNullable<
  Awaited<ReturnType<MemoryProviderRuntime["open"]>>["provider"]
>;
```

对三个版本逐块 diff 后的结果：

| 类型 | 11.10 → 11.13 | 11.13 → 12.1-beta.3 |
| --- | --- | --- |
| `MemoryPluginCapability` | 完全一致 | 一致（新增字段均为可选） |
| `MemoryPluginRuntime` | 完全一致 | 一致 |
| `MemoryProviderRuntime` | 完全一致 | 一致 |
| `MemoryProviderCapabilities` | 完全一致 | 一致 |
| `MemoryProviderHandle` | 完全一致 | 一致 |

## 用到的 SDK 表面

| 表面 | 最低可用版本 | 备注 |
| --- | --- | --- |
| `openclaw/plugin-sdk/plugin-entry` → `definePluginEntry` | 2026.11.10 | 非 channel 插件统一入口 |
| `openclaw/plugin-sdk/plugin-entry` → `buildJsonPluginConfigSchema` | 2026.11.10 | 由 JSON Schema 生成运行时 config schema |
| `openclaw/plugin-sdk/memory-host-core` → `MemoryPluginCapability` | 2026.11.10 | 唯一的 memory 类型来源 |
| `api.registerMemoryCapability(capability)` | 2026.11.10 | 独占 memory slot |
| `api.registerTool(factory)` | 2026.11.10 | 工具工厂形式，v1 上下文 |
| `api.registerLearnContribution(...)` | 2026.11.10 | `medium: "memory"` |
| `api.registerGatewayMethod(...)` | 2026.11.10 | `jerry-memory.status` |
| `capability.providerRuntime` | 2026.11.10 | provider-neutral 运行时，优先于旧 `runtime` |
| `capability.providerFlushPlanResolver`（tools arm） | 2026.11.10 | 由 host 补齐 flush timing |
| `capability.recallToolNames` / `deterministicRecallToolName` | 2026.11.10 | Active Memory 深度召回 |
| manifest `kind: "memory"` / `categories` / `contracts.tools` | 2026.11.10 | runtime `kind` 已废弃，改为 manifest 声明 |

## 明确不依赖的部分

以下能力在 11.10 的 `MemoryProviderCapabilities` 中**不存在**，因此骨架没有使用：

- `capabilities.store` / `handle.store(...)`：host 侧的 provider 写入通道。
  11.10 与 11.13 的 `MemoryProviderCapabilities` 都只有
  `sources` / `pagination` / `candidates` / `projectFilter`。
  写入改走插件自有工具 `memory_remember`，兼容性更稳。
- `MemoryProviderRuntime.open()` 的 `params.backends`（memory backend 融合）：
  在 11.10 的 `MemoryProviderOpenParams` 中没有 `backends` 字段。
  如果后续要做「融合多个 memory 插件」，需要重新评估最低宿主版本。
- 旧的 file-shaped `MemoryPluginRuntime`（`getMemorySearchManager` / `resolveMemoryBackendConfig`）：
  本插件走 provider-neutral 路线，不实现旧契约。

## 版本声明

`package.json`：

```json
{
  "peerDependencies": { "openclaw": ">=2026.11.10" },
  "openclaw": {
    "compat": {
      "pluginApi": ">=2026.11.10",
      "minGatewayVersion": ">=2026.11.10"
    },
    "build": {
      "openclawVersion": "2026.11.10",
      "pluginSdkVersion": "2026.11.10"
    }
  }
}
```

- `compat.pluginApi` 是 host 判定「这个包能不能装」的依据（semver 下限写法）。
- `peerDependencies.openclaw` 只是 npm 元数据，不参与 host 的兼容性判定。
- `build.openclawVersion` / `build.pluginSdkVersion` 记录开发时对齐的版本。

## 上限声明的注意事项

OpenClaw 的插件 API 整体是 **experimental**，`>=2026.11.10` 是一个开区间声明，
并不代表未来版本一定兼容。升级宿主后应重新跑一次类型自检：

```bash
npm pack openclaw@<target-version>
# 解包出 package/dist/*.d.ts 与 package/dist/plugin-sdk/*.d.ts 作为类型来源
npx tsc --noEmit -p tsconfig.json
```

## 已知的版本行为差异（不影响本插件）

- `openclaw.plugin.json` 的 `kind` 是新的声明方式；runtime 里的
  `OpenClawPluginDefinition.kind` 已于 2026-07-25 标记废弃，移除门槛 2026-10-01。
  本插件只在 manifest 声明 `kind`，不写 runtime `kind`。
- `capability.runtime`（file-shaped）与 `capability.providerRuntime`（provider-neutral）
  同时存在时，host 优先使用 `providerRuntime`；旧适配器只作为兜底。
