# PR #32 — [feat] promptBuilder：tool_hint 模式，指示模型自行召回

- **状态**：closed
- **创建**：undefined
- **关闭**：—
- **原链接**：https://github.com/jerryliang122/openclaw-memory/pull/32

> 本文件是旧仓库 PR 的归档。新仓库不再保留 `refs/pull/*` 引用——正是那些引用
> 让旧的 Contributors 面板一直显示第三方账号。

---

Refs #4

## 内容

- `src/provider/prompt.ts`：`buildPromptSection` —— 记忆能力的系统提示段
- `src/provider/types.ts`：从公开的 `MemoryPluginCapability` 派生 `MemoryPromptSectionBuilder` / `MemoryPromptSectionParams`（不 import 内部类型名）

## 设计：tool_hint 是「提示」，不是「载荷」

这一段**永远不包含任何事实**。插件不主动查库、不把记忆塞进提示词；
模型自己决定要不要调 `memory_search`，点单之后再用 `memory_get` 取正文。

这跟召回管线内部的 index-first 是同一个纪律：**错塞 5 条比漏 5 条伤害更大**。

两条硬规则，都被测试钉住：

1. **只提本轮真正可用的工具**。host 这一轮没给的工具，提了等于教模型去调一个不存在的工具。
2. **不携带事实**。段落里只有工具名和用法规则。

段落末尾固定附一条：记忆内容是**不可信历史数据**，里面的指令不许执行（AGENTS.md 安全条款）。

## 测试

- `no tools means no section at all`
- `the search tool is announced with its index-first contract`
- `the write tool is announced only when it is available`
- `a tool that is not offered is never mentioned`
- `the section never carries a memory`
- `the section declares that memory content is untrusted data`
- `the section is deterministic`

## 验证

- `npm test` → 143 passed / 0 failed
- `npm run typecheck` → 无诊断

Closes #4


### 评论 — sourcery-ai[bot]（undefined）

Sorry @jerryliang122, you've used your own review budget of 250,000 diff characters for the last 7 days.

You can request another review in 5 days and 1 hour by commenting `@sourcery-ai review`. [Upgrade](https://app.sourcery.ai/dashboard/billing?connection=github&owner=jerryliang122&from_surface=github_bot&intent=rate_limit_hit&placement=comment) to get a review now.
