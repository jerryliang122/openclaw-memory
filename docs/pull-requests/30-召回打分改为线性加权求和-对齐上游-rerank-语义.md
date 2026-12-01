# PR #30 — [fix] 召回打分改为线性加权求和（对齐上游 rerank 语义）

- **状态**：closed
- **创建**：undefined
- **关闭**：—
- **原链接**：https://github.com/jerryliang122/openclaw-memory/pull/30

> 本文件是旧仓库 PR 的归档。新仓库不再保留 `refs/pull/*` 引用——正是那些引用
> 让旧的 Contributors 面板一直显示第三方账号。

---

Refs #29

## 问题

`src/recall/score.ts` 用的是 `score = relevance × recencyDecay × importance`（乘积），来自设计文档 5.4。写工具面测试时实测发现乘积形式有个产品级副作用：

一条 `updatedAt = 2026-01-01` 的事实在 2026-12-01 召回时
`recency = 0.5 ** (334/30) ≈ 0.0004`，`score ≈ 0.00024`，低于 `minScore = 0.05` **被直接丢弃**。

乘积让任一因子能把整条事实清零。一个长期记忆插件，只要事实三个月没被碰过就再也召不出来了。

## 上游权威语义

`octop_memory/pipeline/recall/rerank.py`（v1.0.7，实测）用的是**线性加权求和**：

```python
DEFAULT_WEIGHTS = (0.40, 0.20, 0.15, 0.15, 0.10)  # bm25, importance, confidence, recency, layer_prior
score = w1*f1 + w2*f2 + w3*f3 + w4*f4 + w5*f5
```

recency 最多贡献 0.15，是**软偏置**；我们原来写成了**硬淘汰**。上游注释说得很清楚："strong but **not overwhelming** bias"。

## 改动

- `score = 0.53 × relevance + 0.27 × importance + 0.20 × recency`
  - 权重 = 上游三个适用因子（bm25 / importance / recency）按比例归一化到 1
  - 我们没有 `confidence` 字段（`AtomCard` 无此字段），不引入
  - 所有命中都是 atom 层，上游的 `layer_prior` 恒为 1.0，在求和里消掉
- `ScoreOptions.weights` 可覆盖，形状与上游可覆盖权重同构
- 新增 `docs/adr/ADR-003-recall-scoring-linear.md`
- 同步 `docs/TS-PORT-DESIGN.md` 5.4 与 `docs/UPSTREAM-TRACEABILITY.md`（采纳表 +16、有意不同表第 8 行）

## 回归防护

新增三条测试：
- `an old fact is decayed but not annihilated` —— 11 个月前的事实在 30 天半衰期下 `recency < 0.001` 但 `score > 0.5`
- `the final score is the weighted sum of the three factors`
- `the default weights sum to one`

## 验证

- `npm test` → 109 passed / 0 failed
- `npm run typecheck` → 无诊断
- `npm run build` → 通过

Closes #29


### 评论 — sourcery-ai[bot]（undefined）

Sorry @jerryliang122, you've used your own review budget of 250,000 diff characters for the last 7 days.

You can request another review in 5 days and 1 hour by commenting `@sourcery-ai review`. [Upgrade](https://app.sourcery.ai/dashboard/billing?connection=github&owner=jerryliang122&from_surface=github_bot&intent=rate_limit_hit&placement=comment) to get a review now.
