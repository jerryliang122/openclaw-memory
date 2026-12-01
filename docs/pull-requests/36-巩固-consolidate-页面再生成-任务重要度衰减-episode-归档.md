# PR #36 — [feat] 巩固：consolidate —— 页面再生成 + 任务重要度衰减 + episode 归档

- **状态**：closed
- **创建**：undefined
- **关闭**：—
- **原链接**：https://github.com/jerryliang122/openclaw-memory/pull/36

> 本文件是旧仓库 PR 的归档。新仓库不再保留 `refs/pull/*` 引用——正是那些引用
> 让旧的 Contributors 面板一直显示第三方账号。

---

Refs #35

## 背景

`docs/TS-PORT-DESIGN.md` 5.3 定义了「巩固（consolidate）」，但只实现了一半：

- ✅ 页面再生成 → `src/store/tree.ts` 的 `regeneratePages()`
- ❌ 过期任务状态衰减
- ❌ 可归档 episode
- ❌ 「只在被召回/被写入时触发」这条约束本身没落成代码

里程碑表里没单列 consolidate，所以它一直没被认领——但它属于「全部移植」的范围。

## 内容

### `src/pipeline/consolidate.ts`

1. **页面再生成**：复用 `regeneratePages()`（版本化投影，可重复执行）
2. **任务重要度衰减**：超过 `staleTaskDays`（默认 90 天）没动的 `Task`，重要度**重算**。
   重算，不是乘性衰减——乘性衰减会让每次召回都把重要度砍半。
   衰减后**不删除、不 retire**：任务是否完成，store 不知道，不能猜。
3. **episode 归档**：没有活跃事实挂着的 `open` episode 转 `archived`。
   归档不是删除，episode 和它的历史仍然可查。
4. **审计**：每次巩固写一条 `page_regen` journal
5. **节流**：`maybeConsolidate()` 按 agent 做 5 分钟窗口节流，避免每次召回都重写投影

### 触发点落成代码

- `memory_remember` 写入后触发一次
- `provider.search()` 召回后触发一次

两个触发点都吞掉异常：**事实已经落库 / 命中已经在手**，巩固失败绝不能让它失败。

个人助理单机场景不需要常驻 dreaming 进程——这也是上游「不移植后台 dream 审核」的同一理由。

## 幂等性

衰减的目标值只由「事实的年龄 + kind」决定，**不读当前重要度**。
所以同一时间点跑两次得到同一个值，而不是砍两次。这是 `the decay is computed from age and kind, so it does not compound` 这条测试守住的不变量。

## 测试

`src/pipeline/consolidate.test.ts`（15 条）：新鲜任务不衰减、过期任务衰减但不被删不被 retire、
衰减不复合、衰减有下限、非 Task 不衰减、有活跃事实的 episode 不归档、空 episode 被归档、
刚清空的 episode 不动、已归档的不再归档、页面被重建、journal 被写入、节流生效、节流按 agent 隔离、节流可重置。

## 验证

- `npm test` → 177 passed / 0 failed
- `npm run typecheck` → 无诊断
- `npm run build` → 通过

Closes #35


### 评论 — sourcery-ai[bot]（undefined）

Sorry @jerryliang122, you've used your own review budget of 250,000 diff characters for the last 7 days.

You can request another review in 5 days and 1 hour by commenting `@sourcery-ai review`. [Upgrade](https://app.sourcery.ai/dashboard/billing?connection=github&owner=jerryliang122&from_surface=github_bot&intent=rate_limit_hit&placement=comment) to get a review now.
