# Issue 编号对照表

新仓库只保留 issue（PR 已归档为 `docs/pull-requests/`），而 GitHub 的 issue 与 PR 共用一套编号，
所以新编号是连续的 1..26，与旧编号不再一致。

每个 issue 的正文首行也标注了它的原编号。

| 原编号 | 新编号 | 标题 |
| --- | --- | --- |
| #1 | #1 | [research] 对照基线：把 octop-memory 当开发期 oracle（不进产品依赖） |
| #2 | #2 | [chore] 决策点：吸收路线选型（A 依赖 / B 桥接 / C 移植） |
| #3 | #3 | [feat] 桥接客户端：octopmemory-bridge 接入 providerRuntime |
| #4 | #4 | [feat] promptBuilder：tool_hint 模式，指示模型自行召回 |
| #5 | #5 | [feat] 工具面补齐：memory_remember / memory_tree / memory_forget |
| #6 | #6 | [feat] 记忆模型对齐：六层模型 → 树语义（Episode → root） |
| #7 | #7 | [feat] provenance 分级与 untrusted 结构性拒收 |
| #8 | #8 | [chore] CI 扩展：bridge 契约测试（golden tests） |
| #9 | #9 | [chore] 生产化：迁移工具 / 运维 CLI / 健康检查与降级 |
| #10 | #10 | [feat] 纯 TS 移植总纲：自主实现 octop 的记忆模型（M0–M6） |
| #11 | #11 | [feat] M0 存储底座：node:sqlite + FTS5 + schema + 事件日志镜像 |
| #12 | #12 | [feat] M1 事件与原子：抽取 → 晋升（去重/冲突替换）→ journal |
| #13 | #13 | [feat] M2 树投影：Episode(root) / EntityPage(branch) / leaf(atom) + memory_tree |
| #14 | #14 | [feat] M3 召回管线：打分 + search/get + index-first 渲染 + promptBuilder |
| #15 | #15 | [feat] M4 切换：provider runtime 切新 store + 工具面对齐社区惯例 |
| #16 | #16 | [feat] M6 可选增强：LLM 抽取 / 实体消歧 review / 向量检索 |
| #17 | #17 | [chore] 上游同步机制：UPSTREAM-TRACEABILITY + 定期读上游语义变更 |
| #18 | #18 | [docs] 固化 ADR-001 并落地纯 TS 移植设计文档 |
| #20 | #19 | [feat] 共享契约层：领域模型 + 仓储接口 + 内存后端 |
| #29 | #20 | [fix] 召回打分改为线性加权（对齐上游 rerank 语义） |
| #35 | #21 | [feat] 巩固：consolidate.ts —— 页面再生成 + 任务状态衰减 + episode 归档 |
| #38 | #22 | [chore] 收尾：M0–M6 全部落地后的文档与仓库一致性 |
| #40 | #23 | [test] 降级演练：store 打不开 / 关闭 / 并发首开 的路径覆盖 |
| #42 | #24 | [fix] 树投影把没有 episode 的事实全部丢掉（memory_tree 返回空树） |
| #43 | #25 | [test] 端到端测试：真实 SQLite 后端跑通整条链路 |
| #46 | #26 | [docs] README 与实现脱节：6 处陈旧描述 + 插件入口 schema 与 manifest 漂移 |
