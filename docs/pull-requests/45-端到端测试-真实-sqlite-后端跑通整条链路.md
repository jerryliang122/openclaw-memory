# PR #45 — [test] 端到端测试：真实 SQLite 后端跑通整条链路

- **状态**：closed
- **创建**：undefined
- **关闭**：—
- **原链接**：https://github.com/jerryliang122/openclaw-memory/pull/45

> 本文件是旧仓库 PR 的归档。新仓库不再保留 `refs/pull/*` 引用——正是那些引用
> 让旧的 Contributors 面板一直显示第三方账号。

---

## 背景

现在的测试全部跑在**内存替身**上。内存替身忠实地覆盖了仓储层，但**数据库本身**（FTS5、schema、事件镜像、文件句柄）只有 `sqlite-backend.test.ts` 单独测过。

真正的漏洞在两者之间：**生产写入路径从来不调 `attachAtom`**，而单测总是手工调。于是「页面存在但没有 episode」这一格从来没被覆盖 —— 正是 #42 那个 P0 缺陷藏身的地方（`memory_tree` 返回空树，而事实好好地躺在库里）。

## 改了什么

新增 `src/e2e/smoke.test.ts`，用**真实 SQLite 后端**跑完整条链路：

```
remember → promote → store → tree → search → get → export → import
```

12 条用例：

- 写入的事实能在树里找到（**#42 的回归**）
- 巩固重建页面之后事实还在树里（**#42 的回归**）
- doctor 在事实齐全时保持绿
- 真实 FTS5 索引能检索到事实
- provenance 门禁在存储边界拒收 `untrusted`
- conversation audience 可读不可写
- agent 之间互相看不到事实
- 极性翻转走 supersede，跨 kind 走 review（ADR-002）
- `memory_forget` 退役事实
- 导出 → 导入到新库后事实等价、且可检索
- `memory_get` 返回正文和它在树里的位置

## 这份测试不是摆设

**在 #42 修复前跑，恰好有 2 条失败**（两条都是树相关），修复后 12 条全过。

| | #42 修复前 | 修复后 |
| --- | --- | --- |
| `src/e2e/smoke.test.ts` | 10 passed / **2 failed** | **12 passed / 0 failed** |

失败时的输出就是 bug 的样子：

```
✖ a fact written through the tool is reachable through the tree
  'No memories are stored for this agent yet.'
```

## 验证

- `npm test` → **272 passed / 0 failed**
- `npm run typecheck` → 无诊断
- `npm run build` → 通过
- CI 的 `test` job 会跑到这份测试（`npm test` 的 glob 覆盖 `src/**/*.test.ts`）

Refs #43

Closes #43


### 评论 — sourcery-ai[bot]（undefined）

Sorry @jerryliang122, you've used your own review budget of 250,000 diff characters for the last 7 days.

You can request another review in 5 days by commenting `@sourcery-ai review`. [Upgrade](https://app.sourcery.ai/dashboard/billing?connection=github&owner=jerryliang122&from_surface=github_bot&intent=rate_limit_hit&placement=comment) to get a review now.
