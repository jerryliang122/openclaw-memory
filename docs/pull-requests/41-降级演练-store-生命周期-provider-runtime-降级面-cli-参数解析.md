# PR #41 — [test] 降级演练：store 生命周期、provider runtime 降级面、CLI 参数解析

- **状态**：closed
- **创建**：undefined
- **关闭**：—
- **原链接**：https://github.com/jerryliang122/openclaw-memory/pull/41

> 本文件是旧仓库 PR 的归档。新仓库不再保留 `refs/pull/*` 引用——正是那些引用
> 让旧的 Contributors 面板一直显示第三方账号。

---

M5 里程碑里列了「降级演练」，但这组失败路径此前一条测试都没有——store 打不开、关掉一个 lease、两个 lease 抢首次打开、CLI 参数写错，全是裸奔。

## 补了什么

**`src/provider/runtime.test.ts`（16 条）**

| 场景 | 钉住的行为 |
| --- | --- |
| 并发首次 `backend()` | 只开一次库，两次调用拿到同一实例 |
| 只读配置 | 不凭空造出数据库文件，`opened` 标志语义明确 |
| 开库失败 | 会 reject，且**下一次调用会重试**——不被毒化 |
| `close()` | 幂等，底层 backend 只被 close 一次；关闭后能重开 |
| provider `open()` 遇到坏 store | 返回 `{ provider: null, error }`，**不抛异常** |
| 失败后再问一次 | runtime 能自愈 |
| `status` purpose | 同样返回失败而不是抛 |
| 关一个 lease | 共享 store 保持打开 |
| 关所有 manager | 共享 store 关闭 |
| 两个 agent 各开一个 lease | 仍只开一次库；lease 各绑自己的 agent（agent-b 看不到 agent-a 的事实） |

**`src/cli.test.ts`（9 条）**

默认值、四个选项、缺值、未知选项、两个命令、无命令、`-h/--help`、用法里列出全部命令。
运维 CLI 是出事时唯一的门——参数写错必须给用法，不能默默用默认值在错的目录上执行。

**`docs/TS-PORT-DESIGN.md`** 新增 5.7 节，把「降级演练」拆成六条场景 × 行为 × 不这么做会怎样。

## 顺带修掉的契约不一致

`closeMemorySearchManager` 在 SDK 里是**带参**的（`{ cfg, agentId }`），我们的实现写成了无参。参数少是允许的，所以类型检查过得去，但签名没有如实表达宿主的调用方式。现已显式接收该参数并注明「插件只有一个共享 store，没有 per-agent 的可释放资源」，测试也按真实签名调用。

## 验证

- `npm test` → 250 passed / 0 failed
- `npm run typecheck` → 无诊断
- `npm run build` → 通过

Refs #40

Closes #40


### 评论 — sourcery-ai[bot]（undefined）

Sorry @jerryliang122, you've used your own review budget of 250,000 diff characters for the last 7 days.

You can request another review in 5 days by commenting `@sourcery-ai review`. [Upgrade](https://app.sourcery.ai/dashboard/billing?connection=github&owner=jerryliang122&from_surface=github_bot&intent=rate_limit_hit&placement=comment) to get a review now.
