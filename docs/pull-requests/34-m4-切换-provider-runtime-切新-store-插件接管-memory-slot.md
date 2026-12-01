# PR #34 — [feat] M4 切换：provider runtime 切新 store，插件接管 memory slot

- **状态**：closed
- **创建**：undefined
- **关闭**：—
- **原链接**：https://github.com/jerryliang122/openclaw-memory/pull/34

> 本文件是旧仓库 PR 的归档。新仓库不再保留 `refs/pull/*` 引用——正是那些引用
> 让旧的 Contributors 面板一直显示第三方账号。

---

Refs #15

## 这是「切换」那一步

旧 JSONL store（`src/store/jsonl-store.ts`、`src/store/types.ts`、`src/store/index.ts`）整体下线，
插件从今天起只用新契约（`MemoryBackend` / SQLite + FTS5）。

## 内容

- `src/service.ts`：**一个插件一份 store**。provider runtime 和工具面都走这个门面，
  所以数据库文件只开一次、只关一次；懒加载——只读配置的宿主不会凭空造出数据库文件。
  并发首开复用同一个 in-flight promise，不会开两次文件。
- `src/provider/runtime.ts`：`open()` 拿共享 backend，绑定 `agentId` + 调用方权限，
  返回一个 lease。关掉一个 lease **不会**关掉共享 store。
- `src/provider/handle.ts`：重写为基于 `MemoryBackend` + `searchAtoms` + `pathOf`。
  - `search()`：走召回管线，返回 `reference`（含 revision）+ path + score + `automaticRecall`
  - `get()`：按 id 取正文，**revision 不匹配直接抛错**（读到陈旧事实比读不到更糟）
  - 缺失的 id 明确返回 `not_found`，不是空结果
  - `candidates({kind:"project"})`：从活跃 atom 聚合项目键
  - `health()`：对**没有读权限**的调用方也要能回答（宿主要用它报就绪状态）
- `src/index.ts`：注册 6 个工具 + `promptBuilder` + `providerFlushPlanResolver`，
  flush 方案指向 `memory_remember` / `memory_search`
- `openclaw.plugin.json`：`contracts.tools` 换成 6 个新工具

## 契约（都被测试钉住）

- **agent 隔离**：lease 绑定一个 agent，绝不返回别的 agent 的事实
- **拒绝不伪装成空结果**：`get()` 明确 `not_found`
- **revision 校验**：陈旧引用抛错
- **health 不需要读权限**

## 测试

- `src/provider/handle.test.ts`（14 条）：能力声明、搜索、来源拒绝、越权拒绝、
  跨 agent 拒绝、operator 可读、automaticRecall 门控、get 正文 / not_found /
  跨 provider 引用 / 陈旧 revision、health、candidates、关 lease 不影响共享 store
- `src/tools/names.test.ts`：manifest 的 `contracts.tools` 与工具常量必须一致
  （工具名在「常量 / 注册 / manifest」三处出现，拼错只有宿主不再提供工具时才看得见）

## 验证

- `npm test` → 162 passed / 0 failed
- `npm run typecheck` → 无诊断
- `npm run build` → 通过

Closes #15


### 评论 — sourcery-ai[bot]（undefined）

Sorry @jerryliang122, you've used your own review budget of 250,000 diff characters for the last 7 days.

You can request another review in 5 days and 1 hour by commenting `@sourcery-ai review`. [Upgrade](https://app.sourcery.ai/dashboard/billing?connection=github&owner=jerryliang122&from_surface=github_bot&intent=rate_limit_hit&placement=comment) to get a review now.
