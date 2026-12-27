---
id: ACCEPT-041
title: 前端 UI 全面重构与现代化设计体系验收手册
proposal: PROPOSAL-041
adr: ADR-040
status: ready_for_acceptance
date: 2026-12-27
---

# ACCEPT-041: 前端 UI 全面重构与现代化设计体系验收手册

> [!IMPORTANT]
> 本手册覆盖 [`PROPOSAL-041`](../proposals/PROPOSAL-041-frontend-ui-redesign.md) 与 [`ADR-040`](../decisions/ADR-040-frontend-design-system-and-ui-architecture.md) 全部 6 个阶段（Phase 0–5）的实操验收路径。请在本地或 Docker 容器中逐项核验并回复“验收通过 / LGTM”或列出具体调整意见。

---

## 1. 一键启动与基础验证命令

### 1.1 本地前端检查、测试与构建
```sh
npm --prefix web run check && web/node_modules/.bin/tsx web/test/run-all.ts && npm --prefix web run build
```

### 1.2 服务端本地单测
```sh
./gradlew :server:test
```

### 1.3 本地 Docker 构建与热更新（如已启动 Docker Daemon）
```sh
docker build -f Dockerfile.server -t test-legado-server:latest .
docker stop test-legado 2>/dev/null || true
docker rm -f test-legado 2>/dev/null || true
docker run -d --name test-legado -p 8080:8080 \
  -e ADMIN_PASSWORD=admin123 \
  -e LEGADO_SECURE_COOKIES=false \
  -v $(pwd)/.data:/data test-legado-server:latest
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:8080/index.html
```

> [!TIP]
> 若升级后浏览器仍显示旧版界面，请在 DevTools → Application → Service Workers 中注销旧 SW 并清除站点数据，或使用无痕窗口打开 `http://127.0.0.1:8080/`。

---

## 2. 逐项实操验收清单

### A. 响应式应用壳层与可配置底部导航（`AppShell` + `BottomNavConfigurator`）
- [ ] **桌面端（`>= 960px`）**：左侧显示 `240px` 侧栏，分组清晰呈现 **阅读**（书架、书库、发现、书签）与 **管理**（书源、订阅、规则、数据与设置）；点击顶部折叠按钮切换为 `68px` 图标轨，刷新页面保持折叠偏好。
- [ ] **平板端（`720px–959px`）**：默认自动收敛为 `68px` 紧凑图标轨，点击展开按钮可临时展开。
- [ ] **移动端（`< 720px`）**：默认显示 **4 栏底部 Tab 栏**（书架 / 书库 / 发现 / 更多），底部适配 `safe-area-inset-bottom`；点击「更多」弹出底部 Sheet，可直达全部未固定页面、外观主题、4 语言、PWA 检查更新、本地离线缓存、`/simple/` 墨水屏入口与退出登录。
- [ ] **自定义 2–6 栏底部导航**：进入「数据与设置 → 外观与通用」，测试：① 仅勾选 1 个固定页（总 2 栏）；② 恢复默认（4 栏）；③ 勾选 5 个固定页（总 6 栏）并调整左右顺序；确认底部 Tab 栏**实时同步更新**，在 `320px–375px` 窄屏与 `zh-CN`/`en-US`/`ja-JP` 下无横向溢出且「更多」始终保留。

### B. 5+1 多主题与 4 语言一致性
- [ ] 逐一切换 **晓白（`light`）/ 羊皮（`sepia`）/ 护眼（`paper`）/ 夜读（`dark`）/ 墨黑（`ink`）/ 跟随系统（`auto`）**，确认画布、卡片、弹窗遮罩、Toast 通知与阅读器同步更新，且无硬编码低对比度文字。
- [ ] 在「登录页」「更多菜单」「数据与设置」切换 `简体中文 / 繁體中文 / English / 日本語`，确认选中态高亮准确（`getCurrentLocale()`）且刷新后保留。
- [ ] 确认全站操作（退出登录、删除书源/规则/书签、移出书架、新建 WebDAV 文件夹、清理缓存）均使用统一 **Confirm/Prompt 对话框**（无浏览器原生 `confirm`/`prompt`/`alert` 弹窗），危险操作默认聚焦「取消」。

### C. 书架、书籍详情、书库搜索、发现与书签
- [ ] **书架网格/列表切换**：点击视图切换按钮在 `Grid` 与 `List` 间切换，刷新后保持偏好（`legado.shelfViewMode.v1`）。网格态书名严格单行省略（不出现两行截断），分组标签与当前章节同行对齐，缓存徽标仅呈现橙色 `缓存中` / 绿色计数；列表态展示封面缩略图、书名、作者、进度与快捷入口。
- [ ] **书架既有能力零回归**：48 本/页分页与悬浮翻页条不遮挡底部卡片；阅读状态筛选（全部 / 在读 / 已读完）计数正确；私密/隐藏分组不混入顶部栏与「全部」统计；全局搜索按钮位于导入本地之前；批量工具栏贴合移动端底部 Tab 上方且无重叠；`reclean` / `reparse-local` / 自定义封面上传正常。
- [ ] **独立 `#detail` 书籍详情页**：点击书架卡片 `...` 进入独立路由（可浏览器前进/后退与刷新恢复），展示封面头图、类型徽标、进度条与继续阅读主按钮；本地书**不显示**离线缓存与清除缓存操作。
- [ ] **书库搜索 / 发现 / 书签**：`SearchBox` 支持 Enter 提交、Esc 清空并聚焦；`GlobalSearchModal` 打开时不引发页面滚动条抖动；书签双栏在移动端可正常查看与编辑右栏书签列表，无硬编码色值冲突。

### D. 三大阅读器统一壳层与 Bug 修复验证
- [ ] **小说阅读器（移动端沉浸 / 桌面端可钉选）**：移动端默认全屏沉浸，轻触中央弹出半透明浮层顶/底栏（刷新正文位于移动端「更多」与桌面端顶栏；替换净化规则收敛在设置抽屉内）；桌面端支持「固定工具栏」与「钉选左侧目录」。设置抽屉包含 5+1 主题与 9 款字体（含 IPA 许可链接）。
- [ ] **小说核心引擎不变量**：连续滚动平滑无跳动、加载上一章正常、插图点击放大与加载后高度同步；平移分页逆向翻页落在末页；TTS 朗读仅在激活态响应段落点击，切章连播不误读旧正文。
- [ ] **4 项既有 Bug 修复核验**：
  1. 漫画与听书**换源后**，加入/移出书架与取消缓存操作作用于**新书源**（不再引用旧 `openBook`）；
  2. 漫画与听书加载失败后点击「重试」真实重新拉取清单；
  3. 小说同 `bookUrl` 跨 `sourceId` 换源时正确重置阅读流；
  4. 漫画与听书目录底栏明确显示**服务端预取**文案（不再误标「下载到本设备」），且本地书完全隐藏缓存区。

### E. 数据与设置中心、替换规则、书源与订阅
- [ ] **数据与设置（`#webdav`）**：顶部吸顶锚点跳转栏可平滑定位 4 个常驻可见分节：**外观与通用 / WebDAV 文件与进度同步 / 数据备份与本地书 / 离线缓存与高级调试**；主题与本地离线缓存入口与全局 `App` 状态实时联动；WebDAV 上传/建目录（自定义 Prompt）/删除均携带 `X-CSRF-Token` 正常执行；自动缓存 3 组配置与进度同步开关 intact。
- [ ] **替换净化规则（`#rules` 与阅读器设置抽屉）**：两处复用统一 `ReplaceRulesWorkspace`，无嵌套 `.modal-backdrop` 遮罩；`/#replace-rules` 旧链接自动兼容跳转至 `#rules`。
- [ ] **书源管理与订阅**：书源列表新增状态筛选胶囊（全部 / 已启用 / 已停用 / 需登录）；在书源页输入搜索关键词过滤后切换回书库搜索，全局书源范围不受污染；`SourceDebugPanel`、`SourceLoginModal`（含 `.is-blurless` WebView）、`HttpTtsManagerModal` 均无嵌套遮罩且交互顺畅。

---

## 3. 验收门禁与签字

请用户在完成上述实操检查后确认：
- **状态**：`[Deployed / Ready for User Acceptance]`
- **通过条件**：用户明确回复「验收通过」或「LGTM」后，方可标记为 `[Accepted]` 并按指令执行推送。
