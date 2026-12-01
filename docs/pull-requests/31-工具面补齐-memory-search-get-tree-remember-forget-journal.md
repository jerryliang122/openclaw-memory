# PR #31 — [feat] 工具面补齐：memory_search/get/tree/remember/forget/journal

- **状态**：closed
- **创建**：undefined
- **关闭**：—
- **原链接**：https://github.com/jerryliang122/openclaw-memory/pull/31

> 本文件是旧仓库 PR 的归档。新仓库不再保留 `refs/pull/*` 引用——正是那些引用
> 让旧的 Contributors 面板一直显示第三方账号。

---

Refs #5

## 内容

插件的 agent 工具面从 2 个（`memory_recall` / `memory_remember`，基于旧 JSONL store）换成 6 个，直接对着新 `MemoryBackend`：

| 工具 | 作用 |
| --- | --- |
| `memory_search` | 词法召回，返回**目录**（分支 + 截断正文 + 触发词 + 重要度 + id）；`expand` 参数可点名要正文的 id |
| `memory_get` | 按 id 取全文 + 它在树里的路径 |
| `memory_tree` | 浏览 root › branch › leaf 结构 |
| `memory_remember` | 写事实：走 candidate → promote，天然带上去重 / 冲突替换 / review 队列 |
| `memory_forget` | 按 id 退役一条事实，并写 journal |
| `memory_journal` | 读审计账本（promote / merge / supersede / retire / reject） |

- `src/tools/scope.ts`：抽出 `resolveToolScope` / `canWrite` / `toolError`，作用域与授权只有一处实现
- `src/tools/names.ts`：工具名常量（注册、promptBuilder、manifest `contracts.tools` 三处必须一致）

## 契约

- **读宽写严**：`conversation` audience 可读不可写，写入必须 `owner-private`
- **拒绝不伪装成空结果**：缺 id、空 query、缺 audience 都是显式失败
- **缺 id 不是成功**：`memory_get` / `memory_forget` 遇到不存在的 id 直接报错

## 审查中发现的行为

写测试时发现 `memory_remember` 的极性翻转在「Preference vs Fact」跨类时会进 review 而不是 supersede——这是 ADR-002 的既定保守语义（同名不同类不自动合并），已固化成两条测试：
- `memory_remember supersedes the old fact when the polarity flips`（同类极性翻转 → supersede）
- `memory_remember holds a cross-kind overlap for review instead of guessing`（跨类 → review）

## 验证

- `npm test` → 136 passed / 0 failed
- `npm run typecheck` → 无诊断

Closes #5


### 评论 — sourcery-ai[bot]（undefined）

Sorry @jerryliang122, you've used your own review budget of 250,000 diff characters for the last 7 days.

You can request another review in 5 days and 1 hour by commenting `@sourcery-ai review`. [Upgrade](https://app.sourcery.ai/dashboard/billing?connection=github&owner=jerryliang122&from_surface=github_bot&intent=rate_limit_hit&placement=comment) to get a review now.
