---
id: ADR-038
title: 用 release-please 做版本化发版，砍掉滚动 latest Release
status: accepted # proposed | accepted | superseded | deprecated
date: 2026-12-06
---

# ADR-038: 用 release-please 做版本化发版，砍掉滚动 latest Release

## 1. 决策背景 (Context)

`legado-server` 从建仓起只有一套"发版"：每次 main push，`build-jar.yml` 删掉旧 Release 重建一个 `latest`，强推 `latest` tag。仓库里没有任何 `vX.Y.Z` tag，版本号卡在 `0.1.0`，CHANGELOG 是上游 Android 版 2022 年的旧文，产物名 `legado-server.jar` 不带版本。用户提出"一直直接发 Release 不好"，需要一个能追溯、能回滚的版本化机制。

只读核查发现提交历史质量足以支撑自动化：近 120 条样本里，除 18 条 merge commit 外，**全部**是 conventional 格式（feat/fix/docs/style/test/build/refactor/revert/chore），且带 scope，描述是自然语言。

用户拍板（2026-12-06）：正式版用 release-please 机器人管理版本与 CHANGELOG，人合它的 PR 才发版；滚动 `latest` Release 砍掉，只留版本化 Release；CHANGELOG 全自动生成；merge 方式改 squash 并关掉 `Allow merge commits`。

merge 方式是硬前提：网页默认的 "Create a merge commit" 产生 `Merge pull request #N from ...` 标题，不符合 Conventional Commits，release-please 解析不了（issue #1064）；正文里的 conventional 消息还会与分支上的原始 commit 重复计数（issue #2476）。维护者明确回复"建议 squash merge，没打算处理 merge commit"。PR 标题现状已 100% 合规，改造成本低。

## 2. 裁定方案 (Decision)

1. 引入 `googleapis/release-please-action@v4`，用 `GITHUB_TOKEN` + 最小权限（`contents: write`、`pull-requests: write`），不新增 PAT。
2. `release-type: simple`，SemVer；`0.x` 阶段 feat 升 minor、fix 升 patch；以 `server/build.gradle` 的版本为唯一真源，用 `x-release-please-version` 行内注释让机器人改写。
3. CHANGELOG 交给 release-please 从 conventional commit 自动生成，覆盖上游旧文。
4. 删除 `build-jar.yml` 里重建 `latest` Release/tag 的那一步，并去掉 `release: published` 触发；产物文件名带版本。
5. Docker 镜像的 `latest` tag 保留，但改成只在 `v*` tag 时打，跟随最新 release，不再随 main push 滚动（用户 2026-12-06 拍板；README 和计算巢依赖它）；版本 tag 仍由 `v*` 触发另发。
6. 旧 CHANGELOG 留档为 `CHANGELOG.legacy.md`；`web/package.json` 不联动版本，版本真源只认 `server/build.gradle`。
7. 阿里云容器镜像服务的既有 webhook（hook 672151158，监听 push，响应 200）保持不动，发版时的 push 自然触发它构建；不新增 webhook。

## 3. 备选方案与否决理由 (Alternatives Considered & Why Rejected)

- **手动 bump 版本号 + 手动打 tag**：零依赖、最可控，但版本号和 CHANGELOG 又变成人肉维护，正是要解决的问题；仓库提交已经规范，浪费了这份质量。否决。
- **每次 push main 自动递增版本发版**：无需人判断，但会把每个修拼写的小提交都变成正式版，Release 列表爆炸，"正式版"失去意义。否决。
- **release-please 用独立 PAT**：权限可以收得更细，但多一个长期凭据要轮换、要保管；GITHUB_TOKEN 加最小权限已够用。否决。
- **保留 latest Release 与版本 Release 并存**：对使用者更容易误下载到滚动版，也和"只留版本化 Release"的拍板冲突。否决。

## 4. 后果与权衡 (Consequences & Trade-offs)

- **正面**：版本号、CHANGELOG、Release notes 全自动；每次发布可追溯、可回滚；产物与镜像版本一致；不增加密钥。
- **负面**：多一个第三方 Action 要信任；建立 Release 到产物上传之间有几分钟空窗；`simple` strategy 靠注释定位版本号，标记写错会导致版本号不更新，需靠验收清单兜底。
- **遗留**：`0.1.0` 之前的历史不进新 CHANGELOG（有意）；旧 CHANGELOG 可选择留档；这些待用户拍板。
