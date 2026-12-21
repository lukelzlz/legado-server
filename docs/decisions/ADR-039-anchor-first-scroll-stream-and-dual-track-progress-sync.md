---
id: ADR-039
title: 采用流起点锚定、显式前插与双轨字符锚点构建跨平台连续滚动与进度同步引擎
status: accepted # proposed | accepted | superseded | deprecated
date: 2026-12-21
---

# ADR-039: 采用流起点锚定、显式前插与双轨字符锚点构建跨平台连续滚动与进度同步引擎

## 1. 决策背景 (Context)

为彻底解决小说阅读器在 iOS Safari、Android Chrome 及 macOS / Windows / Linux 桌面浏览器（Safari / Chrome / Edge / Firefox）上连续滚动的跳位、惯性打断、重排漂移以及刷新/关页/跨端阅读进度不同步问题（详见 [`PROPOSAL-040`](../proposals/PROPOSAL-040-reader-continuous-scroll-and-state-sync.md)），需要在底层滚动几何模型、阅读位置锚点协议与生命周期同步链路上做出统一且自洽的架构裁定。

核心物理与跨内核约束如下：
1. **合成器惯性不可侵犯**：在 WebKit（iOS / macOS Safari）及 Blink / Gecko 的触屏与触控板惯性滚动期间，主线程任何 `window.scrollTo` 补偿都会打断物理减速曲线；同时 WebKit 至今不支持 CSS `overflow-anchor`，不能依赖浏览器自动滚动锚定。
2. **`content-visibility: auto` 已实测否决**：`ADR-037 §6` 与 `SESSION-061` 已在真实浏览器实测证实，`content-visibility: auto` + `contain-intrinsic-size` 会产生百像素级累计滚动漂移并静默截断无障碍树。
3. **单一像素比例无法跨视口/跨端保真**：纯 `scrollPosition (0..1)` 受视口宽高、字号行距与模式（滚动 vs 分页）影响严重，且与开源阅读 Android 端 `bookProgress` 的字符偏移（`durChapterPos`）存在语义鸿沟。

---

## 2. 裁定方案 (Decision)

### 2.1 滚动几何模型：流起点锚定 + 向下无感追加 + 已读等高占位 + 流顶显式前插

废弃「开书即向上铺 12 章、向下铺 24 章骨架」及「120 帧 `rAF scrollTo` 纠偏循环」，重构为单向自然生长、上方零异步突变的确定性连续流引擎（纯状态机抽离至 `web/src/readerScrollEngine.ts`，便于 100% 确定性单测）：

1. **流起点干净锚定（Anchor-First Initialization & Reset）**：
   - 开书或任何显式跳章（目录、底栏滑块、上下章按钮、书签、正文搜索）均将连续流严格重置为 `head = targetIndex, tail = targetIndex`，清空历史折叠高度缓存。
   - 目标章上方**零未加载章节、零异步骨架**：首屏正文就绪后仅需**单次同步 `useLayoutEffect`** 即可一步落位到目标字符锚点，彻底移除 120 帧 `rAF` 抢锁循环。
2. **向下双向缓冲预取与背压追加（Downward Seamless Append）**：
   - 内存中始终静默预取 `activeChapterIndex - 1`（供随时显式前插瞬时响应）与 `activeChapterIndex + 1 .. +2`（供向下无缝跨章）；
   - 当视口距离流尾 `tail` 底边小于预看阈值（`max(2 * viewportHeight, 2400px)`）且 `tail` 正文已就绪时，仅在流尾向后追加已拿到正文的下一章（或单章加载态/错误重试卡），**上方 DOM 与 `scrollY` 零变动**。
3. **已读远端章节精确等高折叠（Exact-Height Placeholder Virtualization）**：
   - 仅对**本次流中已真实渲染并实测过高度**、且底边滚出视口上方保留距离（`max(1200px, 2 * viewportHeight)`）并超出上方保留章数（`SCROLL_KEEP_ABOVE = 3`）的章节，折叠为 `<div class="reading-scroll-placeholder" style="height: ${exactPx}px" />`（`contain: layout style paint`）；
   - 因为折叠前后像素高度 100% 相等，文档总高零变化，向下惯性滑行与向上滑回本次会话已读区间（`head .. active`）全程 **`scrollTo` 调用为 0**。
4. **流起点上方显式触发前插（Explicit Top-of-Stream Prepend）**：
   - 向上滑到 `head` 章顶部（`head > 0`）时，**不自动静默插入上方章节**；
   - 在 `head` 章顶部渲染固定布局的轻量交互条「↑ 加载上一章：《{prevTitle}》」，同时支持：
     - 桌面/通用：鼠标点击或键盘 `Enter` / `Space` 激活；
     - 触屏（iOS / Android）：当已处于 `scrollY <= 2` 且继续向下拉动超过阈值（如 `56px`）松手（`touchend` / `pointerup`）时回弹触发；
   - 触发时刻用户手势已结束（无活跃惯性），从内存预取缓存同步挂载 `head - 1` 章，并在同一 `useLayoutEffect` 帧按 `head` 章标题节点的屏幕 `top` 差值执行一次精确偏移修正（适度露出 `head - 1` 章末尾衔接段），实现零跳变向上接续。
5. **重排失效裁剪与句子重锚定（Reflow Trimming & Sentence Re-anchoring）**：
   - 当字号、行高、字体、页边距、版心宽度变更，或 `ResizeObserver` 检测到正文版心宽度变化（`> 2px`，如横竖屏旋转、窗口缩放、固定侧边目录开关）时：
     - 先捕获当前阅读基准线上的精确字符锚点 `ReadingAnchor`；
     - 将上方已折叠的过期占位直接裁剪移出流（`head` 收敛至当前最早的已渲染正文区块），清空过期高度表，并在同一 `useLayoutEffect` 按字符锚点重新对齐 `window.scrollY`，彻底消除过期占位误差与底部空白残留。
6. **全流统一事件委托与无障碍合规**：
   - 将轻触/指针手势（`onPointerDown` / `onPointerUp`）统一挂载到外层 `.reading-scroll-window` 容器委托处理，移除可视相邻章上的 `aria-hidden="true"`（仅占位空块设 `aria-hidden="true"`），确保屏幕任意区域的章节正文均可呼出工具栏且对读屏器完整可见。

### 2.2 双轨精准阅读锚点协议（Dual-Track Progress Contract）

1. **阅读基准线与段落字符索引**：
   - 渲染章节段落时预计算每段在规范化正文中的字符区间 `[charStart, charEnd)`（挂载于内存结构及 `data-char-start` 属性）；
   - 定义统一的**阅读基准线** `readingLineY`（视口顶部安全区与阅读内边距下方基准线，如 `safeTop + 72px`）；滚动采样时通过二分定位穿过 `readingLineY` 的章节与段落，线性插值算出：
     - `chapterPos: Int`：0-based 章内精确字符偏移（`charStart + round(intraRatio * paraLen)`）；
     - `scrollPosition: Double`：`0.0..1.0` 单调比例（以章首位于 `readingLineY` 为 `0.0`，章尾到达视口底部阅读完成线或下一章接管 `readingLineY` 为 `1.0`，修复提前一屏饱和问题）。
2. **数据库与 API 向后兼容扩展**：
   - `reading_progress` 表新增可空列 `chapter_pos integer`（`DatabaseSchema.SQLITE_DDL` 与 `Database.migrateReadingProgress` 同步补齐，经既有 `SqlTranslator` 无缝兼容 SQLite 与 PostgreSQL）；
   - `ReadingProgress` DTO 增加可选字段 `chapterPos: Int? = null` 与可选客户端产生时间戳 `clientUpdatedAt: Long? = null`；
   - `BookProgressSync`（WebDAV `bookProgress/<书名>_<作者>.json`）：小说写盘时若有 `chapterPos` 则同步更新 `durChapterPos`，合并（`mergeProgress`）时将手机端的 `durChapterPos` 透传回 `ReadingProgress.chapterPos`，打通 Web 端与开源阅读 Android 端的字符级双向接力。
3. **统一恢复优先级**：
   - 开书恢复、刷新恢复、书签跳转、重排对齐、`连续滚动 ⇄ 平移分页` 互切统一走同一套锚点解析器：**优先使用 `chapterPos` 定位精确段落与段内偏移**；当旧数据 `chapterPos == null` 时平滑回退至 `scrollPosition`。

### 2.3 全生命周期零丢失状态同步机制

```mermaid
flowchart LR
    A[用户滚动 / 跨章 / 改设置] --> B[rAF 采样阅读基准线<br/>更新内存中 ReadingAnchor]
    B --> C[同步更新当前章 UI<br/>标题/滑块/目录/TTS/书签源]
    B --> D[300ms 节流写入 sessionStorage<br/>legado-open-book-v1 实时快照]
    B --> E[1200ms 节流写入本地离线队列<br/>+ PUT /api/reading-progress]
    F[visibilitychange: hidden<br/>/ pagehide / 返回书架] --> G[立即同步写 sessionStorage & 离线队列<br/>+ fetch keepalive: true 直通落库]
    H[visibilitychange: visible<br/>切回前台 >15s 冷却] --> I[GET 最新进度 / mergeProgress<br/>若有更新远端进度则弹轻量接力条]
```

1. **刷新不丢位**：`sessionStorage` 中的 `legado-open-book-v1` 在滚动采样稳定后按 `300ms` 节流（以及换章、`pagehide`、`visibilitychange` 同步）原地更新 `index` 与 `book.progress`（含 `chapterIndex`、`chapterUrl`、`scrollPosition`、`chapterPos`、`updatedAt`）。
2. **关页 / 切后台 `keepalive` 直通**：提供专用的 `api.flushProgressKeepalive(payload)`，在 `pagehide` 与 `visibilitychange === 'hidden'` 时**不经过异步 Promise 队列等待**，同步写入 `enqueueOfflineProgress` 并直接调用 `fetch('/api/reading-progress', { method: 'PUT', headers, credentials: 'same-origin', keepalive: true, body })`（载荷 < 1KB，远低于浏览器 64KB `keepalive` 配额上限）。
3. **时间戳单调防回退守卫**：服务端 `Database.saveProgress` 当收到显式 `clientUpdatedAt`（如离线队列重连补交或跨标签页延迟包）且库内已有记录满足 `existing.updatedAt > clientUpdatedAt` 时，跳过覆盖并返回库内更新的权威进度，杜绝旧离线设备重连冲掉新进度；正常在线实时主动跳章/阅读则正常更新。
4. **返回书架即时一致**：点击「返回书架」时，将当前内存最新进度直接回填至父组件 `App` / `ShelfPage` 内存态并触发 `flushProgressKeepalive`，消除返回瞬间书架卡片显示旧章节的竞态。
5. **切回前台跨端接力提示**：阅读器监听 `visibilitychange === 'visible'`（冷却间隔 `>= 15s`），静默查询服务端最新进度（及 `mergeProgress`）；当远端 `updatedAt` 晚于本地最后同步时间且章节不同（或同章字符差距 `> 300` 字）时，展示非模态轻量提示条，由用户拍板是否跳转。

---

## 3. 备选方案与否决理由 (Alternatives Considered & Why Rejected)

- **备选方案 A：向上滚动接近顶部时自动静默前插上一章 + `scrollTo` 补偿**
  - *否决理由*：各平台浏览器（尤其是 iOS Safari WebKit 与 macOS 触控板）在手指抬起后的合成器惯性减速阶段，一旦主线程修改上方 DOM 高度并调用 `window.scrollTo`，惯性动画会立刻急停或发生像素级错位闪烁；用户已明确拍板采用「向下无限无缝连滚 + 流起点顶部显式触发前插」，从根源消灭上方自动突变。
- **备选方案 B：改为内部固定高度容器（`height: 100dvh; overflow-y: auto`）配合虚拟列表库**
  - *否决理由*：内部滚动容器会阻止移动端 Safari / Chrome 滚动时自动收起浏览器地址栏，损失宝贵的全屏阅读面积，且第三方虚拟列表破坏原生文本划词选择、键盘翻页与无障碍阅读体验。
- **备选方案 C：使用 CSS `content-visibility: auto` 替代已读章节等高占位**
  - *否决理由*：已在 `ADR-037 §6` 实测证伪——估算高度与真实高度的偏差在长流中会造成数百像素的滚动条持续漂移，且会将屏外节点从无障碍树移除。
- **备选方案 D：不改服务端 Schema，仅靠 `scrollPosition` 浮点数拟合位置**
  - *否决理由*：浮点数比例在换设备（手机 390px ⇄ 桌面 860px）、改字号或与手机端开源阅读 `durChapterPos`（字符偏移）互通时存在不可消除的排版换算误差；新增一个可空整型列 `chapter_pos` 成本极低且 100% 向后兼容。

---

## 4. 后果与权衡 (Consequences & Trade-offs)

- **正面收益**：
  - **手感彻底原生化**：在阅读主路径（向下连读与已读回看）中实现了真正的「零 `scrollTo` 干预、零高度坍塌、零骨架卡位」，WebKit / Blink / Gecko 四大主流浏览器表现高度一致；
  - **定位达到句子/字符级精度**：跨设备、横竖屏、改字号、模式切换及手机端 `bookProgress` 同步统一收敛到 `chapterPos` 字符锚点；
  - **全生命周期闭环**：刷新、关页、断网重连、返回书架、多端接力五大高频丢进度场景全部闭环，且核心滚动与锚点算术均为可脱离 DOM 独立测试的纯函数模块。
- **负面代价与缓解**：
  - 当用户从目录直接跳到第 100 章并立刻想看第 99 章时，需在章首轻触一次「加载上一章」（或在触屏顶部下拉一下）而非无边界滑入；但第 99 章已在后台预取至内存，触发后 0 网络等待即可同帧展开，以极微小的显式确认换取了 99% 阅读时间里的绝对丝滑稳定性。
