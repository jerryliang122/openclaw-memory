# PR #37 — [feat] M6 可选增强：LLM 抽取 / 实体消歧 / 向量检索（接缝 + 开关，默认关）

- **状态**：closed
- **创建**：undefined
- **关闭**：—
- **原链接**：https://github.com/jerryliang122/openclaw-memory/pull/37

> 本文件是旧仓库 PR 的归档。新仓库不再保留 `refs/pull/*` 引用——正是那些引用
> 让旧的 Contributors 面板一直显示第三方账号。

---

Refs #16

## M6 的验收只有一句：可插拔开关，默认关闭

这句话有两半，两半都得是真的：

1. **开关开着但没有实现 → 什么都不会变**
2. **实现了但开关关着 → 也什么都不会变**

所以本 PR 交付的是**三个接缝 + 一道配置闸门**，而不是三个能用的模型。
插件自己绝不主动去找模型——模型是宿主**注入**的函数。

## 三个接缝

### `src/pipeline/extractors.ts` — `Extractor`

规则抽取器与 LLM 抽取器产出**同构**的 `Candidate`，下游晋升流水线无感知
（这就是设计文档说的「同构替换」）。模型是注入的 `LlmComplete` 函数，
本项目**不引入任何 HTTP 客户端或新依赖**。

模型的坏答案——非法 JSON、`{ items: [...] }` 包装、json 围栏、抛异常、
条目没有文本——一律降级为「没有候选」，**绝不抛错**。丢一条事实远好过丢一个回合。

模型推导出的事实 `origin` 是 `agent` 而**不是** `owner`：owner 是说话的人。

### `src/pipeline/disambiguate.ts` — `Disambiguator`

规则流水线遇到跨类重叠会诚实地说「我判断不了」，进 review 队列
（ADR-002）。这个接缝就是允许模型来回答这个问题，但它能选的动作很窄：

- `same` → 合并进模型指的那条 atom（事实本身不变，只补证据）
- `different` → 作为独立事实晋升，与原有事实并存
- `unclear` → 什么都不做，留在 review 队列

「same」但目标越界或缺失 → 降级为「unclear」：没有合并目标的「same」是无法执行的。
每个决定都写 journal，所以后来者能看见**为什么**这条事实被合并或被晋升。

### `src/recall/vector.ts` — `VectorIndex`

余弦相似度 + 一个内存实现。长度不同的向量按 0 处理并跳过——
不同 embedding 模型的向量不可比，混在一起会让整个索引失去意义。

## 开关与接线

- `src/enhance.ts`：注册面。宿主调 `configureEnhancements()` 注册实现；
  `activeEnhancements(config)` 是**唯一**取用入口——它同时看开关和注册状态。
- 配置新增三个布尔开关（`llmExtraction` / `entityDisambiguation` / `vectorSearch`），
  默认全 false，manifest 同步。
- 接缝真的接在线上，不是摆设：
  - 抽取器 → `memory_remember` 的 kind / triggers 推断（只补调用方没显式给的部分）
  - 消歧器 → `memory_remember` 晋升后的 review 队列
  - 向量索引 → `searchAtoms` 的语义召回

## 语义命中的打分

语义命中没有 BM25。它的 relevance 用**上游 FTS rank 的同款形状** `1 / (1 + rank)`
（上游：`1.0 / (1.0 + rank_index)`），并且**不参与 BM25 归一化**——
语义命中不能挪动词法命中的刻度。为此 `scoreAtoms` 的入参从 `LexicalMatch[]`
放宽成 `ScoreMatch[]`（多一个可选的显式 relevance），默认行为完全不变。

## 测试

- `src/pipeline/enhance.test.ts`（21 条）
- `src/recall/vector.test.ts`（10 条）
- `src/pipeline/m6-integration.test.ts`（端到端 7 条）：
  默认配置下跨类重叠**仍进 review**；注册了实现但开关关着**仍进 review**；
  开关开着 + 实现就绪 → **真的晋升**；抽取器**真的**影响 kind；
  语义命中**真的**进入召回。

## 文档

- `docs/TS-PORT-DESIGN.md` 新增 5.5（巩固）与 5.6（M6 接缝与开关）
- `AGENTS.md` 项目结构同步到当前实际布局

## 验证

- `npm test` → 226 passed / 0 failed
- `npm run typecheck` → 无诊断
- `npm run build` → 通过

Closes #16


### 评论 — sourcery-ai[bot]（undefined）

Sorry @jerryliang122, you've used your own review budget of 250,000 diff characters for the last 7 days.

You can request another review in 5 days and 1 hour by commenting `@sourcery-ai review`. [Upgrade](https://app.sourcery.ai/dashboard/billing?connection=github&owner=jerryliang122&from_surface=github_bot&intent=rate_limit_hit&placement=comment) to get a review now.
