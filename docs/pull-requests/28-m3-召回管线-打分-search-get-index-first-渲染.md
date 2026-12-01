# PR #28 — [feat] M3 召回管线：打分 + search/get + index-first 渲染

- **状态**：closed
- **创建**：undefined
- **关闭**：—
- **原链接**：https://github.com/jerryliang122/openclaw-memory/pull/28

> 本文件是旧仓库 PR 的归档。新仓库不再保留 `refs/pull/*` 引用——正是那些引用
> 让旧的 Contributors 面板一直显示第三方账号。

---

Refs #14

## 内容

- `src/recall/score.ts`：`score = relevance × recencyDecay × importance`
  - relevance：SQLite BM25 负值线性归一化到 0..1（best=1 / worst=0 / 退化时全 1）
  - recency：`0.5 ** (ageDays / halfLifeDays)` 指数衰减，future 时间戳 clamp 到 ≤1
  - 缺失 atom 静默丢弃；同 atom 多次匹配取最优 bm25；同分按 id 稳定排序
- `src/recall/search.ts`：`searchAtoms()` —— match → score → decorate，路径只对真正返回的命中做回填
- `src/recall/render.ts`：index-first 渲染。目录只给「分支 + 截断后的正文 + 触发词 + 重要度 + id」，正文另走 `renderBodies()`

## 审查中发现并修复的缺陷

原 `render.ts` 的目录行用 `path.join()` 拼路径，而树里 leaf 的路径最后一段**就是事实正文**，因此目录行会携带整条正文——「便宜的第一视图」和「昂贵的正文」成本相同，index-first 形同虚设。

修法：把「分支」和「正文」分开预算。分支（导航信息）必须完整保留，正文截断到 80 字符。对应回归测试：`the directory does not carry the body when the tree path ends with the fact`。

## 验证

- `npm test` → 106 passed / 0 failed
- `npm run typecheck` → 无诊断

Closes #14


### 评论 — sourcery-ai[bot]（undefined）

Sorry @jerryliang122, you've used your own review budget of 250,000 diff characters for the last 7 days.

You can request another review in 5 days and 1 hour by commenting `@sourcery-ai review`. [Upgrade](https://app.sourcery.ai/dashboard/billing?connection=github&owner=jerryliang122&from_surface=github_bot&intent=rate_limit_hit&placement=comment) to get a review now.
