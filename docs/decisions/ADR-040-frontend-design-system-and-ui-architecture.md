---
id: ADR-040
title: 前端设计系统、无依赖 CSS 架构、弹层模型与阅读器 UI/引擎解耦规范
status: accepted # proposed | accepted | superseded | deprecated
date: 2026-12-27
---

# ADR-040: 前端设计系统、无依赖 CSS 架构、弹层模型与阅读器 UI/引擎解耦规范

## 1. 决策背景 (Context)

为安全、渐进地落地 [`PROPOSAL-041`](../proposals/PROPOSAL-041-frontend-ui-redesign.md) 中的前端 UI 全面重构与巨石组件拆解（`web/src/main.tsx` 4,892 行、`web/src/ReaderScreen.tsx` 3,456 行、`web/src/styles.css` 8,102 行），必须在样式工程、组件原语、弹层模型、应用状态边界、阅读器解耦与测试兼容性六个维度确立清晰且不可妥协的架构裁定。

本仓库存在五项经实测验证的硬约束，任何架构方案都必须正面满足而非绕开：
1. **Node `tsx` 测试运行时不支持 `.css` 模块导入**：`npx tsx web/test/run-all.ts` 包含约 70 个测试套件（其中约 18 个使用 `react-dom/server` 的 `renderToStaticMarkup`），直接运行在 Node 环境而非 Vite 下。任意被测试导入的 `.tsx` 文件若包含 `import './foo.css'`，Node 会立即抛出 `Unknown file extension ".css"`。
2. **经典 JSX 与无头 SSR 渲染安全**：被静态渲染测试导入的组件必须显式 `import React from 'react'`，且在组件渲染期间严禁无守卫访问 `window`/`document`/`location`/`localStorage`/`matchMedia`（如 `currentOrigin()` 约束）。
3. **20+ 静态源码校验测试与 `styles.css` 强耦合**：现有测试通过 `fs.readFileSync` 直接断言 `styles.css`、`main.tsx`、`ReaderScreen.tsx`、`AppHeader.tsx`、`AudiobookPlayerScreen.tsx` 等源码片段（如按钮类名覆盖审计、零硬编码 hex 审计、等宽底栏规则检查）。
4. **严格复杂度惩罚（`AGENTS.md §2`）**：禁止引入重型 UI 框架、CSS-in-JS 运行时或接管原生文档滚动的虚拟滚动库；后端 Ktor 通过 `StaticWeb.kt` 直接打包 `web/dist` 静态产物，需保持构建轻快与产物体积克制。
5. **跨平台阅读器与安全性能红线**：包括 `ADR-039` 连续滚动零 `scrollTo` 与双轨锚点、`ADR-037 §6` 实测禁用 `content-visibility: auto`、WebKit CJK 禁用 `text-wrap: pretty`、iframe 弹窗禁用 `backdrop-filter`（`.is-blurless`）、三层主题防御、以及 4 语言 i18n 100% 键对等（`ADR-032`）。

---

## 2. 架构裁定 (Decisions)

### 2.1 D1：样式架构 — 原生现代 CSS（`@layer` + 4 级 Tokens + `@container` + 单入口聚合）

**裁定**：
1. **采用零运行时依赖的原生现代 CSS 模块化方案**：将 `web/src/styles.css` 重构为**唯一 CSS 聚合入口**（由 `web/src/main.tsx` 唯一导入），在顶层显式声明 6 个级联层（含过渡期低优先级 `legacy` 层，严禁遗漏声明以免未声明层被 CSS 规范追加至最高优先级）并用标准 `@import` 引入分域样式文件：
   ```css
   @layer reset, legacy, base, theme, components, utilities;

   @import "./styles/reset.css" layer(reset);
   @import "./styles/legacy.css" layer(legacy);
   @import "./styles/tokens.css" layer(base);
   @import "./readerFonts.css" layer(base);
   @import "./styles/themes.css" layer(theme);
   @import "./styles/primitives.css" layer(components);
   @import "./styles/shell.css" layer(components);
   @import "./styles/reader.css" layer(components);
   @import "./styles/features/shelf.css" layer(components);
   /* ...其余功能域样式 */
   @import "./styles/utilities.css" layer(utilities);
   ```
   - **过渡期分层要点**：Phase 0 立即将原有 `.theme-*` 规则从旧样式抽入 `themes.css`（`layer(theme)`），其余尚未重构的旧样式暂入 `legacy.css`（`layer(legacy)`），确保新 `base`/`theme`/`components` 天然高于旧样式；随 Phase 1–4 推进逐域清空并在 Phase 4 彻底删除 `legacy.css`。
   - **硬规则**：除入口 `web/src/main.tsx` 外，**任何 `.tsx` 文件严禁出现 `import '*.css'`**（同步在 Phase 4 移除现有 `web/src/SourceDebugPanel.tsx:4` 的 `import './sourceDebugPanel.css'` 并归入 `styles/features/sources.css`，使 `SourceDebugPanel` 同样可被 Node 导入测试）；Vite 构建会自动将 `@import` 内联并压缩为单一生产 CSS 文件，零额外 HTTP 请求，`readerFonts.css` 的 `@font-face` 仍保持浏览器按需下载。
   - **低权重与去 BEM 化**：借助 `@layer` 与 `:where()` 管理优先级，避免 `!important` 竞赛（目标将现有 23 处 `!important` 清零或仅保留无障碍 `.visually-hidden` 工具类）与冗长 BEM 命名；禁止使用全局 `*` 重置非 `box-sizing` 属性。
2. **4 级 Design Tokens 与三层多主题防御**：
   - 分层定义：基础色阶（Palette）→ 语义令牌（`--canvas`/`--surface`/`--ink`/`--muted`/`--accent`/`--danger` 等）→ 容器/边界令牌（`--border-subtle`/`--border-strong`/`--shadow-md`）→ 少量高频组件令牌（`--btn-min-height`/`--target-size`）。
   - `web/index.html` 声明 `<meta name="color-scheme" content="light dark">`，完整支持已批准的 5 套主题（`light`、`sepia`、`paper`、`dark`、`ink`）及 `auto`（经 SSR 安全守卫的 `matchMedia('(prefers-color-scheme: dark)')` 动态解析），各主题在 `.theme-*` 上显式声明 `color-scheme: light` 或 `color-scheme: dark`，同步美化原生滚动条与控件。
   - 保留三层主题防御（`:root` 兜底 + 同步 `document.documentElement`/`document.body` 类名 + Portal 根节点显式挂载 `.theme-${theme}`），消灭未定义变量（`--text`/`--text-muted`/`--bg`）与业务样式中的硬编码 hex/rgb。
   - 颜色派生使用 `color-mix(in oklab, ...)`（**明确禁用 `in oklch` 混合中性色**，规避 Chromium 低彩度偏红 Bug），并补齐 `@media (forced-colors: active)` 高对比回退。
3. **布局现代原语与三条实测禁令**：
   - 组件级响应（`BookCard`、书源条目、设置网格、搜索栏）优先采用 `@container`（`container-type: inline-size`）；媒体查询专责全局壳层断点、输入方式（`@media (pointer: coarse)` 强制 44×44px 热区）与用户偏好（`prefers-color-scheme`、`prefers-reduced-motion`）。
   - 固定数量选项网格（主题色块、排版模式）使用显式 `repeat(N, 1fr)` + 移动断点，禁用 `repeat(auto-fit, ...)`；动态等宽底栏（`.audiobook-bottom-controls`）固定使用 `flex: 1 1 0; min-width: 0`。
   - 视口尺寸统一升级为 `dvh`（主壳层/弹窗限高）与 `svh`（侧边抽屉，防止 iOS 地址栏动态伸缩跳动），禁用 `100vw` 引发水平溢出；结合 `scroll-padding-top`/`scroll-padding-bottom` 保护键盘焦点不被固定导航遮挡。
   - **三条实测 CSS 禁令**：
     1. 禁止对书架卡片或阅读器连续流使用 `content-visibility: auto`（`ADR-037 §6` 证实百像素级滚动漂移与无障碍树截断）；
     2. 禁止对 WebKit CJK 阅读正文使用 `text-wrap: pretty`（已知 40px 右边距渲染 Bug；仅短标题渐进使用 `text-wrap: balance`）；
     3. 禁止对 `scrollbar-color` 添加 CSS `transition`（已知 WebKit 闪烁 Bug）。

### 2.2 D2：组件原语与统一弹层模型（Dialog / Drawer / Confirm / Overlay Stack）

**裁定**：
1. **建立轻量无依赖的 `web/src/ui/` 基础原语层**：提供 `Button`、`Dialog`、`Drawer`、`ConfirmDialog`、`PopoverMenu`、`BookCard`、`PageHeader`、`EmptyState`、`SegmentedControl` 及重构后的 `icons.tsx` / `Logo.tsx`（使用 `React.useId()` 生成 `` `${uid}-logoTealGrad` `` / `` `${uid}-logoGoldGrad` `` / `` `${uid}-logoGoldDark` ``，既隔离多实例 SVG 渐变 ID 又保留既有单测子串契约）。原语只处理外观、无障碍语义与键盘交互，不持有业务 API 调用。
2. **原生 `<dialog>` 优先的阻塞弹层（`ui/Dialog.tsx`）与 Top Layer 协同**：
   - 客户端打开时在 `useEffect` 内守卫执行 `dialogRef.current.showModal()`（SSR / `renderToStaticMarkup` 期间仅渲染语义 `<dialog open={...}>` 结构，零 DOM API 报错），免费获得浏览器原生 Top Layer（不受父级 `backdrop-filter`/`transform` 影响）、背景 `inert`、焦点锁定、关闭后自动归还焦点与 `Esc`/移动端返回关闭。
   - **Top Layer 与 Toast / PWA 更新横幅防遮挡协同（CRITICAL）**：因为 `<dialog>.showModal()` 处于 HTML Top Layer，会压过所有常规 `z-index` 并将非 Top Layer 节点标记为 `inert`（导致弹窗内触发的 `toast.*` 被遮罩模糊且无法点击），本架构裁定引入轻量协调器 `web/src/ui/topLayer.ts`，将 `ToastContainer` 与 `PwaManager` 更新横幅统一升级为 `popover="manual"` Top Layer 元素：每当新 Toast 出现或模态 `<dialog>` 打开后，调用一次重排（`hidePopover(); showPopover()` 或直接 `showPopover()`）将其置顶于当前 Top Layer 栈顶；在不支持 Popover API 的旧浏览器中，通过特性检测（`Object.hasOwn(HTMLElement.prototype, 'popover')`）平滑回退至 `--z-toast: 500` 固定定位。
   - **`dialog::backdrop` 旧版 Safari 兼容**：Safari `< 17.4` 与 Chromium `< 122` 不会向 `::backdrop` 继承自定义属性（`var(--*)`），因此 `dialog::backdrop` 必须声明具体回退色值（如 `background: rgba(15, 20, 17, 0.45);`）并按 `.theme-dark` / `.theme-ink` 显式覆盖，禁止仅依赖 `var(--backdrop)`。
   - **背景滚锁**：严格采用纯 CSS `dialog:modal { overscroll-behavior: contain; }` + `dialog::backdrop { overflow: hidden; overscroll-behavior: contain; }` 渐进增强，**废弃 `GlobalSearchModal` 等处直接篡改 `document.body.style.overflow` / `paddingRight` 的旧做法**（避免页面抖动及破坏 `position: sticky`）。
   - **轻触外部关闭回退**：对 `closedby="any"` 在 Safari 尚未支持的情况，使用不足 15 行的按压/抬起双坐标边界判定作为轻量回退（保证文本划选拖出弹窗时不会误关）。
   - **性能隔离**：`Dialog` 暴露 `blurless?: boolean` 属性，在 `SourceWebViewModal` 与启用 WebView 的 `SourceLoginModal` 上强制输出 `.is-blurless`（关闭 `::backdrop` 的 `backdrop-filter`），保障 `<iframe>` 60 FPS。
   - **尺寸分级**：取消旧版统一的 `min-height: 88vh / 92vh`，按 `size="sm" | "md" | "lg" | "xl"` 自适应内容高度；移动端宽弹窗自动贴底圆角化并叠加 `var(--safe-bottom)`。
3. **全局统一确认/输入机制（`ui/ConfirmDialog.tsx`）**：
   - 在应用根挂载 `<ConfirmProvider>`，提供 `useConfirm()` / `usePrompt()` Hook，**彻底替代全站 18+ 处原生 `window.confirm` / `window.prompt` / `alert`**。危险操作默认 `autofocus` 指向取消按钮，防止误按回车触发删除。
4. **单层互斥弹层栈（禁止嵌套 `.modal-backdrop`）**：
   - 将 `shelfModalStack.ts` 验证成功的互斥状态机模式推广为通用 `useModalStack<T>()`，要求 `SourceLoginModal`、`ReplaceRulesWorkspace`、`HttpTtsManagerModal`、`NetworkImportModal` 等全部以兄弟节点按栈顶渲染，子级关闭自动回退父级，根除双层遮罩叠加。
5. **语义 `z-index` 阶梯**：非 Top-Layer 固定元素严格限定在 5 个语义令牌内：`--z-sticky: 100`、`--z-floating: 200`、`--z-drawer: 300`、`--z-modal: 400`、`--z-toast: 500`。

### 2.3 D3：应用壳层、路由与状态边界（拆解 `main.tsx`）

**裁定**：
1. **入口与壳层彻底分离**：
   - `web/src/main.tsx` 收缩至 `< 80` 行，仅执行 `escapeHijackedSimpleEntry()`、`import './styles.css'` 与 `createRoot(...).render(<App />)`；应用主体迁入 `web/src/app/App.tsx`（无 CSS 导入，可被 Node 直接测试）。
   - 路由逻辑抽离至纯函数模块 `web/src/app/router.ts`（管理全部 10 个既有 Hash 路由，并内置 `#replace-rules -> rules` 兼容别名），同步修正 `vite.config.ts` PWA manifest shortcut。
   - **移动端可配置底部导航模型（`web/src/app/bottomNavConfig.ts`）**：纯函数、SSR 安全，管理移动端（`< 720px`）底部 Tab 栏配置——允许用户在「数据与设置 → 外观与通用」中配置总计 **2–6 栏**（**默认 4 栏**：`['shelf', 'library', 'explore']` + 恒定 `'more'` 槽位；合法范围为从 8 个一级页面中任选 `1..5` 个固定页 + 必选 `'more'`，确保任何页面永不失联），持久化于 `localStorage` 键 `legado.mobileBottomNav.v1` 并支持一键重置；布局强制采用 `flex: 1 1 0; min-width: 0` 紧凑等分，确保 6 栏在 320px–375px 窄屏与 4 语言下均不溢出。
2. **一等 `#detail` 视图与清晰状态归属**：
   - `#detail` 由路由器直接渲染独立的 `features/shelf/BookDetailPage.tsx`，彻底移除 `.shelf-page.detail-mode > *:not(...)` 隐藏规则与 `sessionStorage` 隐式传参耦合（保留刷新恢复兜底）。
   - 严格区分**全局壳层状态**（认证态、主题、语言、活跃打开书籍、全量书源缓存摘要、全局确认/Toast）与**页面局部状态**（`SourcesPage` 的搜索/过滤结果保留在页面内部，禁止调用 `onSourcesChange` 污染全局 `App.sources`）。
   - 保留 `PwaManager` 在 `LoginScreen` 与 `AppShell` 的双挂载，修复语言高亮统一读取 `getCurrentLocale()`。

### 2.4 D4：阅读器 UI 与引擎解耦边界

**裁定**：
```mermaid
flowchart LR
    subgraph Pure["既有纯逻辑模块 (零破坏复用)"]
        P1["readerScrollStream.ts"]
        P2["readerProgressAnchor.ts"]
        P3["readerInteractions.ts"]
        P4["readerSnapshot.ts"]
        P5["ttsEngine.ts / ttsTextProcessor.ts"]
        P6["mangaOffline.ts / audioOffline.ts"]
    end

    subgraph Hooks["Headless Controller Hooks"]
        H1["useChapterContent & useBookCacheSync"]
        H2["useScrollStream"]
        H3["usePagination & useReaderGestures"]
        H4["useReaderTts"]
        H5["useReaderChrome (Esc/焦点/标题/工具栏)"]
    end

    subgraph UI["共享阅读器壳层 & 纯展示画布"]
        U1["shared/ReaderHeader & ReaderDrawer"]
        U2["shared/TocCacheFooter & VirtualChapterList"]
        U3["Novel Canvas (Scroll / Paginated)"]
        U4["Manga Canvas & Audiobook Stage"]
    end

    Pure --> Hooks
    Hooks --> UI
```
1. **无头逻辑与展示层严格分离**：`ReaderScreen.tsx` 从 3,456 行拆分为 4 个领域 Controller Hooks + 纯 Props 驱动的展示子组件（零业务逻辑内联、可单独 `renderToStaticMarkup` 测试）。
2. **三端阅读器共享壳层**：小说、漫画、听书共同复用 `ReaderHeader`、`ReaderDrawer`（内置右抽屉 `visibility: hidden` + `inert` + 关闭焦点归还）、`TocCacheFooter`（消除 3 份复制代码，通过 `cacheTarget: 'device' | 'server'` 明确区分本地离线下载与服务端预取文案，本地书统一隐藏缓存区）以及 `useReaderChrome`（统一 `Esc` 关闭、`document.title` 更新与工具栏显隐）。
3. **只封装、不重写核心不变量**：`ADR-039` 连续滚动状态机、双轨字符锚点与 `keepalive` 同步、分页逆向定位与字体加载重测、TTS 段落点击 `if (!ttsActive) return` 守卫与 `AbortError` 静默、有声书 `playingIntentRef` 与 `position_ms` 持久化均以原样逻辑迁入对应 Hook，并通过既有单测与 E2E 零差错锁死。
4. **共享替换规则工作区**：合并 `ReplaceRulesPage.tsx` 与 `ReplaceRulesModal.tsx` 为单一 `features/rules/ReplaceRulesWorkspace.tsx`，通过 `variant="page" | "sheet"` 适配独立页面与阅读器设置入口。

### 2.5 D5：测试兼容性与渐进迁移策略

**裁定**：确保 Phase 0–5 每一阶段均满足 `npm --prefix web run check && npx tsx web/test/run-all.ts` 全绿，针对现有 ~70 个套件中的具体耦合点制定 6 条可执行迁移契约：
1. **Node `tsx` 测试兼容铁律**：全部组件文件显式 `import React from 'react'`、零顶层浏览器对象读取（沿用 `currentOrigin()` 守卫模式）、零 `.css` 导入（含 Phase 4 移除 `SourceDebugPanel.tsx:4` 的 CSS import）。
2. **样式静态审计测试聚合过渡 + 分文件定向校验**：
   - 在 `web/test/` 中提供轻量的 `readAllStyles()` 辅助函数（递归解析 `web/src/styles.css` 及其 `@import` 的 `web/src/styles/**/*.css`），在 Phase 0 将全量 CSS 审计测试平滑升级为读取完整样式树；
   - **注释切片测试专项迁移**：`bookmark-page.test.ts:160` 原先通过中文注释区间截取 `styles.css` 校验零硬编码色值，在 Phase 2 书签样式拆入 `styles/features/bookmarks.css` 时，同步将该测试定向指向 `styles/features/bookmarks.css`（保持零 hex/rgb 严苛红线不降级）。
3. **按钮类名、`AppHeader`/`APP_THEMES` 与 `Logo` 过渡兼容**：
   - Phase 0–3 期间在 `styles/primitives.css` 中将 `button-styles-audit.test.ts` 断言的 11 个既有按钮类（`.primary-button`、`.secondary-button`、`.subtle-button`、`.danger-button`、`.ghost-button`、`.icon-btn`、`.close-btn`、`.close-button`、`.icon-only`、`.rules-setting-btn`、`.tts-link-btn`）统一映射为新 `Button` 令牌样式的合法别名，直至所有调用方迁完后再同步收敛测试；
   - 保持 `AppHeader`（或重导出兼容层）与 `APP_THEMES`、`.header-menu-btn` 及 `shelf < bookmarks` 导航序契约（兼容 `HeaderMenu.test.ts`、`i18n.test.ts`、`explore.test.ts`、`webdav-settings.test.ts`、`bookmark-page.test.ts` 5 个套件）；按已批准的决策 #3（5 套主题 + `auto`），在 Phase 0 同步更新 `APP_THEMES`（6 项）断言与 4 语言词条，并新增 `bottom-nav-config.test.ts` 校验 2–6 栏裁剪、去重、默认 4 栏与持久化逻辑；
   - `Logo.tsx` 渐变 ID 采用 `` `${uid}-logoTealGrad` `` / `` `${uid}-logoGoldGrad` `` 格式，无缝满足 `HeaderMenu.test.ts:91-92`。
4. **设置中心常驻分节保障 SSR 单测零破坏**：`WebDavSettingsPage`（数据与设置中心）采用**吸顶锚点 + 4 个常驻可见分节**而非条件隐藏 Tab，同时保留 `WebDavSettingsPage` 导出名称，确保 `webdav-settings.test.ts`、`auto-cache-settings.test.ts`（断言 3 组 `.auto-cache-group` + 2 个忽略配额勾选框）与 `progress-sync-settings.test.ts`（断言 `legado/bookProgress`）在首屏 `renderToStaticMarkup` 下持续全绿。
5. **源码 grep 测试随拆解同步迁移**：每当某组件从 `main.tsx` 或 `ReaderScreen.tsx` 迁出至 `features/*`（Phase 1 / 3 / 4），在同一提交内同步更新对应静态测试的文件路径或升级为 `renderToStaticMarkup` 行为测试，严禁留置失效测试或用 `skip` 绕过。
6. **Puppeteer E2E 守卫与 4 语言门禁**：所有新增 E2E 脚本严格使用语义角色/属性选择器，严禁在 `page.evaluate` 内声明局部函数（规避 `tsx` `__name` 注入崩溃）；每次新增或调整 UI 文案必须同步更新 `zh-CN`、`zh-TW`、`en-US`、`ja-JP` 四个语言包并通过 `i18n-parity.test.ts`（默认回退恒为 `zh-CN`）。

---

## 3. 备选方案与否决理由 (Alternatives Considered & Why Rejected)

| 备选方案 | 核心思路 | 否决理由 |
| :--- | :--- | :--- |
| **A. 引入 Tailwind CSS v4** | 用原子化类名全面重写 8,102 行样式 | 违背复杂度惩罚与渐进迁移目标：需重构全部 ~70 个测试中的类名语义与构建链，对复杂多主题纸感阅读排版（动态行距/字体/双栏分栏动画）反而增加配置与心智负担；原生 `@layer` + Custom Properties + `@container` 已能零依赖解决所有痛点。 |
| **B. 引入第三方 UI 组件库（AntD / MUI / Radix）** | 直接采购现成弹窗、抽屉、表格与表单组件 | 引入数百 KB 依赖与强侵入视觉风格，与“静雅书房”编辑出版美学冲突；且重型组件库的 CSS 导入、Portal 主题上下文与 `tsx` 无头静态渲染高度不兼容，还会增加 Docker/JAR 打包体积。 |
| **C. 在 `.tsx` 中使用 CSS Modules 或 CSS-in-JS** | 组件内 `import styles from './X.module.css'` 或 Emotion | CSS Modules-in-TSX 直接破坏 `npx tsx web/test/run-all.ts`（Node 抛出 `.css` 扩展名错误），若为之引入自定义 Node loader 则徒增工程脆弱性；CSS-in-JS 带来不必要的运行时开销与样式注水复杂度。 |
| **D. 引入 React Router / Zustand / Redux** | 用第三方路由与全局状态库管理页面与壳层 | 本项目仅 10 个 Hash 视图与清晰的本地/接口状态，轻量纯函数 `router.ts` + React 19 原生 Context/Reducer（如 `shelfModalStack.ts`）已完全够用，避免过度抽象与额外依赖。 |
| **E. 引入虚拟滚动库（`react-window`/`virtua`）或 `content-visibility: auto`** | 试图一刀切优化书架与长流性能 | 已在 `ADR-037 §6` 与 `ADR-039` 中实测证伪：内部滚动容器会破坏移动端地址栏自动收起与划词选择，`content-visibility: auto` 会造成百像素级滚动漂移与无障碍树截断。现有 `shelfPaging.ts`（48/页）与等高占位机制已被实测证明更稳健。 |
| **F. 一次性大爆炸重写（Big-Bang Rewrite）** | 另起分支重写整个 `web/src/` 后一次性替换 | 风险极高：本项目耦合了连续滚动、分页、TTS、WebDAV、隐藏分组、i18n 等 40 轮细节沉淀，大爆炸重写极易造成隐性回归；分 6 阶段渐进重构可保证每阶段独立验证与随时回滚。 |

---

## 4. 后果、风险与缓解措施 (Consequences & Risks)

### 4.1 正面收益
- **零新增重型运行依赖**：`web/package.json` 生产依赖维持精简，构建产物轻量，完全依托现代浏览器原生标准（`@layer`、`@container`、`<dialog>`、`color-scheme`、`dvh/svh`、`overscroll-behavior`）。
- **工程可测试性跃升**：拆解 `main.tsx` 与 `ReaderScreen.tsx` 且禁止 `.tsx` 导入 `.css` 后，应用壳层、路由、所有页面与阅读器子组件均可在 Node 侧毫秒级完成静态渲染与状态机单测。
- **体验与一致性全面闭环**：统一设计语言、消除 18+ 原生浏览器弹窗、消灭嵌套遮罩与未定义 Token、统一三大阅读器壳层并顺带根除 5 个审计确认的实存 Bug。

### 4.2 已知风险与缓解措施
- **风险 1：分阶段过渡期新旧样式共存引发局部优先级冲突**
  - *缓解*：旧样式在过渡期统一置入最低优先级的 `@layer legacy`（位于 `reset` 之后、`components` 之前），每完成一个页面重构即删除对应旧规则，避免补丁叠加与 `!important` 返潮。
- **风险 2：原生 `<dialog>` 在老版本 Safari 上不支持 `closedby="any"` 与非滚动容器 `overscroll-behavior`**
  - *缓解*：`ui/Dialog.tsx` 内置 `< 15` 行的按压+抬起双边界轻触关闭回退；非滚动容器滚锁作为渐进增强处理（内容溢出时 `dialog` 本身仍阻断滚链，且 `showModal()` 保持背景 `inert`），绝不退回破坏 `position: sticky` 的 `body` 锁滚。
- **风险 3：拆解 `ReaderScreen.tsx` 期间因闭包或 Ref 时序变化引发滚动/TTS 隐性回归**
  - *缓解*：Phase 3 严格遵循“先无损抽离 Hooks 并跑通全量单测与 Puppeteer E2E，再微调壳层 UI”的两步走纪律，禁止在同一提交内既重写状态机又大改 DOM 结构。
