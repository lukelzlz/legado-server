---
id: PROPOSAL-041
title: 前端 UI 全面重构与现代化设计体系方案
status: accepted # draft | review | accepted | implemented | rejected
author: Agent & User
date: 2026-12-27
---

# PROPOSAL-041: 前端 UI 全面重构与现代化设计体系方案

## 1. 业务背景与现状痛点审计

经过近 40 轮功能迭代，Legado Headless Web 端已覆盖小说阅读（连续滚动 / 平移分页 / 双轨锚点 / TTS 朗读 / 正文插图）、漫画阅读、有声书播放、书架分组与私密分组、多书源流式搜索与发现、书源调试与健康检查、替换净化规则、RSS 订阅、书签管理、WebDAV 文件管理与进度同步、本地书解析、PWA 离线缓存以及 4 语言国际化（1,625 个词条 100% 对等）等完整能力。

然而，在只读全量代码审计后，当前前端在**视觉统一性、信息架构、移动端人体工学、弹层治理与工程可维护性**五个维度已积累严重结构债，制约后续演进：

### 1.1 巨石组件与职责高度耦合

| 文件 | 规模 | 现状问题 |
| :--- | :--- | :--- |
| `web/src/main.tsx` | 4,892 行 (219 KB) | 单文件塞入全部 10 个路由视图、`SourcesPage`(486L)、`LibraryPage`(198L)、`ShelfPage`(1,094L)、`BookManageModal`(793L)、`BookInfoEditModal`(583L) 等 10 个内嵌弹窗与 `App`(433L)；顶层执行 `import './styles.css'` 与 `createRoot`，导致整个应用壳层无法被 Node 测试套件直接导入。 |
| `web/src/ReaderScreen.tsx` | 3,456 行 (159 KB) | 连续流状态机、分页排版、手势/键盘导航、TTS 控制器、缓存轮询与全部阅读器 DOM/弹窗混写于单一组件。 |
| `web/src/WebDavSettingsPage.tsx` | 1,201 行 (63 KB) | 在单一“WebDAV”导航标签下杂糅了 6 类毫无从属关系的领域：WebDAV 文件管理、阅读进度同步、全量备份/自动导出、小说/漫画/听书自动缓存、调试缓存工具、本地书导入。 |
| `web/src/ReplaceRulesPage.tsx` & `ReplaceRulesModal.tsx` | 1,072 行 + 683 行 | 页面态与阅读器弹窗态各自维护一套几乎相同的规则列表、编辑表单与导入弹窗，且 `ReplaceRulesModal.tsx` 含 41 处内联样式与 2 层嵌套 `.modal-backdrop`。 |
| `web/src/MangaReaderScreen.tsx` & `AudiobookPlayerScreen.tsx` | 1,025 行 + 1,307 行 | 与 `ReaderScreen.tsx` 各自复制目录抽屉、缓存范围按钮网格与设置面板，缺乏统一阅读器壳层。 |

### 1.2 CSS 体系失控与视觉碎片化

- **巨型单文件堆积**：`web/src/styles.css` 高达 **8,102 行（279.8 KB）**，外加分散的 `sourceDebugPanel.css`（68L）与 `readerFonts.css`（33L）。
- **令牌严重匮乏且存在静默失效**：全站仅定义 15 个 `--var` 令牌，却散落 **119 处硬编码 hex**、**92 处 `rgb(a)`**、**23 处 `!important`**、**25 处 `backdrop-filter`**；存在未定义 CSS 变量导致主题色静默失效：`--text`（8 次，影响 `SourceLoginModal`）、`--text-muted`（6 次）、`--bg`（3 次，影响 `WebDavSettingsPage` 同步/导出卡片）。
- **层级与断点失序**：全站存在 **22 个离散 `z-index` 值**（`0` 至 `10000`），其中 `.modal-backdrop` 与 `.app-page-header` 同为 `z-index: 100`；存在 **11 套互不对齐的媒体查询断点**（420/480/600/640/720/768/860/900/960/1180px）。
- **组件视觉分裂**：按钮衍生出 `subtle-button`、`secondary-button`、`ghost-button`、`danger-button`、`shelf-batch-action-btn`、`network-import-*-btn` 等 6+ 套互不统一的样式；图标混用 SVG 与 Unicode `✕` / Emoji 标签；`Logo.tsx` 使用静态 SVG 渐变 ID（`logoTealGrad` 等），多实例渲染存在 ID 冲突风险。

### 1.3 信息架构、弹层与移动端人体工学缺陷

1. **顶栏导航拥挤与入口失效**：`AppHeader.tsx` 平铺 **8 个一级文本按钮**（书库、发现、书架、书签、书源、订阅、替换规则、WebDAV），移动端只能横向滚动且被迫隐藏品牌名；PWA 快捷方式 `/#replace-rules`（`vite.config.ts:67`）与路由 `#rules` 不匹配导致跳转失效；`AppHeader.onOpenReplaceRules` 与壳层 `<ReplaceRulesModal />` 已成为不可达死代码。
2. **过度依赖原生浏览器弹窗**：全站仍有 **18+ 处 `window.confirm` / `window.prompt` / `alert`**（登出、批量删除、清理缓存、新建 WebDAV 目录、HTTP TTS 校验等），在 PWA 全屏与暗色模式下视觉割裂且阻塞主线程。
3. **弹窗尺寸与嵌套缺陷**：`styles.css:7509-7548` 强制弹窗拥有 `min-height: min(88vh, 820px)`（桌面）/ `92vh`（移动），导致 `.batch-move-modal` 等小型确认框被拉成巨型空洞面板；`SourceLoginModal`、`ReplaceRulesModal`、`HttpTtsManagerModal`、`NetworkImportModal` 仍存在嵌套 `.modal-backdrop`；部分弹窗缺失无障碍 `role="dialog"` / 焦点管理；`GlobalSearchModal` 仍通过修改 `document.body.style.overflow` 锁滚。
4. **移动端与无障碍痛点**：`web/index.html:5` 设置 `maximum-scale=1.0, user-scalable=no` 违反 WCAG 缩放无障碍规范；`.shelf-batch-bar`（`styles.css:951`）硬编码 `bottom: 24px` 缺失 `var(--safe-bottom)`；23 处仍使用 `100vh`/`92vh` 而非动态视口单位 `dvh`/`svh`。
5. **跨页状态耦合与路由黑魔法**：`#detail` 详情页依赖 `.shelf-page.detail-mode > *:not(.book-detail-page):not(.modal-backdrop) { display: none; }` 隐藏兄弟节点；`SourcesPage.load()` 搜索过滤书源后回写全局 `App.sources` 造成跨页状态污染。

### 1.4 三大阅读器割裂与待顺带修复的既有 Bug

- **体验割裂**：仅小说阅读器实现了抽屉关闭焦点归还、`Esc` 快捷键、`document.title` 动态更新与桌面侧边目录钉选；`.reader-drawer-right` 遗漏 `:not(.open) { visibility: hidden; }` 导致收起后仍可被键盘 Tab 聚焦；小说阅读器存在 **12 个按钮缺少 `type="button"`**。
- **审计发现的 5 个真实缺陷（纳入本次重构一并修复）**：
  1. `MangaReaderScreen` 与 `AudiobookPlayerScreen` 在换源后，`toggleShelf` / `refreshShelfState` / `cancelCache` 仍读取过期 `openBook` 而非 `activeBook`；
  2. 漫画与听书加载失败后的重试按钮调用 `setChapterIndex(c => c)`，React 状态未变化导致重试静默失效；
  3. `ReaderScreen.handleSwitchSource` 仅在 `bookUrl` 变化时重置流，若同 `bookUrl` 切换至不同 `sourceId` 会漏重置；
  4. 漫画与听书目录复用小说端 `reader.downloadToDevice`（“下载到本设备”）文案，实际仅触发服务端预取；
  5. `AppHeader.tsx:182` 与 `Login.tsx:66` 使用 `i18n.language === loc.code` 判断高亮而非 `getCurrentLocale()`。

---

## 2. 设计目标与非目标 (Goals & Non-Goals)

### 2.1 设计目标 (Goals)

1. **确立「静雅书房（Editorial & Literary Calm）」统一设计语言**：围绕长时间沉浸阅读重构色彩、排版、间距、圆角、海拔与微动效，以内容与封面为主角，大幅降低界面视觉噪音。
2. **重构全端响应式信息架构与导航**：告别 8 标签平铺拥挤与“WebDAV”大杂烩；提供清晰的一级阅读导航 + 二级管理/设置组织，全面适配桌面宽屏、平板与 iOS/Android PWA 安全区。
3. **建设零重型依赖的现代化 CSS 与基础组件体系**：遵循 Modern Web Guidance 标准，落地 `@layer` 级联层、4 级 CSS Custom Properties、`@container` 容器查询、原生 `<dialog>` 弹层、统一确认对话框与语义图标体系。
4. **三大阅读器壳层统一与核心引擎解耦**：将 `ReaderScreen.tsx` 拆解为无头业务 Hooks + 共享展示壳层，统一小说、漫画、听书的顶栏、目录抽屉、缓存面板与键盘无障碍体验，并彻底拆解 `main.tsx` 巨石文件。
5. **渐进式安全交付与零回归**：按 Phase 0–5 独立交付，每个阶段均可通过 `npm --prefix web run check && npx tsx web/test/run-all.ts`，并完整守恒既有功能、4 语言 i18n、离线缓存与阅读器状态机不变量。

### 2.2 非目标 (Non-Goals)

- **零后端破坏性变更**：不修改 Ktor API 路径/契约、`ApiError.code` 枚举、数据库 Schema 或 `StaticWeb.kt` 打包约定（前端产物仍构建至 `web/dist`）。
- **零功能退化或删减**：不移除任何现有能力——包括隐藏/私密书架分组、WebDAV 协议直连与备份、RSS 订阅、替换净化规则、HTTP TTS 自定义引擎、漫画、听书、离线缓存、本地 TXT/EPUB 导入、4 语言切换、PWA 更新提示及 `/simple/` 墨水屏入口。
- **严禁引入重型第三方 UI/状态/虚拟滚动依赖**：遵循 `AGENTS.md §2` 复杂度惩罚，不引入 MUI / Ant Design / Chakra / Tailwind CSS / CSS-in-JS 运行时 / `react-window` / `virtua` / Redux。
- **不重写已稳定验收的阅读器底层算法**：`ADR-039` 连续滚动状态机与双轨锚点、平移分页分栏排版、TTS 相对时钟与 5 分片前瞻、书架 48/页分页（`shelfPaging.ts`）均保持语义与算法不变，仅解耦封装其 UI 呈现层。
- **不改动 `/simple/` 墨水屏静态页面**：`server/src/main/resources/simple/` 保持原样并继续受 `navigateFallbackDenylist` 与 `escapeHijackedSimpleEntry()` 保护。

---

## 3. 美学方向与设计语言 (Design Language)

### 3.1 美学理念：「静雅书房（Editorial & Literary Calm）」

Legado Web 的核心场景是**日均数小时的深度阅读**与**高频精准的书源/书架管理**。新视觉体系拒绝“后台报表风”的密密麻麻分割线，也拒绝过度饱和的毛玻璃装饰：
- **纸墨质感优先**：主画布采用低疲劳微暖纸白 / 豆绿护眼 / 羊皮纸 / 深夜墨青 / 极简纯黑，卡片通过细腻的背景明度阶梯（Canvas → Surface → Elevated）与 `1px` 低对比度微边区隔，而非重阴影。
- **书香点缀色**：延续并提纯现有「松烟青绿（Pine Jade）」作为品牌主色，辅以「琥珀暖金（Amber）」用于书签/亮点、「朱砂砖红（Cinnabar）」用于危险确认，克制克柔、不抢正文焦点。
- **内容优先降噪**：工具栏与导航紧凑克制（固定栏高度严格 `< 12%` 视口高度），低频调试项与高级排版滑块使用原生 `<details>` 折叠披露。

### 3.2 排版规范（Typography）

- **双轨字体家族**：
  - `--font-ui`：现代无衬线系统字体栈（`Inter, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif`），保障导航、表单与表格清晰锐利。
  - `--font-display`：温润衬线（`Georgia, "Songti SC", "Noto Serif SC", serif`），用于品牌标识、书架大标题与沉浸式书名展示。
  - `--font-mono`：等宽字体栈，用于规则正则、书源 URL、调试日志与 WebDAV 路径。
  - **数字对齐**：章号、阅读百分比、音频时长、缓存计数与文件大小统一使用 `font-variant-numeric: tabular-nums`，杜绝播放或加载时数字抖动。
- **字号与弹性容器**：
  - UI 字号全面采用 `rem` 阶梯（`0.75rem` / `0.8125rem` / `0.875rem` / `1rem` / `1.25rem` / `1.5rem`），尊重浏览器根字号缩放（满足 WCAG 1.4.4 缩放 200% 不溢出）。
  - 严禁对包含文字的按钮、标签、Tab、卡片设置固定 `height` / `block-size`，统一使用 `min-block-size` + `padding-block`（满足 WCAG 1.4.12 文本间距扩展与 `en-US`/`ja-JP` 长文案折行）。
  - 短标题（`h1, h2, h3`）渐进启用 `text-wrap: balance`；**严禁在 WebKit CJK 阅读正文上启用 `text-wrap: pretty`**（规避实测已知的 40px 右边距渲染缺陷）。
  - 正文阅读字体完整保留现有 9 款选项（宋体/黑体/楷体/仿宋/系统 + 4 款自托管 WebFont：`readerFonts.css` 保持按需加载与 IPA 许可链接）。

### 3.3 多主题色板与 4 级 Design Tokens

在保留现有 `light`、`paper`、`dark` 三个核心主题键值 100% 向后兼容的基础上，**已确认扩展至 5 套预设主题 + `auto` 跟随系统 `prefers-color-scheme`**（同步更新 `APP_THEMES` 与全部 4 个语言包，详见 §8 决策 #3）：

| 主题 Key | 定位 | `color-scheme` | `--canvas` 画布 | `--surface` 卡片 | `--ink` 主文字 | `--muted` 次文字 | `--accent` 主色 | 对比度基准 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `light` | 清晨素纸（默认） | `light` | `#f7f7f4` | `#ffffff` | `#1c211e` | `#556159` | `#1f7553` | ≥ 13.5:1 / ≥ 5.4:1 |
| `sepia` | 暖杏羊皮（长读护眼） | `light` | `#f4ede0` | `#fbf7ee` | `#2f261d` | `#6c5e4e` | `#9a5b25` | ≥ 11.8:1 / ≥ 5.0:1 |
| `paper` | 护眼豆绿（保留经典） | `light` | `#ebf1e4` | `#f7faf2` | `#293429` | `#526252` | `#3d7042` | ≥ 11.4:1 / ≥ 5.1:1 |
| `dark` | 深夜墨青（柔和暗色） | `dark` | `#181c1a` | `#222724` | `#eaece8` | `#9fa8a1` | `#64b88d` | ≥ 13.2:1 / ≥ 5.8:1 |
| `ink` | 极简墨黑（OLED/高对比） | `dark` | `#0b0c0c` | `#161818` | `#f2f3f0` | `#a4aca6` | `#74c79c` | ≥ 17.5:1 / ≥ 7.2:1 |

**现代色彩工程约束**：
1. **防白屏闪烁**：`web/index.html` 声明 `<meta name="color-scheme" content="light dark">`，`:root` 按主题设置 `color-scheme: light` 或 `color-scheme: dark`，同步美化原生滚动条与表单控件。
2. **三层主题防御（零退化）**：`:root` 定义完整默认兜底令牌 + 同步挂载 `theme-*` 类至 `document.documentElement` 与 `document.body` + 所有 Portal 根节点显式挂载 `theme-${theme}`；消除全部硬编码 hex/rgb 与未定义 `--text`/`--bg` 变量。
3. **安全混色与无障碍**：动态派生悬停/柔和态使用 `color-mix(in oklab, ...)`（**禁用 `in oklch` 与中性色混合**，规避 Chromium 低彩度偏红 Bug）；全面支持 `@media (forced-colors: active)` 高对比模式（状态不仅依赖颜色，叠加图标/边框表达）。

### 3.4 空间、圆角、海拔、图标与微动效

- **空间阶梯**：`--space-1: 4px`、`--space-2: 8px`、`--space-3: 12px`、`--space-4: 16px`、`--space-5: 20px`、`--space-6: 24px`、`--space-8: 32px`。
- **圆角阶梯**：`--radius-xs: 6px`（标签/徽章）、`--radius-sm: 10px`（按钮/输入框）、`--radius-md: 14px`（卡片/面板）、`--radius-lg: 20px`（弹窗/移动端底部 Sheet）、`--radius-pill: 999px`（胶囊筛选）。
- **海拔与毛玻璃克制**：仅 3 级阴影（`--shadow-sm`、`--shadow-md`、`--shadow-lg`）；毛玻璃（`backdrop-filter`）仅保留在页头与浮层底栏，**严禁在书籍角标（`ShelfKindTag`）、大列表卡片、有声书封面模糊层（保持独立 `filter: blur()`）以及含 `<iframe>` 的弹窗（`SourceWebViewModal` / `SourceLoginModal` 保持 `.is-blurless`）中使用**。
- **语义 `z-index` 阶梯（收敛 22 级 → 5 级）**：`--z-sticky: 100`（页头/吸顶条）、`--z-floating: 200`（悬浮翻页/批量操作条/朗读条）、`--z-drawer: 300`（侧边抽屉）、`--z-modal: 400`（弹窗与确认框，原生 `<dialog>` 自动进入 Top Layer）、`--z-toast: 500`（全局通知与 PWA 横幅）。
- **动效与触摸规范**：
  - 仅动画化 `opacity` 与 `transform`/`translate`；动效规则置于 `@media (prefers-reduced-motion: no-preference)` 内渐进启用，禁止全局 `0.01ms` 清零；严禁对 `scrollbar-color` 添加 `transition`（规避 WebKit 闪烁 Bug）。
  - 触摸目标遵循 `@media (pointer: coarse) { --target-size: 44px; }`（桌面 `--target-size: 32px` / 最小 `24px`，满足 WCAG 2.5.5 / 2.5.8）。
- **图标与组件原语统一**：
  - 扩展 `icons.tsx` 补齐关闭（`CloseIcon`）、方向箭头、警告/成功/信息状态、列表/网格切换、侧栏折叠等图标（统一 `1.75px` 线宽、`currentColor`、装饰图标强制 `aria-hidden="true"`），彻底清除 UI 中的 Unicode `✕` 与 Emoji 标签。
  - 修复 `Logo.tsx` 使用 `React.useId()` 生成带前缀的唯一渐变 ID（格式 `` `${uid}-logoTealGrad` `` / `` `${uid}-logoGoldGrad` `` / `` `${uid}-logoGoldDark` ``），兼顾多实例防冲突与既有 `HeaderMenu.test.ts` 的子串断言。
  - 统一 4 级按钮变体（`btn-primary`、`btn-secondary`、`btn-ghost`、`btn-danger`）与 3 级尺寸（`sm`/`md`/`lg`），过渡期保留既有 11 个语义按钮类名映射至统一令牌，所有异步按钮内嵌 `<ButtonSpinner />` 并在 `.is-loading`/`[aria-busy="true"]` 期间施加 `pointer-events: none`。

---

## 4. 信息架构与响应式导航体系

### 4.1 信息架构重组：阅读核心 vs 管理工具

将原平铺在顶部的 8 个平等标签重组为**两层清晰心智模型**，在保留全部 10 个既有 Hash 路由（且补齐 `#replace-rules -> rules` 别名）的前提下，彻底释放视觉呼吸感：

```mermaid
flowchart TB
    Shell["AppShell (全局主题 / 认证 / PWA / ConfirmProvider / Toast)"]
    Shell --> Core["阅读核心区 (高频)"]
    Shell --> Manage["资源与系统区 (中低频)"]
    Shell --> Reader["沉浸阅读全屏态 (#reader)"]

    Core --> Shelf["书架 (#shelf) & 独立书籍详情 (#detail)"]
    Core --> Library["书库搜索 (#library)"]
    Core --> Explore["发现 (#explore)"]
    Core --> Bookmarks["书签 (#bookmarks)"]

    Manage --> Sources["书源管理 (#sources)"]
    Manage --> Subs["RSS / 规则订阅 (#subscriptions)"]
    Manage --> Rules["替换净化规则 (#rules)"]
    Manage --> Settings["数据与设置 (#webdav 路由兼容)"]

    Reader --> Novel["小说阅读器"]
    Reader --> Manga["漫画阅读器"]
    Reader --> Audio["有声书播放器"]
```

### 4.2 桌面端与移动端自适应导航壳层

| 视口形态 | 断点 | 导航布局 | 关键体验细节 |
| :--- | :--- | :--- | :--- |
| **桌面端** | `>= 960px` | **左侧精简导航栏（Sidebar / Rail）** + 右侧主内容区（顶部紧凑 Contextual Header） | 展开宽 `224px`（图标 + 名称 + 分组标题「阅读」「管理」），支持一键折叠为 `68px` 图标轨；左下角固定快捷入口：主题切换、语言切换、离线缓存、PWA 更新提示与登出；搜索进行中在「书库」图标显示脉冲指示点。 |
| **平板 / 窄桌面** | `720px – 959px` | 默认 `68px` 图标轨（可点击展开抽屉），主内容单栏流畅自适应 | 留出最大书籍展示宽度，工具栏自动 `flex-wrap: wrap` 防止多语言文案截断。 |
| **移动端 / PWA** | `< 720px` | **顶部精简单行页头（`48px + --safe-top`）** + **底部可配置固定 Tab 栏（`56px + --safe-bottom`）** | 底部 Tab 栏支持在「数据与设置 → 外观与通用」中由用户自由配置 **2–6 栏**（**默认 4 栏**：**书架 / 书库 / 发现 / 更多**）；实现为从 8 个一级页面中任选 **1–5 个固定页** + 恒定保留 **「更多」** 槽位（确保任何页面永不失联），持久化于 `localStorage` 键 `legado.mobileBottomNav.v1` 并支持一键恢复默认；每项采用 `flex: 1 1 0; min-width: 0` 紧凑等分布局，确保 6 栏在 320px–375px 及 4 语言下均不溢出。点击「更多」打开底部 Sheet / 抽屉，聚合未固定的一级入口、离线缓存、外观/语言、`/simple/` 墨水屏入口与退出登录；`html` 设置 `scroll-padding-bottom` 与 `scroll-padding-top` 防止键盘聚焦被固定栏遮挡。 |

> **关键修复与兼容**：
> - 同步修复 `web/vite.config.ts` 中 PWA shortcut `/#replace-rules` 为 `/#rules`，并在路由器中将 `#replace-rules` 兼容重定向至 `rules`。
> - 移除 `web/index.html:5` 中的 `maximum-scale=1.0, user-scalable=no`，保留 `width=device-width, initial-scale=1.0, viewport-fit=cover`，恢复无障碍缩放能力。
> - 清理死代码 `AppHeader.onOpenReplaceRules` 与壳层冗余 `<ReplaceRulesModal />`。

### 4.3 统一弹层层级与交互规范（Overlay Governance）

遵循 Modern Web Guidance 弹层选型规则，全站所有浮层收敛为 4 种标准原语，**彻底禁止 `.modal-backdrop` 嵌套**：

1. **Blocking Dialog（阻塞式弹窗，`ui/Dialog.tsx`）**：
   - 优先使用原生 `<dialog>` + 客户端 `showModal()`（浏览器原生接管 Top Layer、页面 `inert`、焦点锁定与归还、`Esc`/移动端返回手势），配合 `dialog:modal { overscroll-behavior: contain }` 与 `dialog::backdrop { overflow: hidden; overscroll-behavior: contain }` 阻止滚动穿透，**严禁锁定 `html`/`body` 滚动条**；同时为 `dialog::backdrop` 提供具体主题回退色值（不单靠 `var(--*)` 继承，兼容 Safari `< 17.4` / Chromium `< 122`）。
   - **Top Layer 与 Toast / PWA 横幅协同（关键防遮挡）**：因 `<dialog>.showModal()` 会进入 HTML Top Layer 压过一切 `z-index` 并使非 Top Layer 兄弟节点变为 `inert`，`ToastContainer` 与 `PwaManager` 更新横幅必须采用 `popover="manual"` 同步晋升至 Top Layer（每次弹出 Toast 或打开模态框后调用重排 `showPopover()` 使其位于当前 Top Layer 最顶层，确保弹窗内触发的 `toast.*` 永不被遮挡且可点击关闭；不支持 Popover API 的旧浏览器平滑回退至 `--z-toast: 500`）。
   - 按尺寸语义分级（`sm: 420px` / `md: 580px` / `lg: 820px` / `xl: 1040px`），彻底废除旧版强制 `min-height: 88vh / 92vh` 的粗暴样式，移动端宽弹窗自动演进为底部圆角 Sheet（`max-height: 90dvh` + `var(--safe-bottom)`）。
   - 含 `<iframe>` 的弹窗（`SourceWebViewModal`、`SourceLoginModal`）强制挂载 `.is-blurless` 禁用 `backdrop-filter`，避免 60→8 FPS 掉帧。
2. **Confirm & Prompt Dialog（统一确认/输入弹窗，`ui/ConfirmDialog.tsx`）**：
   - 通过应用级 `ConfirmProvider` 提供异步 `confirm()` / `prompt()` API，**100% 替换全站 18+ 处原生 `window.confirm` / `window.prompt` / `alert`**；危险操作明确标识 `tone="danger"`，默认 `autofocus` 落在安全取消按钮上（遵循无障碍规范）。
3. **Side Drawer / Bottom Sheet（抽屉，`ui/Drawer.tsx`）**：
   - 用于阅读器目录、阅读设置、移动端「更多」菜单与书籍筛选；高度采用 `100svh`（避免 iOS 地址栏动态伸缩引起抽屉高度跳动），收起态严格设置 `visibility: hidden` + `inert` 防止键盘穿透聚焦，关闭时自动归还焦点至触发按钮。
4. **单层互斥弹窗栈（推广 `shelfModalStack.ts` 模式）**：
   - 凡涉及子级弹窗的页面（书架 `shelf → manage → clearCacheScope`、`SourceLoginModal`、`ReplaceRulesWorkspace`、`HttpTtsManagerModal`、`NetworkImportModal`），全部改为兄弟挂载的显式栈状态切换（子弹窗关闭自动返回父弹窗），彻底消灭双层叠加 `.modal-backdrop`。

---

## 5. 核心页面与阅读器全量重构方案

以下覆盖应用内全部 11 类功能域，确保**零功能遗漏、零逻辑回退**：

### 5.1 登录页 & PWA 更新横幅（`LoginScreen` + `PwaManager`）

- **布局重构**：居中书房卡片（品牌 `Logo` + 标题 + 密码输入 + 登录主按钮 + 右上角紧凑主题/语言切换），背景采用细腻径向渐变纸感纹理，移动端键盘弹起时借助 `100dvh` 居中不裁切。
- **不变守卫**：`PwaManager` 必须在**登录页与主应用双挂载**；保留 `reg.waiting && navigator.serviceWorker.controller` 立即提示、`focus`/`visibilitychange`/`pageshow` + 5 分钟轮询检测、以及菜单内版本号与“检查更新”按钮；修复 `Login.tsx` 语言选中判断改为 `getCurrentLocale()`。

### 5.2 书架与独立书籍详情（`ShelfPage` + `BookDetailPage`）

- **书架工具栏、阅读状态筛选与分组**：
  - 顶部保留**分组胶囊条**（横向平滑滚动 + 渐隐边缘提示）、**阅读状态筛选条**（`全部 / 正在阅读 / 已读完` 及联动隐藏分组过滤后的 `statusCounts`）与操作组：**本地/书架全局搜索按钮**（`.shelf-search-btn`，触发 `GlobalSearchModal` 三模式 `shelf`/`toc`/`content`，严格排在本地导入按钮之前以满足 `global-search.test.ts`）、上传本地书、视图切换（网格/列表）、排序、批量管理、分组管理。
  - **私密/隐藏分组守卫**：隐藏分组严格排除在顶部 Tab、「全部」分组及数量/状态统计之外，仅在「分组管理」弹窗内通过独立入口查看与切换（`ADR-036`）。
- **容器查询版 `BookCard` 与双视图**：
  - 引入 `@container` 容器查询，卡片根据自身可用宽度自适应布局；封面严格锁定 `aspect-ratio: 2 / 3` + 柔和书脊微阴影（防止 CLS），保留 `BookCover` 四级回退链与 `ShelfKindTag` 四态互斥角标（`local > comic > audio > novel`，移除无谓 `backdrop-filter`）。
  - **网格视图（严格守恒既有用户契约）**：封面 + 精简阅读进度细条 + **书名严格单行省略**（`white-space: nowrap; text-overflow: ellipsis;`，**禁用 `-webkit-line-clamp` 两行截断**，严格遵循 `shelf-card-display.test.ts` 已锁定的用户回退决议）+ 章节元信息行 `.shelf-card-meta`（行内紧跟分组标签，不堆叠换行）+ 缓存状态徽标严格守恒 `caching`（橙色）与 `ready`（绿色）语义（不引入黑色 `cached` 或 `cacheFailed`）。
  - **列表视图**：封面缩略图 + 完整作者/来源/更新状态/进度百分比/快捷继续阅读按钮。
- **分页、批量操作与性能红线**：
  - 完整保留 `shelfPaging.ts`（48 本/页 + 增量「加载更多」+ 悬浮翻页条）；为悬浮翻页条预留独立底部安全留白（gutter），确保永不遮挡底部书籍卡片点击（`elementFromPoint` 回归）；**严禁使用 `content-visibility: auto`**（`ADR-037 §6`）。
  - **批量操作条**：固定底栏增加 `bottom: calc(16px + var(--safe-bottom))`（移动端避开底部 Tab 栏），保留“跨筛选页仍有 N 本已选”明确提示，以及全部既有批量操作：**批量移动分组**、**批量重跑替换净化（`reclean`）**、**批量移出书架**（接入统一 `ConfirmDialog`）。
- **独立 `#detail` 书籍详情页**：
  - 将原内嵌在 `ShelfPage` 里的 `BookManageModal`（793L）升级为真正的一等路由视图 `BookDetailPage`（顶部返回栏 + 封面元数据头图 + 阅读/换源/目录/编辑信息/自定义封面上传/本地书在线元数据补全 `BookInfoMetaSearch`/变量管理/单本重跑替换净化 `reclean`/本地 TXT·EPUB 重新解析 `reparse-local`/离线缓存与清理缓存/移出书架操作区），彻底废除 `.shelf-page.detail-mode > *:not(...)` CSS 隐藏黑魔法；子弹窗（`BookInfoEditModal`、`BookIntroModal`、`BookTocModal`、`VariableEditorModal`、`ClearCacheScopeModal`、`RemoveBookConfirmModal`）通过单层互斥栈调度；完整保留本地书的清理缓存豁免。

### 5.3 书库搜索与发现（`LibraryPage` + `ExplorePage`）

- **书库搜索（`LibraryPage`）**：
  - 居中清爽搜索 Hero（未搜索时引导快捷搜索历史与已选范围；有结果时自动收敛为顶部吸顶搜索栏），完整保留 `<form role="search">`、Enter 提交、Esc 清空并重新聚焦、全按钮显式 `type="button"`。
  - 升级 `SearchScopeBar` 为紧凑双行自适应胶囊条（显示当前选中分组/书源数与快捷清除）+ 清晰分栏的 `SearchScopePickerModal`；流式搜索保留实时进度条、已命中源计数与显式停止按钮。
  - 搜索结果列表复用 `BookCard` 横向变体（聚合多源徽章、作者、简介、最新章节），点击打开重构后的 `BookDetailModal`（来源择优切换 + 加入书架 + 立即阅读）。
- **书源发现（`ExplorePage`）**：
  - 桌面端左侧书源树（可搜索过滤）+ 右侧分类胶囊与书籍网格；移动端顶部书源选择器 + 分类横滑胶囊 + 书籍网格，全面复用 `BookCard` 与分页加载态。

### 5.4 小说阅读器（`ReaderScreen` 重构）

- **统一极简阅读壳层（Minimalist Reader Chrome）**：
  - **顶栏**：左 `[返回书架, 目录(桌面/平板), 正文搜索]` · 中 `[书名 / 当前章名（单行省略）]` · 右 `[刷新正文(桌面，移动端收敛入更多), 书签, 换源, TTS 朗读, 设置(桌面), 更多]`。严禁将“替换规则”放回顶栏，保持收敛于设置抽屉内。
  - **底栏**：桌面端为精简浮层/停靠控制条（上一章 · 拖动提交型章节滑块 + `tabular-nums` 百分比 · 下一章）；移动端为 4 键手势安全底栏（`目录`、`排版 Aa`、`日/夜快捷切`、`更多`，含 `var(--safe-bottom)`）+ 上方独立章节滑块条。
  - **二级浮层完整保留**：`ReaderMoreDialog`（刷新正文、书架开关、书签、换源、全书搜索等次高频操作）、`BookmarkListModal`（本章/全书书签管理）、`GlobalSearchModal`（当前书正文搜索）、`SourceSwitchModal`、`OfflineCacheModal`、`OfflineTtsConfirmDialog`（断网自动降级浏览器 Web Speech 确认框）。
  - **沉浸模式选择**：支持点击屏幕中段呼出/隐藏工具栏（默认方案见 §8 决策 #2，隐藏态严格执行 `translate + opacity: 0 + pointer-events: none`）。
- **左侧目录抽屉（共享 `ReaderTocDrawer`）**：
  - 顶部章名搜索 + 正/倒序切换 + 桌面端「固定侧栏（`sidebarPinned`）」开关；中部 `VirtualChapterList`（当前章柔和底色高亮 + 已缓存绿点徽标 `●` + 书签小标识）；底部统一 `TocCacheFooter`（后 50 章 / 后 100 章 / 全本 / 自定义范围 + 本机 PWA 离线下载 + 离线管理器入口；点击缓存按钮不关闭抽屉；本地书完整隐藏缓存区；底部 `[换源, 移出/加入书架]`）。
- **右侧阅读设置抽屉（`ReaderSettingsDrawer`）**：
  - 结构分为 4 个高扫视效率分组：① **一键场景预设**（纸书 / 夜间 / 大字）；② **主题色卡**（可视化纸色圆形色块，明确使用 `repeat(N, 1fr)` 而非 `auto-fit`）；③ **字号与字体**（步进器 + 9 款字体卡片选择器 + IPA 许可链接 + 实时排版预览）；④ **版式与进阶**（`连续滚动 | 平移分页`、`自动 | 单栏 | 双栏`、`<details>` 折叠行距/字距/段距/边距/版心滑块、`替换净化规则`入口、恢复默认）。
- **TTS 朗读与插图**：
  - 重构 `TtsPlayerBar` 为精致悬浮迷你播放胶囊（桌面右下悬浮、移动端贴合安全区底部，不遮挡核心菜单），展示状态脉冲、当前朗读句摘要、定时标签、上/下句与章切换、播放/暂停、设置、关闭。
  - `TtsSettingsModal` 与 `HttpTtsManagerModal` 采用兄弟栈切换（消除嵌套 `.modal-backdrop` 与 `window.alert`，清除 46 处内联样式与 18 处硬编码色值）。
  - `InlineIllustration` 与 `IllustrationLightbox` 保持代理图片 URL、`loading="lazy" decoding="async" referrerPolicy="no-referrer"`、按钮事件冒泡拦截与 `onSettled` 高度同步。
- **绝对守恒的功能不变量与顺带 Bug 修复**：
  - 完整保留 `ADR-039` 连续滚动全部契约（`initAnchorStream`、`overflow-anchor: none`、`chapter-${index}` key、精确等高占位、流顶显式「加载上一章」、双轨 `chapterPos` + `scrollPosition`、`pagehide`/`visibilitychange` `keepalive` 同步、切回前台跨端接力条）。
  - 完整保留分页逆向翻页 `targetInitialPageRef = 'last'` 等待异步排版与 `document.fonts.loadingdone`、`chapterTurnClassName` 动画契约与 4s 兜底计时器。
  - 完整保留 TTS `if (!ttsActive) return` 段落点击守卫、`AbortError` 静默、MediaSession、Wake Lock、离线 Web Speech 确认弹窗。
  - 顺带修复：补齐 12 处缺失 `type="button"`、修复同 `bookUrl` 跨 `sourceId` 换源流重置、修复 `.reader-drawer-right` 隐藏态 `visibility: hidden`。

### 5.5 漫画阅读器（`MangaReaderScreen`）

- 迁移至统一 `ReaderHeader` + `ReaderTocDrawer` + `ReaderSettingsDrawer` + `TocCacheFooter` 壳层，补齐移动端底栏（目录、适应模式快捷切、设置）与统一 `Esc` / 焦点归还 / `document.title` 更新；目录底栏严格保留 `SourceSwitchModal` 入口与 `[换源, 书架]` 操作（符合 `source-switch-unified.test.ts`）。
- 章节进度滑块对齐小说阅读器的“拖动预览 + 松手提交”体验，避免滑动经过中间章节触发无意义连环网络请求。
- 保留自动隐藏浮层（隐藏态含 `.manga-progress-bar` 严格 `translate + opacity: 0 + pointer-events: none`）、清单比例占位帧（`mangaImageFrameClass` 消除加载前 60vh 空隙）、`mangaOffline` 4 并发 IDB 离线回退与横幅、以及按图无参数重试。
- **顺带修复**：全部切换读取 `activeBook` 修复换源后书架/取消缓存失效；修复失败重试按钮改为自增 `reloadNonce` 真实触发重载；将缓存区文案修正为明确的服务端预取提示（不再误用“下载到本设备”）。

### 5.6 有声书播放器（`AudiobookPlayerScreen`）

- 保留独立 `filter: blur()` 封面氛围背景层（禁用 `backdrop-filter`），升级沉浸式播放器居中排版：高质感封面卡片 + 动态 4 柱均衡器 + 书名/章节/音轨清晰层级 + `tabular-nums` 精确进度条 + 主控区（上一集 · 后退 15/30s · 64px 播放键 · 前进 15/30s · 下一集）。
- 底部 4 等宽控制栏 `.audiobook-bottom-controls` 严格保留 `flex: 1 1 0; min-width: 0`（倍速弹窗、定时关闭、目录、设置），通过 `Dialog` 重构倍速选择弹窗。
- 目录与设置抽屉迁入共享 `ReaderDrawer`，移除设置抽屉内重复冗余的缓存操作块（统一收敛至目录底栏 `TocCacheFooter`）。
- **顺带修复**：修复换源后 `openBook` 过期引用与失败重试无响应 Bug、修正服务端预取文案；完整保留 `playingIntentRef`、停滞自动唤醒、`position_ms` 持久化（保持 `scrollPosition = 0`）与章末连播。

### 5.7 书源管理（`SourcesPage` 及关联弹窗）

- 从 `main.tsx` 独立拆出至 `features/sources/`；重构顶部工具栏（搜索框 + 启用/禁用/有发现/需登录筛选胶囊 + 分组筛选 + 导入/在线导入/分组管理/健康检测/批量模式操作）。
- 书源条目卡片支持容器查询双态（桌面紧凑表格式单行 + 移动两行卡片），清晰展示源名、分组标签、状态点与一键调试/登录/编辑/开关。
- 整合 `SourceEditor`、`SourceDebugPanel`（样式并入 `styles/features/sources.css`）、`SourceHealthModal`、`SourceGroupManagerModal`、`SourceLoginModal`（拆解 3 层嵌套 backdrop 为互斥子视图，WebView 激活时保持 `.is-blurless`）、`SourceWebViewModal`（`.is-blurless` + 严禁 `allow-same-origin`）、`NetworkImportModal` 与 `yuedu://` 导入确认。
- **顺带修复**：`SourcesPage` 维护自身过滤列表状态，仅在真实增删改源时刷新全局书源摘要，彻底消除对 `App.sources` 的状态污染。

### 5.8 替换净化规则（统一 `ReplaceRulesWorkspace`）

- 废除 `ReplaceRulesPage.tsx`（1,072L）与 `ReplaceRulesModal.tsx`（683L）的双份重复实现，提炼共享组件 `features/rules/ReplaceRulesWorkspace.tsx`：
  - 页面态（`#rules`）：全宽布局，含分组侧栏/胶囊、搜索、批量启停/移组/删除、新建/编辑表单（单层弹窗）、导入导出与即时正则测试沙箱；
  - 阅读器态（从阅读设置进入）：复用同一 `ReplaceRulesWorkspace` 以 `mode="sheet"` 呈现（自动带入当前书名/源作用于测试与作用域推荐），关闭时实时触发当前章重新净化，彻底清除 41 处内联样式、Emoji 状态与嵌套 `.modal-backdrop`。

### 5.9 RSS / 规则订阅（`SubscriptionPage`）

- 接入新 `PageHeader` 与统一卡片/表单原语，优化订阅列表与在线导入预览卡片的移动端可读性，保留全部规则订阅抓取与 `onlineImport` 确认流程。

### 5.10 书签管理（`BookmarksPage`）

- 保留桌面双栏（左侧按书汇总列表 + 右侧该书书签时间线与原文摘录）与移动端右侧可见性约束；升级原文摘录为带左侧书签色条的印刷风引文卡片，点击直达对应章节与精确 `chapterPos`。
- 封面选择器接入统一 `Dialog`，确保样式文件零硬编码 hex/rgb（满足 `bookmark-page.test.ts` 约束）。

### 5.11 数据与系统设置中心（重构原 `WebDavSettingsPage.tsx` 1,201L）

- 路由保持 `#webdav` 100% 兼容（保留 `WebDavSettingsPage` 导出以无缝兼容既有单测），导航显示为「数据与设置」，移动端位于「更多」入口及桌面底栏。
- **顶部吸顶锚点导航 + 4 个常驻可见分节**（而非隐藏式条件渲染 Tab）：所有 4 个子面板同时挂载于清晰卡片分区内，顶部提供吸顶分段跳转栏（桌面端左侧/顶部锚点高亮，支持浏览器原生 `Ctrl+F` 全页搜索，并 100% 保持 `webdav-settings.test.ts`、`auto-cache-settings.test.ts`、`progress-sync-settings.test.ts` 的无头首屏静态渲染兼容）：
  1. **外观与通用（`#section-general`）**：5+1 主题色板选择、4 语言切换（`zh-CN`/`zh-TW`/`en-US`/`ja-JP`）、**移动端底部导航栏自定义（2–6 栏开关与顺序选择，默认 4 栏，支持一键重置默认，持久化至 `legado.mobileBottomNav.v1`）**、PWA 安装/手动检查更新/版本信息、`/simple/` 墨水屏入口、安全登出；
  2. **WebDAV 文件与进度同步（`#section-webdav`）**：服务地址与状态卡片（一键复制路径）、目录面包屑与文件列表（上传/新建目录/删除**严格复用 `PUT`/`MKCOL`/`DELETE` + `X-CSRF-Token`**，新建目录改用 `ConfirmDialog` Prompt 替换 `window.prompt`）、阅读进度双向同步面板（保留 `legado/bookProgress` 契约）；
  3. **数据备份与本地书（`#section-backup`）**：一键全量备份导出/导入、自动备份计划配置、本地 TXT/EPUB 上传导入；
  4. **离线缓存与高级调试（`#section-cache`）**：小说/漫画/听书服务端自动缓存开关与策略（保留 3 组 `.auto-cache-group` 与 2 项忽略配额选项）、浏览器本机离线缓存管理入口（整合 `OfflineCacheModal`）、高级调试与缓存诊断工具（默认折叠于 `<details>` 内）。
- 彻底修复 `--bg`/`--text`/`--text-muted` 未定义令牌问题。

---

## 6. 前端组件解耦与目录重构规划

目标是将 219KB 的 `main.tsx` 与 159KB 的 `ReaderScreen.tsx` 拆解为职责单一、可脱离浏览器 DOM 在 Node `tsx` 下直接单测的清晰分层结构：

```text
web/src/
├── main.tsx                        # (< 80L) 仅负责 escapeHijackedSimpleEntry、import './styles.css'、挂载 <App />
├── styles.css                      # 唯一 CSS 聚合入口：声明 @layer reset, legacy, base, theme, components, utilities; 并 @import ./styles/*.css 与 ./readerFonts.css（.tsx 零 CSS import）
├── readerFonts.css                 # 阅读器按需 @font-face（由 styles.css 以 layer(base) 引入，浏览器仅在字族命中时下载）
├── styles/
│   ├── reset.css                   # @layer reset（精准元素重置，禁止全局 * 覆盖）
│   ├── legacy.css                  # @layer legacy（过渡期旧样式容器，Phase 4 结束前逐步清空移除）
│   ├── tokens.css                  # @layer base（4 级 CSS Custom Properties、z-index、间距、圆角、排版）
│   ├── themes.css                  # @layer theme（light/sepia/paper/dark/ink + color-scheme + forced-colors）
│   ├── primitives.css              # @layer components（Button/Dialog/Drawer/BookCard/Form/Badge/Tabs/Toast）
│   ├── shell.css                   # @layer components（AppShell/Sidebar/BottomNav/PageHeader/Login/PWA）
│   ├── reader.css                  # @layer components（统一阅读器壳层 + 小说/漫画/听书画布 + TTS 栏）
│   ├── features/
│   │   ├── shelf.css               # 书架、网格/列表视图、书籍详情页
│   │   ├── library.css             # 书库搜索、发现页
│   │   ├── sources.css             # 书源列表、编辑器、调试面板（合并原 sourceDebugPanel.css 并移除 SourceDebugPanel.tsx 的 CSS import）
│   │   ├── rules.css               # 替换规则共享工作区
│   │   ├── bookmarks.css           # 书签双栏与引文卡片
│   │   └── settings.css            # 数据与设置中心、WebDAV 文件管理
│   └── utilities.css               # @layer utilities（.visually-hidden 等少量工具类）
├── ui/                             # 无业务依赖、SSR 安全（显式 import React，零浏览器全局变量读取）
│   ├── Button.tsx                  # 统一 4 变体按钮 + ButtonSpinner 集成
│   ├── Dialog.tsx                  # 原生 <dialog> / 渐进回退 + .is-blurless 选项
│   ├── Drawer.tsx                  # 左右抽屉 / 移动底部 Sheet（100svh + 焦点归还 + Esc）
│   ├── ConfirmDialog.tsx           # ConfirmProvider + useConfirm / usePrompt（替代原生弹窗）
│   ├── PopoverMenu.tsx             # 轻量弹出菜单（Top Layer / 边界感知）
│   ├── BookCard.tsx                # @container 自适应书籍卡片（网格/列表双态）
│   ├── PageHeader.tsx              # 统一页面头部与操作区
│   ├── EmptyState.tsx              # 统一空态 / 错误态 / 重试卡片
│   ├── SegmentedControl.tsx        # 主题/模式/筛选分段控件
│   ├── topLayer.ts                 # Top Layer Popover 特性检测与 Toast/PWA 置顶协同
│   └── (复用/迁入) BookCover.tsx, ShelfKindTag.tsx, icons.tsx, Logo.tsx, Toast.tsx, ButtonSpinner.tsx, ErrorBoundary.tsx
├── app/
│   ├── App.tsx                     # 应用根编排（认证、全局状态、路由分发、PWA & Toast）
│   ├── AppShell.tsx                # 响应式壳层（桌面侧边栏 + 移动可配置 2–6 栏底栏/更多抽屉）
│   ├── bottomNavConfig.ts          # 纯函数、SSR 安全的移动端底栏 2–6 栏配置与持久化（legado.mobileBottomNav.v1）
│   ├── router.ts                   # 纯函数 Hash 路由解析/序列化（含 #replace-rules 兼容别名）
│   └── LoginScreen.tsx             # 登录页
└── features/
    ├── shelf/                      # ShelfPage, BookDetailPage, BookInfoEditModal, GroupManageModal, ...
    ├── library/                    # LibraryPage, BookDetailModal, SearchBox, SearchScopeBar, ...
    ├── explore/                    # ExplorePage
    ├── bookmarks/                  # BookmarksPage
    ├── sources/                    # SourcesPage, SourceEditor, SourceDebugPanel, SourceLoginModal, ...
    ├── rules/                      # ReplaceRulesWorkspace, ReplaceRulesPage, ReplaceRulesSheet, ...
    ├── subscriptions/              # SubscriptionPage, onlineImport
    ├── settings/                   # DataSettingsPage（拆分为 General/WebDav/Backup/Cache 4 子面板）
    └── reader/
        ├── shared/                 # ReaderHeader, ReaderDrawer, TocCacheFooter, VirtualChapterList, useReaderChrome
        ├── novel/
        │   ├── ReaderScreen.tsx    # (< 450L) 组装 hooks + 展示组件
        │   ├── hooks/              # useChapterContent, useBookCacheSync, useScrollStream, usePagination, useReaderTts
        │   └── components/         # ScrollStreamCanvas, PaginatedCanvas, ReaderSettingsDrawer, ReaderFooterBar, TtsPlayerBar
        ├── manga/                  # MangaReaderScreen + 复用 shared/
        └── audiobook/              # AudiobookPlayerScreen + 复用 shared/
```

> **核心架构决策与详细权衡**见配套架构决策记录 [`ADR-040`](../decisions/ADR-040-frontend-design-system-and-ui-architecture.md)。

---

## 7. 分阶段实施路线图与验收门禁

为确保重构全程可控、随时可回滚且永不破坏主干稳定性，划分为 6 个渐进交付阶段。**每个阶段合并前必须全绿通过 `npm --prefix web run check && npx tsx web/test/run-all.ts`**：

| 阶段 | 核心交付范围 | 静态测试与迁移守卫 | 阶段验收标准 |
| :--- | :--- | :--- | :--- |
| **Phase 0：设计基座与测试适配** | 建立 `styles/*.css` + `@layer reset, legacy, base, theme, components, utilities;`（保持 `styles.css` 入口，将旧 `.theme-*` 迁入 `themes.css`、其余旧规则暂入 `legacy.css`，合并 `readerFonts.css`）；定义 4 级令牌与多主题；修复 `--text`/`--bg` 未定义变量、PWA shortcut `#replace-rules`、`index.html` 缩放限制、`Logo.tsx` 动态前缀 ID；新建 `ui/` 核心原语（含 Top Layer `ToastContainer`/`PwaManager`、`Dialog`/`Drawer`/`ConfirmDialog`/`Button`）与扩展 `icons.tsx`。 | 新增测试辅助 `readAllStyles()` 供静态 CSS 测试聚合读取；保留 11 个既有按钮类（`button-styles-audit.test.ts`）映射到新按钮令牌；若决策 #3 选 5 套主题，同步更新 `APP_THEMES` 断言与 4 语言主题词条。 | 视觉基础零回归；所有新原语具备 Node `renderToStaticMarkup` 单测；`check` + `run-all.ts` 全绿。 |
| **Phase 1：应用壳层与 `main.tsx` 拆解** | 抽离 `router.ts`、`App.tsx`、`AppShell.tsx`（桌面侧边栏 + 移动底栏 + 更多抽屉）、`LoginScreen.tsx`；拆出 `ShelfPage`/`LibraryPage`/`SourcesPage` 与 10 个内嵌弹窗；`#detail` 升级为独立路由视图；全站 18+ 处原生 `confirm/prompt/alert` 替换为 `ConfirmDialog`；消除 `App.sources` 污染与死代码；修复 `getCurrentLocale()`。 | `main.tsx` 瘦身至 `< 80` 行；保持 `AppHeader` / `APP_THEMES` 导出与 `shelf < bookmarks` 导航顺序契约（兼容 `HeaderMenu`/`i18n`/`explore`/`webdav-settings`/`bookmark-page` 5 个测试套件），同步更新依赖读取 `main.tsx` 源码的静态测试路径。 | 全站路由与壳层导航切换流畅；iOS/Android 安全区、Top Layer Toast 与 `PwaManager` 登录/主应用双挂载正常；`check` + `run-all.ts` 全绿。 |
| **Phase 2：阅读核心页焕新（书架 / 搜索 / 发现 / 书签）** | 上线容器查询版 `BookCard`、书架网格（单行书名）/列表双视图、修复 `.shelf-batch-bar` 安全区与悬浮翻页安全留白；重构 `LibraryPage`、`ExplorePage`、`BookmarksPage`（零硬编码色值）与 `BookDetailPage`（含 `reclean`/`reparse-local`/封面上传/本地元数据搜索）。 | 将 `bookmark-page.test.ts:160` 注释切片改为直接校验 `styles/features/bookmarks.css`（保留零 hex/rgb 红线）；全绿核验 `shelf-card-display.test.ts`、`global-search.test.ts`、`cover-upload.test.ts`、隐藏分组单测与 48/页分页测试。 | 4 屏在 320px–1920px 下无横向溢出；4 语言长文案不裁切；书架 500+ 书籍滚动流畅无 `content-visibility: auto` 漂移。 |
| **Phase 3：三大阅读器统一壳层与 `ReaderScreen` 解耦** | 抽离 `features/reader/shared/` 与 4 个无头 hooks；重构小说、漫画、听书 UI 壳层与 `TtsPlayerBar`；顺带修复审计 Bug（`openBook` 过期引用、重试无响应、同 URL 跨源重置、预取文案误用、12 个缺 `type="button"`、右抽屉 `visibility`）。 | 核验 `audiobook-bottom-equal-width.test.ts`、`source-switch-unified.test.ts`、全部 `readerScrollStream`/`readerProgressAnchor`/`ttsEngine` 单测，并运行 `npm --prefix web run test:e2e` 回归连续滚读与翻页。 | 三大阅读器顶底栏、目录、缓存与键盘焦点统一；`ADR-039` 零 `scrollTo`、分页逆向定位、TTS 守卫 100% 通过。 |
| **Phase 4：管理与设置域重构（书源 / 替换规则 / 订阅 / 数据设置）** | 合并 `ReplaceRulesPage` & `ReplaceRulesModal` 为 `ReplaceRulesWorkspace`；将 `WebDavSettingsPage` 拆分为吸顶锚点 + 4 常驻分节「数据与设置中心」；重构 `SourcesPage` / `SubscriptionPage` / `HttpTtsManagerModal` / `SourceLoginModal`；移除 `SourceDebugPanel.tsx:4` 的 CSS import 并归入 `styles/features/sources.css`；清空 `legacy.css`。 | 核验 `webdav-settings.test.ts`、`auto-cache-settings.test.ts`、`progress-sync-settings.test.ts`（4 分节常驻确保首屏 SSR 全量命中）、`i18n-parity.test.ts` 与 WebDAV CSRF 协议复用测试。 | 零嵌套弹窗、零未定义 Token、WebDAV 写操作严格复用 `PUT`/`MKCOL`/`DELETE` + CSRF、iframe 弹窗保持 `.is-blurless`。 |
| **Phase 5：无障碍、多语言、PWA 与容器联调抛光** | WCAG AA 对比度/键盘 Tab 顺序/`forced-colors`/`prefers-reduced-motion` 全面审计；`en-US`/`ja-JP` 窄屏压测；补齐新导航/弹层/阅读器 Puppeteer E2E；本地 Docker 容器构建与真实移动端/桌面端验收手册生成。 | 全套 `npm --prefix web run check && npx tsx web/test/run-all.ts && ./gradlew :server:test` + `test:e2e` + Docker 冒烟验证。 | 产出验收手册 `docs/acceptance/ACCEPT-*.md`，进入用户验收门禁。 |

---

## 8. 已确认的核心设计决策（用户已拍板）

以下 **5 项核心产品与交互取向**已获用户全部确认批准，正式作为 Phase 0–5 实施基准：

1. **全局导航架构 — 已确认选项 A（含用户定制增强）**
   - 桌面端（`>= 960px`）采用**左侧可折叠精简边栏**（按「阅读」「管理」两区清晰分组）。
   - 移动端（`< 720px`）采用**用户可配置底部 Tab 栏（2–6 栏，默认 4 栏）**：默认展示 **书架 / 书库 / 发现 / 更多**；在「数据与设置 → 外观与通用」中可自由从 8 个一级页面选取 **1–5 个固定页** + 恒定保留 **「更多」** 槽位（保证任意页面永不可达性风险为零），持久化于 `localStorage`（`legado.mobileBottomNav.v1`）并提供一键恢复默认；样式采用 `flex: 1 1 0; min-width: 0` 紧凑布局，确保 6 栏在 320px–375px 及全部 4 语言下均不溢出。

2. **小说阅读器沉浸交互模式 — 已确认选项 A**
   - 移动端默认**全屏沉浸模式**（正文占满屏幕，轻触屏幕中段呼出半透明顶底浮层工具栏）；桌面端默认简洁顶底浮层并支持“常驻显示”与“固定左侧目录（`sidebarPinned`）”开关。

3. **主题色板规模 — 已确认选项 A**
   - 在现有 3 套（清晨素纸 `light` / 护眼豆绿 `paper` / 深夜墨青 `dark`）基础上，扩展**暖杏羊皮 `sepia`**、**极简墨黑 `ink`**（OLED 友好高对比）与**跟随系统 `auto`**（`prefers-color-scheme`），共 5 套主题 + 自动切换，同步覆盖 `APP_THEMES` 与 4 个语言包。

4. **书架默认视图形态 — 已确认选项 A**
   - 默认**精简封面网格视图**（锁定单行书名省略、封面比例、底部细进度条与类型角标），右上角提供一键切换**详细信息列表视图**（展示作者、来源、更新时间、精准进度）。

5. **原「WebDAV」标签重构策略 — 已确认选项 A**
   - 将 `#webdav` 页面重构并更名为**「数据与设置」**，内部以顶部吸顶锚点导航 + 4 个常驻可见分节承载「外观与通用（含移动端底栏 2–6 栏配置器） / WebDAV 文件与同步 / 备份与本地书 / 离线缓存与调试」，保持 `#webdav` 路由、`WebDavSettingsPage` 导出与全页搜索/SSR 单测 100% 兼容。
