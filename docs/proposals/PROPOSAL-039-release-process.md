---
id: PROPOSAL-039
title: legado-server 版本化发版机制（release-please）
status: accepted # draft | review | accepted | implemented | rejected
author: Agent & User
date: 2026-12-06
---

# PROPOSAL-039: legado-server 版本化发版机制

> 待用户审阅 User Stories 后转 `accepted`。拍板记录写在文末第 8 节。

## 1. 背景与问题痛点

当前仓库没有"发版"，只有"每次往 main 推代码就覆盖一个 `latest` Release"：

- **版本号是死的**：唯一真源 `server/build.gradle:27` 的 `version = '0.1.0'`，从建仓到现在没变过；`web/package.json:4` 同为 `0.1.0`；根 `package.json` 的 `1.0.0` 是工具链版本，与发布无关。
- **tag 只有一个**：远端唯一 tag 是 `latest`（被 workflow 反复强推），从未打过 `vX.Y.Z`。
- **Release 只有一个**：`Legado Server Continuous Build (latest)`，每次 main push 删掉重建，历史为零，无法 cherry-pick、无法回滚、无法对照"哪版修了什么"。
- **产物名丢版本**：`build-jar.yml:59` 把 `legado-server-0.1.0-all.jar` 复制成 `legado-server.jar`，下载后看不出是哪个构建。
- **CHANGELOG 是上游旧文**：`CHANGELOG.md` 停在 2022/10/02 的 Android 版条目，与本仓库无关且无人维护。
- **分支保护形同虚设**：ruleset 要求走 PR，但不要求 review、不卡 status check，自审可合。
- **merge 方式不兼容自动化**：网页 merge 默认 "Create a merge commit"，产生 `Merge pull request #N from ...` 标题（非 conventional，release-please 解析不了），正文里的 conventional 消息还会与分支上的原始 commit 重复计数（官方 issue #1064 / #2476，维护者明确建议 squash merge）。

结果：想说"哪次修了 sfacg 400"只能翻 commit 历史，想给用户一个稳定版本没有办法，镜像 `latest` 与 jar 无版本对应关系。

## 2. 目标与非目标 (Goals & Non-Goals)

### Goals

1. 每一次正式发布都有唯一、单调递增的 `vX.Y.Z` tag 与对应 GitHub Release，可追溯、可回滚。
2. 版本号与 CHANGELOG 由提交历史自动生成，人只做"合或不合"的决定。
3. Release notes 自动列出该版本包含的用户可读变更。
4. 产物（jar / dist.zip）文件名带版本号，镜像带版本 tag。
5. 保留日常构建的滚动通道，但不与正式 Release 混在同一处。

### Non-Goals

- 不改运行时：不加版本查询接口，不改 `Application.kt` 的 `/healthz`。
- 不做自动部署：不把版本自动推到阿里云计算巢、不改 README 的部署流程。
- 不改分支保护规则：ruleset 现状不动，Release PR 仍由用户自己合。
- 不动根 `package.json` 的 `1.0.0`（工具链版本，与发布无关）。
- 不引入新的密钥/PAT：只用 `GITHUB_TOKEN`。
- 不重写历史 commit。

## 3. 核心用户故事 (User Stories)

- **Story 1（日常开发）**：作为维护者，我照常把 feat/fix 合进 main，不需要手动记版本号、不需要写 CHANGELOG；一个"待发布 PR"在后台自动累积更新。
- **Story 2（决定发版）**：作为维护者，我觉得可以发了，打开那个 Release PR 扫一眼版本号和变更列表，点合并——系统自动打 `vX.Y.Z` tag、建 Release、写好 notes。
- **Story 3（拿产物）**：作为使用者，我打开 Release 页，能看到 `legado-server-0.2.0.jar` / `-dist-0.2.0.zip` 和对应的 `ghcr.io` / 阿里云 `:0.2.0` 镜像，一眼知道版本。
- **Story 4（追溯）**：作为维护者，用户在旧版报 bug，我能直接从 Release 列表定位到版本、翻到对应 commit 和 CHANGELOG 条目。
- **Story 5（回滚）**：作为维护者，某版出问题，我可以基于旧 tag 重新构建，不必靠"上次 latest 大概是什么时候"。

## 4. 方案设计

### 4.1 版本策略

- SemVer，`0.x` 阶段：`feat` → minor，`fix` → patch（开 `bump-minor-pre-major: true`），`BREAKING CHANGE` → major。
- 版本真源仍为 `server/build.gradle`，用行内标记让 release-please 改写：
  `version = '0.1.0'  // x-release-please-version`
- `web/package.json` 可选联动（generic updater + jsonpath `$.version`）；不联动也可接受，因为运行时不读它。**建议联动**，避免两处数字不一致。
- 当前 `0.1.0` 作为基线写入 `.release-please-manifest.json`；用 `bootstrap-sha` 把历史隔开，首次 Release PR 只包含基线之后的提交，避免把 428 条历史全塞进 CHANGELOG。

### 4.2 Workflow 改动

| 文件 | 动作 |
|---|---|
| `.github/workflows/release-please.yml` | 新增。push main 触发；权限 `contents: write` + `pull-requests: write`；用 `googleapis/release-please-action@v4` + `GITHUB_TOKEN` |
| `release-please-config.json` | 新增。`release-type: simple`、`bump-minor-pre-major: true`、`changelog-path: CHANGELOG.md`、`extra-files` 指向 build.gradle / web/package.json |
| `.release-please-manifest.json` | 新增。`{".": "0.1.0"}` |
| `.github/workflows/build-jar.yml` | 删掉 "Recreate latest release & tag" 整步；删掉 `release: published` 触发；产物改名 `legado-server-<version>.jar` 与 `-dist-<version>.zip`；tag 构建时用 `gh release upload` 只传文件、不覆盖 release-please 写的 notes |
| `.github/workflows/docker.yml` | 去掉 `type=raw,value=latest,enable=...main...` 那条；改成 `latest` 只在 `v*` tag 时打，跟随最新 release；版本 tag（`{{version}}`、`{{major}}.{{minor}}`、sha）保留 |
| `CHANGELOG.md` | 先改名留档为 `CHANGELOG.legacy.md`（用户拍板），再由 release-please 接管新建；旧的上游 2022 条目不进新 CHANGELOG |
| `web/package.json` | **不动**（用户拍板"没必要跟着升"）；版本真源只认 `server/build.gradle`。`extra-files` 不再包含它 |

### 4.2.1 merge 方式（用户已拍板：改 squash）

- GitHub 仓库设置：关掉 `Allow merge commits`，只留 squash / rebase；PR 标题保持 conventional（现状已 100% 合规）。
- 顺带把 squash 提交消息设置成"只用 PR 标题"（`squash_merge_commit_title=PR_TITLE`、`squash_merge_commit_message=PR_BODY` 或 `BLANK`），避免 branch 上一堆 commit message 被拼进 squash 正文、再次引入非 conventional 文本。
- 这是 release-please 官方唯一推荐的做法；否则 merge commit 会既解析失败又造成 CHANGELOG 重复条目。

### 4.3 关键顺序（避免空 Release 与 notes 被覆盖）

1. 用户合掉 Release PR → release-please 写 CHANGELOG、打 tag `vX.Y.Z`、建 Release（notes 来自 CHANGELOG）。
2. tag push 触发 `build-jar.yml`：构建、**只上传**带版本文件到该 Release，不写 body。
3. tag push 触发 `docker.yml`：推 `:X.Y.Z` 镜像。
4. main push / tag push 触发既有阿里云 CR webhook：自动构建阿里云镜像（现有机制，不动）。

`release-please` 建 Release 到构建产物上传之间有几分钟空窗，Release 页短暂没有下载文件——可接受；不为了消除它引入额外的等待或二次 workflow。

### 4.4 待发布 PR 的节奏

release-please 会在 main 上维持一个持续的 Release PR：每次 feat/fix 合入，它追加版本号与 CHANGELOG 草稿。用户决定何时合它。建议节奏：**攒几个相关改动合一次**，不要每次 push 都发版；具体频率由用户掌握，不写死在流程里。

## 5. 验收基准 (Acceptance Criteria)

- [ ] 合掉一个 Release PR 后，远端出现 `vX.Y.Z` tag，Release 标题含版本号，notes 列出该版 commits。
- [ ] `server/build.gradle` 的版本号被自动 bump，`web/package.json` 同步（若采纳联动）。
- [ ] 该 Release 下挂着 `legado-server-<version>.jar` 与 `legado-server-dist-<version>.zip`，文件名带版本。
- [ ] main push 不再创建/覆盖任何 Release；`latest` tag 不再被强推。
- [ ] `ghcr.io/lukelzlz/legado-server:<version>` 镜像被推出；`:latest` 仍随 main 滚动。
- [ ] 第二次发版时，CHANGELOG 只含基线之后的增量，不含历史 428 条。
- [ ] 验一版：`gh release view vX.Y.Z --json name,body,assets` 与 `git ls-remote --tags origin` 对照。

## 6. 边缘情况

- **合 Release PR 后又 push 了 main**：release-please 自动更新同一个 Release PR，不会产生两个待发布 PR。
- **构建失败但 Release 已建**：Release 存在但无产物。修 CI 后对同一 tag 重跑 `build-jar.yml` 上传即可，不需要删 Release 重来。
- **版本号冲突**：manifest 与 build.gradle 不一致时以 manifest 为准，build.gradle 由 extra-files 覆盖；不要手动改 build.gradle 版本号。
- **首次接管上游 CHANGELOG**：旧文被替换，若想留档，先把 `CHANGELOG.md` 改名为 `CHANGELOG.legacy.md` 再让 release-please 建新文件（可选项，见第 8 节）。

## 7. 风险与权衡

- release-please 是 Google 维护的第三方 Action，需要 `contents: write` + `pull-requests: write`；权限范围是仓库级，用户已确认用 GITHUB_TOKEN 不加新密钥。
- `simple` strategy 不绑定 Java/Gradle 生态，靠行内注释改版本号——标记写错会导致版本号不更新，验收清单里显式检查。
- 首次接入会把 `0.1.0` 当基线，之前的历史不再进 CHANGELOG；这是有意的取舍。

## 8. 用户拍板

- [x] merge 方式：**改 squash**，关掉 `Allow merge commits`（2026-12-06 拍板）；已实测 `allow_merge_commit=false`、`squash_merge_commit_title=PR_TITLE`、`squash_merge_commit_message=BLANK`
- [x] Docker `:latest` 镜像保留，但改成**只在 `v*` tag 时打**，跟随最新 release（2026-12-06 拍板）
- [x] 旧 `CHANGELOG.md` 留档为 `CHANGELOG.legacy.md`（2026-12-06 拍板）
- [x] `web/package.json` 不联动版本号（2026-12-06 拍板）
- [x] 阿里云 CR webhook 不新增：现有 hook 672151158 监听 push 且响应正常，发版时的 push 自然触发；其构建规则绑定分支还是 tag 待用户查控制台，不影响本方案
- [x] User Stories 已审阅确认（2026-12-06），提案转 `accepted`

User Stories 已由用户审阅并确认（2026-12-06），提案转 `accepted`，进入实施阶段。

拍板后本节补写结论、状态改 `accepted`，再开始实施。
