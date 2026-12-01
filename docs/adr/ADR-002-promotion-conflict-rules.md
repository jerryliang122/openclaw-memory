# ADR-002：晋升的冲突判定规则

状态：**已决策**（2026-12-01）
关联：issue #12（M1 事件与原子）、issue #1（上游 oracle 观测）、`docs/UPSTREAM-ORACLE.md`

---

## 一、背景

M1 晋升要回答一个问题：**新候选与已有事实，什么时候算"重复"，什么时候算"修正"？**

一开始我们打算用「subject key 相同但值不同 → supersede」的启发式。
但 issue #1 的上游 oracle 观测推翻了这个设计——上游用的**不是**这个规则。

上游 `octop_memory/pipeline/promotion/checks.py`（v1.0.7）的权威定义：

> Pure-rule signal: **same entity + overlapping subject + opposite negation polarity**.

即：只有当新候选与已有 atom **共享同一个实体**、**有足够的内容词重叠**、
且**否定极性相反**时，才判定为 conflict。

上游自己的评价：

> Conservative — we'd rather **miss a true conflict** than flag two unrelated atoms.

## 二、两种规则的语义差异（实测）

| 场景 | subject-key 规则 | 上游否定极性规则 |
| --- | --- | --- |
| 「leo 不吃辣」→「leo 不吃香菜」 | 判为冲突（旧值被 supersede） | **不冲突**（极性相同，都是 NEG） |
| 「leo 不吃辣」→「leo 吃辣」 | 判为冲突 | **冲突**（极性翻转 NEG → POS） |
| 「我住杭州」→「我住上海」 | 判为冲突 | 不冲突（都是 POS） |

**这不是实现细节的差异，是产品语义的分歧。**

上游的规则**只**捕捉「否定极性翻转」。而 jerryliang 的个人助理场景里，
最常见的修正是「我以前忌辣，现在不忌了」——**恰好是极性翻转**，上游能捕捉。

但上游的规则**捕捉不到**「我住杭州」→「我住上海」这类同句式换值。
上游对此是**有意的**：它选择宁可漏判，也不误判——因为误判会把两个并存的事实
错误地合并成一个，把正确的信息丢掉。

## 三、决策

### 3.1 主规则：跟上游

冲突判定采用**否定极性翻转** + **实体重同** + **内容词重叠 ≥ 3**：

- 否定词表照抄上游 `_NEGATION_TOKENS`：
  - 中文：`不` `没` `别` `勿` `暂不`
  - 英文：`not` `won't` `wont` `no `（带尾空格，避免误匹配 noise/norm）`avoid` `never` `don't` `dont` `isn't` `isnt` `aren't` `arent`
- 内容词重叠照抄上游 `_content_tokens` + 停用词表：
  - ASCII 按空白切词，CJK 按**单字**切
  - 去掉中英文停用词（中文 `的/了/是/在/我/你/他/她/我们/他们/和/与/或/也/都/就/要/把/对/用/被/让/给`；
    英文 `the/a/an/is/are/was/were/be/to/of/for/and/or/but/in/on/at/by/with/i/you/he/she/we/they/it/this/that/these/those`）
  - 重叠数 **≥ 3** 才算同一话题
- 实体重同：我们用 **subject key**（触发词 + 实体/别名）作为「实体重同」的判据——
  这是上游 `entity_id` 在我们模型里的对应物。

**为什么必须去停用词**：不加停用词时，「我住在杭州」与「我工作在杭州」
去掉停用词后重叠只有「住/在/我」这类虚词，会被误判成冲突。
上游的停用词表就是为这个场景准备的。

### 3.2 明确不做：主语键启发式

**不采用**「subject key 相同但值不同 → supersede」作为冲突规则。

理由：
1. 它会把「leo 不吃辣」→「leo 不吃香菜」误判成冲突——这**不是**修正，
   是用户有两条并存的事实。误判会丢掉正确信息。
2. 上游明确选择了保守方向，理由是「宁可漏判，不可误判」。这条原则对个人助理同样成立：
   **把两条事实合并成一条，比多留一条要糟。**
3. 漏判的代价可控：旧值仍在库里、走 review 队列或用户可以显式修正；
   误判的代价不可控：正确的事实被 supersede，退出召回。

### 3.3 同句式换值怎么办

「我住杭州」→「我住上海」这类**极性相同但值不同**的情况：
- **不自动 supersede**。
- 归入 **review 队列**（`PromoteResult.review`），带 `conflictingAtomIds`，
  由用户或后续 M6 的 LLM 判定。

这样既不丢信息，也不让模型在不确定时替用户做主。

### 3.4 去重规则

去重照抄上游 check 4：**归一化断言签名精确匹配**，不是相似度阈值。

- 签名 = 归一化（小写、空白折叠、标点剥离）后的断言文本。
- 签名相同 → merge（补 evidence、更新 revision，不新建 atom）。
- 语义级去重（paraphrase）属于上游 `consolidate` 阶段（用 LLM `same_assertion`），
  **不在晋升里做**。我们把这条留给 M6。

> 注：早期设计里的「相似度阈值 0.85」就此作废。阈值法会把
> 「leo 不吃辣」与「leo 不吃香菜」判成相似（共享大部分 token），
> 导致误合并。

## 四、实现约束

1. **极性判定必须在 stop-word 处理之后做**，且**否定词表与上游逐字一致**——
   抽取器若要提示"丢失否定"，必须与晋升器判定一致（上游注释里明确提了这点）。
2. **冲突判定必须保守**：宁可进 review，不可自动 supersede。
3. **Task / Decision 只追加**：即使极性翻转也不 supersede——
   新的决定不取消旧的决定。
4. `Fact` / `Preference` 走 3.1 的规则。
5. **同 kind 才能比较**：跨 kind 的候选一律进 review，不合并也不 supersede
   （同名不同类 = 实体消歧场景）。

## 五、对照断言

必须写成测试固定下来，防止实现漂移：

| 断言 | 说明 |
| --- | --- |
| 「leo 不吃辣」→「leo 吃辣」 → **冲突**，走 supersede | 极性翻转（NEG → POS） |
| 「leo 不吃辣」→「leo 不吃香菜」 → **不冲突**，两条并存 | 极性相同 |
| 「我住杭州」→「我住上海」 → **不冲突**，进 review | 极性相同，值不同 |
| 「我住在杭州」→「我工作在杭州」 → **不冲突** | 去停用词后重叠 < 3 |
| 同一条候选重复两次 → **merge**，不新建 atom | 签名精确匹配 |
| 跨 kind 的同主题候选 → **review**，不合并不 supersede | 实体消歧 |
| Task/Decision 即使极性翻转也**不 supersede** | 只追加 |

## 六、影响

- `src/pipeline/promote.ts` 的冲突判定部分按本 ADR 实现。
- `src/pipeline/extract.ts` 的分类与否定词处理需与本 ADR 的否定词表保持一致。
- `docs/UPSTREAM-TRACEABILITY.md` 第二节需要登记「我们与上游一致」的部分。
- 相似度阈值参数（`similarityThreshold`）**取消**，不再出现在 API 上。
