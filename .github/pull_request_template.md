## 变更内容

<!-- 一两句话说明这个 PR 做了什么，关联 issue 用 Closes #<n> -->

Closes #

## 关联 issue

<!-- 列出关联的 issue 编号 -->

## 验证

- [ ] `npm run typecheck` 通过
- [ ] CI 全绿（**含 2026.11.10 / 2026.11.13 / 2026.12.1-beta.3 三个宿主版本的类型自检**）
- [ ] `node scripts/ci/check-manifest.mjs` 通过
- [ ] 新增行为有对应验证方式（测试 / 手工步骤 / 端到端验收）

## 兼容性

- [ ] 未引入新的 SDK 表面（仅用 `openclaw/plugin-sdk/*` 公开契约）
- [ ] 若改动了 provider 类型，类型仍从公开 `MemoryPluginCapability` 派生
- [ ] 若影响存储格式，说明迁移方式（`docs/` 下需同步更新）

## 安全

- [ ] 未提交任何密钥或凭据
- [ ] 记忆读取遵循 audience 规则（写入需 owner-private）
- [ ] `origin: untrusted` 内容仍被拒收
