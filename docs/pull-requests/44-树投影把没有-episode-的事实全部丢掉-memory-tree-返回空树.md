# PR #44 — [fix] 树投影把没有 episode 的事实全部丢掉（memory_tree 返回空树）

- **状态**：closed
- **创建**：undefined
- **关闭**：—
- **原链接**：https://github.com/jerryliang122/openclaw-memory/pull/44

> 本文件是旧仓库 PR 的归档。新仓库不再保留 `refs/pull/*` 引用——正是那些引用
> 让旧的 Contributors 面板一直显示第三方账号。

---

## 问题

端到端跑真实 SQLite 后端时发现的：**巩固（consolidate）跑过一次之后，`memory_tree` 返回空树**，而事实还好好地躺在库里。

```
No memories are stored for this agent yet.
```

这不是"没数据"，是**投影把事实吞了**。被连带影响的不只是 `memory_tree`：`pathOf()` 也走 `buildTree`，所以 `memory_get` 拿不到路径，`memory_search` 的路径退化成事实正文本身——树的结构（事情 › 方面 › 事实）整个失效。

## 根因

两个事实叠在一起：

1. **生产写入路径从不建 episode。** 全仓库 `episodes.insert` 只出现在测试和 snapshot import 里。真实写入是 `promoteCandidates` → 落 atom，**从不调 `attachAtom`**。
2. **旧 `buildTree` 只在 episode 之下渲染页面。** 页面由 `regeneratePages` 按 project key 生成，`episodeId` 恒为 `undefined`；而 `buildTree` 只取 `page.episodeId === episode.id` 的页面 —— 没有任何 episode，于是页面认领的事实**一个都渲染不出来**。

于是：巩固前没有页面，事实走 `trulyUnfiled` 分支侥幸可见；巩固后页面出现并认领了事实，事实反而从树里消失。

这直接违反 AGENTS.md 写的「无 episode 的事实归『未归档事项』合成 root，不丢弃」。

**为什么单测没抓到**：`tree.test.ts` 的用例要么没有页面（走 `trulyUnfiled`，正常），要么页面带 episodeId（走 episode 分支，正常）。**「页面存在但没有 episode」这一格从来没被测过** —— 而它恰好是生产里的常态。`doctor` 也没能兜住：它没有一条检查「每个 active 事实是否出现在树里」。

## 改了什么

**`src/store/tree.ts`** —— 重写归属判定，让「每条 active 事实恰好出现一次」成为硬不变量：

| 情况 | 事实挂在哪 |
| --- | --- |
| 页面属于某个存在的 episode | 该 episode 之下 |
| 页面没有 episode，或 episode 已不存在 | 合成 root `未归档事项` 之下——**不丢弃** |
| 页面属于本次视图之外的 episode | **排除**，不搬到合成 root 冒充「无归属」 |

- 没有页面认领的事实按 `projectKeys[0] ?? 未归类` 分组，挂在带该 key 的 episode 下，否则挂在合成 root 下；
- 一个事实被多个页面认领时只渲染一次（优先挂在有 episode 的页面下，再按 page id 兜底）。

**`src/ops/doctor.ts`** —— 新增 `tree-coverage` 检查（severity `error`）：active 事实只要有一条没出现在树里就报错。投影一旦退化，doctor 立刻变红。

**`docs/TS-PORT-DESIGN.md`** —— 新增 5.8 节，把不变量和归属规则写下来。

## 测试

- `src/store/tree.test.ts` 新增 7 条：页面无 episode、页面 episode 已不存在、一个事实被两个页面认领只渲染一次、兜底顺序、`regeneratePages` 之后事实仍在树里、真实 SQLite 后端的同一条回归、视图收窄时不泄漏别的 episode 的事实
- `src/ops/ops.test.ts` 新增 2 条：`tree-coverage` 通过与失败

## 验证

- `npm test` → **260 passed / 0 failed**（原 250 + 新增 10）
- `npm run typecheck` → 无诊断
- `npm run build` → 通过
- 真实 SQLite 后端的端到端复现（issue #43 的用例）：修复前 **2 条失败**，修复后 **12 条全过**

## 审查记录

实现由子代理（GLM-5）完成，总管审查。审查中发现并修掉了一处**子代理引入的回归**：它把「episode 不在当前视图」的页面也搬到了合成 root 下，导致 `memory_tree({episodeId})` 会把别的 episode 的事实一起返回。已改为**排除**，并补了对应的回归测试。

Refs #42

Closes #42


### 评论 — sourcery-ai[bot]（undefined）

Sorry @jerryliang122, you've used your own review budget of 250,000 diff characters for the last 7 days.

You can request another review in 5 days by commenting `@sourcery-ai review`. [Upgrade](https://app.sourcery.ai/dashboard/billing?connection=github&owner=jerryliang122&from_surface=github_bot&intent=rate_limit_hit&placement=comment) to get a review now.
