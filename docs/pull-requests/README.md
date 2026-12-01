# Pull Request 归档

旧仓库的 21 个 PR 以 markdown 形式归档在此，保留完整的讨论与决策上下文。

新仓库不重建真实 PR：重建会再次生成 `refs/pull/*` 引用，而那些引用正是旧 Contributors
面板一直显示第三方账号 `JerryLiang` 的原因——它们指向重写历史之前、作者身份错误的提交。

旧编号 → 新编号的对照见 `docs/ISSUE-NUMBER-MAP.md`（issue 与 PR 共用一套编号，迁入后 issue 变成连续的 1..26）。

仓库当前状态与结论见 `docs/TS-PORT-DESIGN.md` 与 `docs/adr/`。

| PR | 标题 | 状态 | 合并时间 | 文件 |
| --- | --- | --- | --- | --- |
| #19 | [docs] 固化 ADR-001 并落地纯 TS 移植设计文档 | closed | — | [`19-固化-adr-001-并落地纯-ts-移植设计文档.md`](19-固化-adr-001-并落地纯-ts-移植设计文档.md) |
| #21 | [feat] 共享契约层：领域模型 + 仓储接口 + 内存后端 | closed | — | [`21-共享契约层-领域模型-仓储接口-内存后端.md`](21-共享契约层-领域模型-仓储接口-内存后端.md) |
| #22 | [feat] M0 存储底座：node:sqlite + FTS5 + schema + 事件日志镜像 | closed | — | [`22-m0-存储底座-node-sqlite-fts5-schema-事件日志镜像.md`](22-m0-存储底座-node-sqlite-fts5-schema-事件日志镜像.md) |
| #23 | [docs] 上游对照表 + 最终模型映射表（#17 / #6） | closed | — | [`23-上游对照表-最终模型映射表-17-6.md`](23-上游对照表-最终模型映射表-17-6.md) |
| #24 | [docs] 上游 oracle 观测记录 + ADR-002 晋升冲突判定规则 | closed | — | [`24-上游-oracle-观测记录-adr-002-晋升冲突判定规则.md`](24-上游-oracle-观测记录-adr-002-晋升冲突判定规则.md) |
| #25 | [feat] provenance 三档门禁：在存储边界结构性拒收 untrusted | closed | — | [`25-provenance-三档门禁-在存储边界结构性拒收-untrusted.md`](25-provenance-三档门禁-在存储边界结构性拒收-untrusted.md) |
| #26 | [feat] M1 晋升：去重 / 冲突替换 / 审计账（#12） | closed | — | [`26-m1-晋升-去重-冲突替换-审计账-12.md`](26-m1-晋升-去重-冲突替换-审计账-12.md) |
| #27 | [feat] M1 抽取器 + M2 树投影（#12 / #13） | closed | — | [`27-m1-抽取器-m2-树投影-12-13.md`](27-m1-抽取器-m2-树投影-12-13.md) |
| #28 | [feat] M3 召回管线：打分 + search/get + index-first 渲染 | closed | — | [`28-m3-召回管线-打分-search-get-index-first-渲染.md`](28-m3-召回管线-打分-search-get-index-first-渲染.md) |
| #30 | [fix] 召回打分改为线性加权求和（对齐上游 rerank 语义） | closed | — | [`30-召回打分改为线性加权求和-对齐上游-rerank-语义.md`](30-召回打分改为线性加权求和-对齐上游-rerank-语义.md) |
| #31 | [feat] 工具面补齐：memory_search/get/tree/remember/forget/journal | closed | — | [`31-工具面补齐-memory-search-get-tree-remember-forget-journal.md`](31-工具面补齐-memory-search-get-tree-remember-forget-journal.md) |
| #32 | [feat] promptBuilder：tool_hint 模式，指示模型自行召回 | closed | — | [`32-promptbuilder-tool-hint-模式-指示模型自行召回.md`](32-promptbuilder-tool-hint-模式-指示模型自行召回.md) |
| #33 | [chore] 生产化：导出/导入快照 + doctor 一致性检查 + 运维 CLI | closed | — | [`33-生产化-导出-导入快照-doctor-一致性检查-运维-cli.md`](33-生产化-导出-导入快照-doctor-一致性检查-运维-cli.md) |
| #34 | [feat] M4 切换：provider runtime 切新 store，插件接管 memory slot | closed | — | [`34-m4-切换-provider-runtime-切新-store-插件接管-memory-slot.md`](34-m4-切换-provider-runtime-切新-store-插件接管-memory-slot.md) |
| #36 | [feat] 巩固：consolidate —— 页面再生成 + 任务重要度衰减 + episode 归档 | closed | — | [`36-巩固-consolidate-页面再生成-任务重要度衰减-episode-归档.md`](36-巩固-consolidate-页面再生成-任务重要度衰减-episode-归档.md) |
| #37 | [feat] M6 可选增强：LLM 抽取 / 实体消歧 / 向量检索（接缝 + 开关，默认关） | closed | — | [`37-m6-可选增强-llm-抽取-实体消歧-向量检索-接缝-开关-默认关.md`](37-m6-可选增强-llm-抽取-实体消歧-向量检索-接缝-开关-默认关.md) |
| #39 | [chore] 收尾：M0–M6 全部落地后的文档与仓库一致性 | closed | — | [`39-收尾-m0-m6-全部落地后的文档与仓库一致性.md`](39-收尾-m0-m6-全部落地后的文档与仓库一致性.md) |
| #41 | [test] 降级演练：store 生命周期、provider runtime 降级面、CLI 参数解析 | closed | — | [`41-降级演练-store-生命周期-provider-runtime-降级面-cli-参数解析.md`](41-降级演练-store-生命周期-provider-runtime-降级面-cli-参数解析.md) |
| #44 | [fix] 树投影把没有 episode 的事实全部丢掉（memory_tree 返回空树） | closed | — | [`44-树投影把没有-episode-的事实全部丢掉-memory-tree-返回空树.md`](44-树投影把没有-episode-的事实全部丢掉-memory-tree-返回空树.md) |
| #45 | [test] 端到端测试：真实 SQLite 后端跑通整条链路 | closed | — | [`45-端到端测试-真实-sqlite-后端跑通整条链路.md`](45-端到端测试-真实-sqlite-后端跑通整条链路.md) |
| #47 | [docs] README 与实现对齐；配置 schema 收成单一来源 | closed | — | [`47-readme-与实现对齐-配置-schema-收成单一来源.md`](47-readme-与实现对齐-配置-schema-收成单一来源.md) |
