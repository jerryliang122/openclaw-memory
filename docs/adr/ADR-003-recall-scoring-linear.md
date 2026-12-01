# ADR-003：召回打分用线性加权求和，不用乘积

状态：**已决策**（2026-12-01）
关联：issue #29、issue #14（M3 召回管线）、`docs/UPSTREAM-ORACLE.md`、ADR-001

---

## 一、背景

M3 召回管线落地时，`docs/TS-PORT-DESIGN.md` 5.4 写的是：

> **打分**：`score = relevance × recencyDecay × importance`

实现按这个公式写了（`src/recall/score.ts`）。写工具面测试的时候实测发现，
这个公式有一个**致命的产品级副作用**。

### 实测

一条 `updatedAt = 2026-01-01` 的事实，在 2026-12-01 被召回时：

```
recency = 0.5 ** (334 天 / 30 天半衰期) ≈ 0.0004
score   = relevance(1) × recency(0.0004) × importance(0.6) ≈ 0.00024
```

而 `config.minScore` 默认是 `0.05`。**这条事实被直接丢弃。**

也就是说：一个「长期记忆」插件，**只要事实超过三个月没被碰过，就再也召不出来了**。
这不是调参问题，是公式形态问题——乘积让任何一个因子归零就能把整条事实清零。

## 二、上游权威语义

上游 octop-memory v1.0.7 的 reranker
（`octop_memory/pipeline/recall/rerank.py`）用的是**线性加权求和**：

```python
DEFAULT_WEIGHTS = (0.40, 0.20, 0.15, 0.15, 0.10)
#                  (bm25,  importance, confidence, recency, layer_prior)
score = w1 * f1 + w2 * f2 + w3 * f3 + w4 * f4 + w5 * f5
```

五个因子全是**加进去的贡献**。上游的 30 天半衰期跟我们一样，
但作用方式完全不同：

| | 上游（线性） | 我们原来（乘积） |
| --- | --- | --- |
| 11 个月前的事实得分 | ≈ 0.87 | ≈ 0.00024 |
| recency 的最大贡献 | 0.15（软偏置） | 整个乘数（硬闸门） |
| 老事实还能被召回吗 | 能 | **不能** |

上游那句注释说得很清楚：

> Adjusted deliberately to give recent context a strong but **not overwhelming** bias.

**我们原来的实现把「偏置」写成了「淘汰」。**

## 三、决策

### 3.1 改成线性加权求和

```
score = w_relevance × relevance
      + w_importance × importance
      + w_recency × recency
```

权重取上游三个**适用**因子的比例，再重新归一化到 1：

| 因子 | 上游权重 | 归一化后（÷0.75） |
| --- | --- | --- |
| relevance（对应 bm25） | 0.40 | **0.53** |
| importance | 0.20 | **0.27** |
| recency | 0.15 | **0.20** |

为什么是这三个：

- 上游有 `confidence` 因子，我们的 `AtomCard` **没有这个字段**，不引入（会牵动领域模型）。
- 上游的 `layer_prior` 是分层先验；我们的召回命中**全部**是 atom 层，恒等于 1.0，
  在求和里被消掉。

所以我们复用上游的**比例**，而不是照抄五个因子的数字。

### 3.2 权重可覆盖

`ScoreOptions.weights` 允许调用方覆盖权重，形状与 `DEFAULT_SCORE_WEIGHTS` 一致。
上游也是可覆盖的（CLI `--rerank-weights`），保持同构。

## 四、影响

- `minScore` 的语义从「相对门限」变成「绝对门限」。线性打分下，
  一个词法命中的事实最低也有 `0.53 × relevance + …` 的底，不会被清零。
- 排序行为**不变**：recency 仍是偏置，新的排前面；只是老事实不再消失。
- 三个因子仍然**分别可观测**（`ScoredAtom` 保留 `relevance`/`recency`/`importance`），
  调试与断言不受影响。

## 五、回归防护

`src/recall/recall.test.ts` 里有三条专门的测试：

1. `an old fact is decayed but not annihilated` —— 11 个月前的事实在
   `halfLifeDays = 30` 下 `recency < 0.001`，但 `score > 0.5`。
2. `the final score is the weighted sum of the three factors` —— 分数确实是加权和。
3. `the default weights sum to one` —— 权重和为 1。

## 六、为什么不写「我们比上游更好」

上游在这件事上是对的：软偏置、硬淘汰在长期记忆场景下是错的。
ADR-001 说上游是**设计参考**，不是运行时依赖；但当上游的语义经过实测、
且明显更正确时，照抄语义是划算的——少一个自己发明的、没被验证的公式。

我们要自己发明的是**跑法**（纯 TS、node:sqlite、无 Python 运行时），
不是**语义**。
