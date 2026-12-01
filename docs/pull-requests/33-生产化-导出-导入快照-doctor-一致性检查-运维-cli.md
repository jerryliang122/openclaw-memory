# PR #33 — [chore] 生产化：导出/导入快照 + doctor 一致性检查 + 运维 CLI

- **状态**：closed
- **创建**：undefined
- **关闭**：—
- **原链接**：https://github.com/jerryliang122/openclaw-memory/pull/33

> 本文件是旧仓库 PR 的归档。新仓库不再保留 `refs/pull/*` 引用——正是那些引用
> 让旧的 Contributors 面板一直显示第三方账号。

---

Refs #9

## 内容

M5「导入导出、doctor、运维 CLI、降级演练」的落地。

### `src/ops/snapshot.ts` — 整份记忆的快照

一个带版本号的 JSON 文档装下一个 agent 的全部记忆（atoms / episodes / pages / journal / events）。

两个性质被代码结构保证：

1. **导入幂等**：每条记录保留自己的 id，存储层是 replace 语义，同一份快照导两次，store 状态不变。
2. **导入不洗白不可信内容**：`origin: untrusted` 的 atom 会被存储边界的 provenance 门禁拒绝，
   导入把它计入 `skipped` 而不是绕过去。门禁是结构性的，不是调用点自觉。

导入顺序固定：**先事实后页面**——页面引用事实，反过来会留下悬空引用。

### `src/ops/doctor.ts` — 一致性检查

五项检查：词法索引与 atom 表是否一致、页面引用的事实是否存在、页面挂的 episode 是否存在、
supersede 链是否走得通、没有页面认领的事实（仅提示）。

**`severity` 的语义在实现时定死**：它描述「这项检查**失败时**有多严重」，是检查的属性，
不是本次运行的结果。所以健康 store 里也会出现 `severity: error` 的检查项（它通过了）。
本次失败的单列在 `report.problems` 里——调用方不必再从 severity 反推「现在哪里坏了」。
`report.ok` = 没有 error 级别的检查失败。

### `src/cli.ts` — 运维 CLI

```bash
npm run ops -- status --data-dir ./data --agent default
npm run ops -- export --data-dir ./data --agent default --out backup.json
npm run ops -- import --data-dir ./data --agent default --in backup.json
npm run ops -- doctor --data-dir ./data --agent default
npm run ops -- replay --data-dir ./data
```

doctor 的退出码：有问题时为 1，便于接进监控脚本。

CLI 直接开 SQLite 后端，不走插件的 service facade——facade 是为了在宿主里给
provider runtime 和工具面共享**一个** store，CLI 只有一个消费者。

## 测试

子代理写的测试套件（`src/ops/ops.test.ts`，14 条）覆盖：
导出完整性、往返一致、幂等重导、换 agent 导入、untrusted 被拒、
先事实后页面、`parseSnapshot` 的四种拒绝与一种接受、
doctor 的健康 / 索引漂移（error）/ 悬空页面（warning）/ 无主事实（info）/ counts。

其中一条测试暴露了 `severity` 语义不清的问题（见上），已按上述约定改清楚并补了 `problems`。

## 验证

- `npm test` → 150 passed / 0 failed
- `npm run typecheck` → 无诊断
- `npm run build` → 通过
- CLI 实跑：status / export / doctor 三个子命令均正常输出

Closes #9


### 评论 — sourcery-ai[bot]（undefined）

Sorry @jerryliang122, you've used your own review budget of 250,000 diff characters for the last 7 days.

You can request another review in 5 days and 1 hour by commenting `@sourcery-ai review`. [Upgrade](https://app.sourcery.ai/dashboard/billing?connection=github&owner=jerryliang122&from_surface=github_bot&intent=rate_limit_hit&placement=comment) to get a review now.
