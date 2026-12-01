# PR #22 — [feat] M0 存储底座：node:sqlite + FTS5 + schema + 事件日志镜像

- **状态**：closed
- **创建**：undefined
- **关闭**：—
- **原链接**：https://github.com/jerryliang122/openclaw-memory/pull/22

> 本文件是旧仓库 PR 的归档。新仓库不再保留 `refs/pull/*` 引用——正是那些引用
> 让旧的 Contributors 面板一直显示第三方账号。

---

## 背景

M0 是整个移植的地基，也是唯一没有退路的部分：存储一旦定型，上面的流水线都依赖它。技术前提已在本机验证——Node 24 内置 `node:sqlite` 自带 FTS5，零原生扩展。

## 变更

- `src/store/sqlite-db.ts`：**全项目唯一** import `node:sqlite` 的文件。WAL 模式、`user_version` 版本化 migration（幂等）、6 张表 + `atoms_fts` 虚表、15 个索引全部以 `agentId` 打头。
- `src/store/sqlite-backend.ts`：`MemoryBackend` 的 SQLite 实现。FTS5 词法检索用共享分词器预切分（CJK 走 bigram），`agent_id` 过滤在 **SQL 语句内**完成，atoms 与索引同事务更新。
- `src/store/sqlite-backend.test.ts`：建库→写入→检索→删除全链路、agent 隔离、`events.jsonl` 重建、migration 幂等。

## 审查中修掉的两个真问题

1. **两个后端行为不一致**（worker 报告，已修）：内存后端的 `list()` 过滤后提前 return，跳过了排序与 limit；`matchAtoms` 会召回已 superseded 的 atom。SQLite 后端因为 FTS 索引里没有 superseded 记录，所以天然不召回——**同一契约两种行为**，会掩盖 bug。已统一为：superseded 退出索引与召回，但仍可查询。
2. **测试加载器**（worker 自己造轮子，已上收）：Node 的类型擦除不会把 `.js` 说明符重写成 `.ts`，worker 在测试文件里内联了 30 行 shim。后续每个 worker 都得抄一遍。已改为 `scripts/test-loader.mjs` 全局注册，测试脚本统一加 `--experimental-transform-types`。

## 附带

- `src/store/backend-contract.test.ts`：后端一致性测试套件，内存替身与 SQLite 都跑同一套，杜绝替身漂移。
- `src/store/backends.test.ts`：两个后端 + 索引一致性比对。

## 验收（issue #11）

- [x] 建库 → 写入 → FTS 检索 → 删除全流程可跑通
- [x] `agentId` 隔离经测试验证（A agent 查不到 B agent 的数据）
- [x] 删掉 sqlite 后能用 `events.jsonl` 重放重建
- [x] `node:sqlite` 只出现在 `src/store/sqlite-db.ts`
- [x] 迁移脚本可重复执行且幂等

## 验证

```
npm test        → 30 passed / 0 failed
npm run typecheck → 通过
npm run build    → 通过
grep -rn "node:sqlite" src/ → 仅 sqlite-db.ts
```

Closes #11


### 评论 — sourcery-ai[bot]（undefined）

Sorry @jerryliang122, you've used your own review budget of 250,000 diff characters for the last 7 days.

You can request another review in 5 days and 2 hours by commenting `@sourcery-ai review`. [Upgrade](https://app.sourcery.ai/dashboard/billing?connection=github&owner=jerryliang122&from_surface=github_bot&intent=rate_limit_hit&placement=comment) to get a review now.
