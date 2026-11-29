---
id: SESSION-061
title: 书架大列表分页（Issue #103）对抗审查：实测否决 content-visibility、修复悬浮钮吞点击与全选跨筛选误删
date: 2026-11-29
author: Agent（ops 子代理自审）
tags: [shelf, pagination, performance, a11y, content-visibility, review]
---

# SESSION-061: 书架大列表分页对抗审查与三处实测修复

> 关联：[PROPOSAL-038](../proposals/PROPOSAL-038-bookshelf-large-list-performance.md) · [ADR-037](../decisions/ADR-037-bookshelf-incremental-rendering-and-lazy-loading.md)（§6 复审修订）

---

## 0. 背景与范围

PROPOSAL-038 方案 B 的代码（`web/src/main.tsx` 分页状态机 + 页码器 + 两侧悬浮钮 + `BookCover` lazy + `.shelf-card` 的 `content-visibility`）由上一轮实现完成，前端三件套曾全绿。本轮是 **`/doc-review` 阶段**，要求**不看代码猜**，全部结论必须有真实浏览器/真实命令证据。

审查方式：**把 `web/dist` 产物用真实 Chromium（puppeteer-core，`/Applications/Google Chrome.app`）跑起来**，`/api/**` 全部用夹具拦截（不依赖后端、不污染真实书架），共 12 个探针脚本覆盖 0/1/47/48/49/371/1200 本 × 320/375/720/768/900/1024/1180/1280px × 4 语言。

**结论：需返工 3 处后才可进验收**（已全部修完并复验）。

---

## 1. 现象与排查推演

### 1.1 分页状态机本身是**对的**

先确认没有冤枉它。逐页翻遍 + 「加载更多」展开 + 切分组/切筛选，全部符合预期：

| 场景 | 实测结果 |
|---|---|
| 371 本首屏 | 48 张卡，`第 1 / 8 页 · 共 371 本`，`加载更多（剩余 323 本）`，prev 禁用 |
| 翻到末页 | **35 张**卡（371 = 8×48 + 35），`第 8 / 8 页`，next 禁用 |
| 第 1 页点 2 次加载更多 | 144 张，`第 1–3 / 8 页`，剩余 227 |
| 展开 1–3 页后点「下一页」 | 落到 `第 4 / 8 页`，首本 `书0144`（**没有**重渲 2、3 页）|
| 切到「修仙」分组 | 回到 `第 1 / 4 页 · 共 186 本`，extraPages 清零 |
| 切到「已读完」 | 回到 `第 1 / 2 页 · 共 62 本` |
| 1200 本 | 25 页，末页满 48 |
| 0 本 | 空态「书架空空如也」，无页码器 |

**上一轮主动修的「视窗翻页边界」（`nextPageTarget` 用 `windowEndPage + 1`）经实测确认是必要的且实现正确。** 这一点不能再动。

### 1.2 但有三处**真实缺陷**是"看代码看不出来、只有真跑才暴露"的

#### 缺陷 A：悬浮翻页钮**吞掉了卡片封面的左上角点击**（P0）

```
375px / 批量模式 / 第 1 页:
  .shelf-page-floating-nav.prev  占 x∈[0,26],    y∈[352,396]
  .shelf-card                    占 x∈[16,181]（左内距 18px）
  .shelf-card-cover 左上角 (18, 358)  →  elementFromPoint 命中 ".shelf-page-floating-nav.prev"
```

后果：**用户在首列卡片封面左上角点"打开这本书"，实际执行的是"上一页"**。这不是视觉遮挡，是**静默的错误操作**。

而且范围比预想大得多 —— 扫了 320/375/720/768/900/1024/1180/1280：

| 宽度 | 点卡片左上角命中 |
|---|---|
| 375 | `.shelf-page-floating-nav.prev` ❌ |
| 768 | `.shelf-page-floating-nav.prev` ❌ |
| 1024 / 1180 / 1280 | `.shelf-card-cover` ✅ |

根因不是媒体查询没写，而是**算术不成立**：`.shelf-page` 内距是 `clamp(18px, 4vw, 48px)`，最大值 48px，而按钮占位是「贴边 8px + 宽 42px = 50px」。**48 < 50**，所以只要内容列贴边（≤1180px 时确实贴边），按钮必然压进卡片。上一轮把按钮"收窄 + 半透明 + 贴边"只是把遮挡变淡，没有解决命中。

#### 缺陷 B：`content-visibility: auto` 造成**278px 滚动条漂移** + **无障碍树被静默截断**（P0）

ADR-037 §5 把 `content-visibility: auto` + `contain-intrinsic-size: auto 340px` 列为与分页并行的 P0 性能项。A/B 实测（同一份 dist，只切该属性）：

| 指标 | 有 | 无 |
|---|---|---|
| 逐屏滚动 `scrollHeight` 累计漂移 | **+278px**（每屏 +14~+30，单调递增） | **0** |
| 改估算值 `auto 357px` | −45px（反向漂移） | 0 |
| AX 树里书名节点（48 张卡） | **30**（仅 18 张进树） | **144**（48 张全进） |
| 滚动 p95 帧间隔 371 本 | 77ms | 77ms |
| 滚动 p95 帧间隔 1200 本 | — | 81ms |
| 长任务 371 / 1200 本 | 0ms / 0ms | 0ms / 0ms |

两个独立结论：

1. **分页之后它没有任何收益**（DOM 恒定 48 张，帧率与长任务完全打平）—— ADR 里"P0 性能项"的前提是方案 A 一次性渲染几百张，改方案 B 后前提消失。
2. **代价全是负的**。卡真实高 338px、估 340px 看着只差 2px，但 `auto` 关键字只记忆**已进过视口**的卡片，所以列表高度逐屏**单调漂移**（这正是方案 A 文档自己写的"风险 1"，调数值无法根治）。更严重的是**无障碍**：屏外卡片被移出 AX 树，48 张卡读屏只读到 18 张，**且无障碍检查器不报错**。

#### 缺陷 C：「全选当前」跨筛选会**静默批量误删**（P1，但危害极大）

```
选中 371 本（全选当前）
→ 切到「修仙」分组（48 张可见）
→ 批量栏仍写「已选 371 本」，但「其中 323 本不在当前筛选内」完全没显示
→ 此时点「移出书架」→ confirm 问「确定将选中的 371 本移出书架吗」
```

`confirm` 是问了数量，但**屏幕上只看得见 48 本**，用户对"我怎么选了 371 本"没有任何上下文。同时按钮状态判定本身也是错的：`selectedKeys.size === visibleItems.length` 在"选了 371、当前筛选 48"时返回 false → 按钮显示「全选当前」，可这 48 本其实**已经全选了**，点下去毫无反应（用户以为按钮坏了）；反过来两数巧合相等但集合完全不同时，会误显示「取消全选」。

---

## 2. 尝试过的无效方案（以及为什么否掉）

| 尝试 | 否决原因 |
|---|---|
| 只把悬浮钮改半透明 / 更窄 / 更贴边（上一轮做法） | 遮挡变淡了，但 `elementFromPoint` 仍然命中按钮 —— **命中问题不对称于视觉问题**。375px 下实测点位照样翻页。 |
| 把 `contain-intrinsic-size` 调成 `auto 357px`（贴实测高） | 漂移从 +278px 变成 **−45px 反向漂移**。因为 `auto` 只记忆进过视口的卡片，前期用估算值、后期用实测值，差值方向取决于估算偏高还是偏低。**换个数只是换个方向的抖**，不是解。 |
| 给 `content-visibility` 的卡片加 `aria-hidden` 修正 | 反了 —— 卡片本来就在 AX 树外，再 `aria-hidden` 等于确认它不可读。 |
| 用 `CSS containment: layout paint` 替代 `content-visibility` | 本次没必要做：分页已把 DOM 压到 48 张，p95 77ms 无长任务，**测不出收益就是不该加的复杂度**（复杂度惩罚）。 |
| 切筛选时清空选择（一了百了） | 会破坏"跨分组挑书"这条真实工作流（用户确实会先挑 A 组几本、再切 B 组挑几本）。改为**显式披露**而不是禁止。 |

---

## 3. 最终落地的解法

### 3.1 分页算术抽成纯模块（可测性）

新增 `web/src/shelfPaging.ts`：`SHELF_PAGE_SIZE` / `shelfPageView` / `pageSlice` / `nextPageTarget` / `prevPageTarget` / `pageResetNeeded`。

动机与 `shelfClearCache.ts` / `shelfModalStack.ts` 一致 —— `main.tsx` 顶层 `import './styles.css'` + `createRoot(...)`，Node 侧无法 import，所以 JSX 里的算术只能靠 grep 源码"验证"，等于没验证。「展开 N 页后下一页落在哪」这种错法在源码里和正确写法长得**极像**，必须能真跑。

配套 `web/test/shelf-pagination.test.ts` **17 个用例**，含两条穷举：逐页翻完「不重不漏」（0/1/47/48/49/96/371/1200）、展开视窗连续推进「不重不漏」。

### 3.2 悬浮钮给安全沟槽（不再压卡片）

```css
@media (max-width: 1180px) { .shelf-page { padding-left: 54px; padding-right: 54px; } }  /* 8+42+4 */
@media (max-width: 720px)  { .shelf-page { padding: 32px 30px; } }                          /* 26+4 */
```

保留按钮"贴边"的视觉（wfanan 要的"两侧悬浮"），但内容列始终让出按钮占位。1180px 以上 `.shelf-page` 居中后天然有 >50px 余量，无需处理。

### 3.3 删掉 `.shelf-card` 的 `content-visibility` / `contain-intrinsic-size`

保留 `BookCover` 的 `loading="lazy"` + `decoding="async"`（只影响图片解码时机，不动布局与 AX 树；实测首屏只发 ~10 个封面请求、滚动后补齐 48）。

### 3.4 「全选当前」语义修正 + 跨筛选披露

```ts
const allVisibleSelected = visibleItems.length > 0
  && visibleItems.every(i => selectedKeys.has(`${i.sourceId}\u0000${i.bookUrl}`))
const selectedOutsideFilter = /* selectedKeys 里不在 visibleItems 的个数，useMemo */
```

按钮文案随之改为 **「全选当前 371 本」**（把范围写进标签，不靠 tooltip 猜），并在批量栏追加红色提示 **「其中 323 本不在当前筛选内」**。顺带给页码指示器加了 `role="status" aria-live="polite"`（翻页时读屏会播报"第 2 / 8 页"）。

### 3.5 尊重 `prefers-reduced-motion`

`goToPage` 的 `scrollTo({behavior:'smooth'})` 改为在 `matchMedia('(prefers-reduced-motion: reduce)')` 命中时降级为 `auto`。仓库已有 3 处 `prefers-reduced-motion` 守卫，这条不该漏。

---

## 4. 沉淀的教训与部落知识

1. **`elementFromPoint` 是悬浮控件的必测项，截图不算数。** 半透明压在卡片上看起来"只挡了一点点"，但点击语义已经被抢走了。凡是 `position: fixed` 的控件，都要在目标元素四角做命中测试。
2. **"内距 clamp 最大值 < 按钮占位" 是一类固定 bug**：只要按钮固定定位且内容列贴边，算术不成立就必然重叠。判据写成「内容内距 ≥ 贴边 + 按钮宽 + 间隙」。
3. **`content-visibility: auto` 的三重代价（抖动 / AX 截断 / 收益依赖 DOM 规模）**，详见 AGENTS.md §5 新增条目。核心：它只适合"一次性渲染几百张"的旧方案 A；分页后必须删。
4. **无障碍树的截断是静默的**：`content-visibility` 折叠掉的子树不会出现在 `getFullAXTree`，但无障碍检查器不报错。凡是用它会改变可访问性的 CSS，必须用 CDP AX 树做 A/B，看节点数。
5. **"全选"这类批量入口，范围必须写进标签本身**（「全选当前 371 本」而不是「全选当前」），并且**跨筛选残留的选中数必须披露** —— 否则是"屏幕上看不见的批量删除"。
6. **分页算术必须能真跑**。抽纯模块比在 JSX 里 grep 字符串可信得多；`main.tsx` 不可 import 这个约束下，这是唯一可行的路。

---

## 5. 验证记录（真实命令与退出码）

命令均在 mac 仓库根 `/Users/zhangran/Documents/antigravity/joyful-galileo` 下执行。

| 命令 | 退出码 | 关键输出 |
|---|---|---|
| `npm --prefix web run check` | **0** | `tsc -b --pretty false`，无诊断 |
| `npx tsx --test web/test/shelf-pagination.test.ts` | **0** | `tests 17 / pass 17 / fail 0` |
| `npx tsx web/test/run-all.ts` | **0** | `tests 404 / pass 404 / fail 0`（基线 387 + 新增 17） |
| `npm --prefix web run build` | **0** | `precache 15 entries (1169.23 KiB)` |

浏览器探针（真实 Chromium，`/api/**` 夹具拦截）：

| 探针 | 结论 |
|---|---|
| 边界矩阵 0/1/47/48/49/371/1200 × 375px | 全部通过；末页大小 0/1/47/48/1/35/48 与预期逐个相符 |
| 命中测试 375 / 720 / 768 / 900 / 1024 / 1180 / 1280 | 修复后卡片左上角**全部**命中 `.shelf-card-cover` |
| 滚动漂移 375px / 371 本 | 修复前 `absSum=278`，修复后 `absSum=0` |
| AX 树 48 张卡 | 修复前书名节点 30、修复后 144 |
| 滚动性能 371 本 / 1200 本 | p95 77ms / 81ms，长任务 0ms（与带 `content-visibility` 持平） |
| 全选语义 | 选中 371 → 切 186 本分组 → 显示「取消全选」+「其中 185 本不在当前筛选内」 |

---

## 6. 遗留（P2，不阻塞验收）

- **页码器在列表底部**（偏移 8731px / 812px 视口），桌面端有悬浮钮可用，但键盘用户 `Tab` 到页码器要经过 69 个可聚焦元素。建议后续给 `.shelf-pagination` 加 `id` 并在 `.shelf-page-header` 放"跳到分页"锚点。
- **`en-US` 375px 横向溢出 164px**：定位到 `.app-page-header` 导航（Library/Explore/Bookshelf/Subscriptions/Rules/Files）与 PWA 安装横幅，**stash 到基线的构建产物同样存在** → 存量问题，非本次引入，已单独记录不夹带修。
- **翻页后页码器不在视口内**（用户看不到"我正在第几页"）。本次只加了 `aria-live`；若验收时觉得困惑，可考虑在页码器右侧留一个贴底的迷你页码条。

---

## 7. 独立审查（Round 2，2026-11-29 活着环境重跑）

> 本轮是**独立对抗复核**，不复用上面任何结论。环境不是 dist 夹具，而是**活的**：vite dev 直接编译
> `web/src` 源码 + 真实后端 `127.0.0.1:18080` + `~/legado-test/d371`（371 本）。除 0/1/47/48/49/96/1200
> 书量边界（需 request interception 造数）外，371 本主矩阵全部走真实后端真实数据。
> 详细报告（含全部命令、退出码、覆盖矩阵）：`workspace-ops/docs/legado-038-review-round2.md`。

### 7.1 上面 §1.1 与 §3 的结论逐条复核

| 上文结论 | 复核 | 关键证据 |
|---|---|---|
| 悬浮钮不再吞卡片点击（P0 已修） | **确认** | 12 档宽度（320–1440）卡片左上角 / 内缩 8px / 中心 / 右上全部命中 `IMG`；`navOverlapsCard=false`；719/720/721/722 断点两侧 gap 恒 5px |
| `content-visibility` 已删除（P0 已修） | **确认** | src 与 dist 的 `grep -c` 均为 0；运行期 `contentVisibility='visible'`、`containIntrinsicSize='none'`、含该属性的样式表数 0 |
| 404 测试全过 | **确认** | 修复前后各跑一次 `npx tsx test/run-all.ts`，均 `404/404`、rc=0 |
| 分页算术纯模块 + 17 例 | **确认** | 真浏览器逐页翻：`49→[48,1]`、`96→[48,48]`、`371→48×7+35`、`1200→25 页末页 48` |
| 展开后下一页从 `windowEndPage+1` 起跳 | **确认** | 展开 1–4 页（192 张）→ 下一页 → `第 5 / 8 页` 首本 = 第 5 页首本（未回第 2 页） |
| 数据缩水页码写回 state | **确认** | 第 7 页 → 降到 62 本 → `第 2 / 2 页` → 恢复 371 本 → **停在第 2 / 8 页**（未跳回第 7 页） |
| 「全选当前」key 逐个比对 | **语义确认，布局破** | 见 7.2 |
| `aria-live` + `prefers-reduced-motion` | **确认** | `role=status` / `aria-live=polite`；`emulateMediaFeatures(reduce)` 下翻页 `scrollY` 立即 0 |
| AX 树 48 张卡全进树 | **确认（口径修正）** | 48 个 `.shelf-card-name` 文本在 `getFullAXTree` 中命中 48/48；上文「144 个书名节点」把卡内其它 StaticText 也算进去了，数字口径不同、结论相同 |
| `en-US` 375px 溢出 164px 是存量 | **确认，且定位到元素** | `.app-page-header nav`（Library/Explore/…/Files）占 42→501；移除该 nav 后 `scrollWidth` 立刻 375→375，无 PWA 横幅参与 |

**一条口径推翻**：上文 §1.1 写「切到『修仙』分组 → 第 1 / 4 页 · 共 186 本」，但 `d371` 副本
`book_shelf` 的 `group_name` **全为 NULL**（`/api/book-groups` 返回 404）。该行为只能在夹具下复现。
本轮用夹具（186 修仙 / 185 未分组）重跑，结果一致 —— 但**活库验收时分组 Tab 是空的**，
要验这条必须先建组或走夹具。

### 7.2 本轮新发现 P0：跨筛选披露文案把批量栏撑破（上一轮修复自身引入）

上一轮为了防「静默批量误删」加了两样东西：红字「其中 N 本不在当前筛选内」+ 按钮文案改成
「全选当前 371 本」。两者都是 `white-space: nowrap`，而 `.shelf-batch-bar` 是**不换行的单行 flex**
（`width: min(640px, calc(100vw - 32px))`）。结果：

| 宽度（跨筛选态） | 栏内溢出 | 跑出视口的按钮 | 「移出书架」 |
|---|---|---|---|
| 320 | 275px | 标为在读/批量重洗/移出书架/确定 | **点不到**（`elementFromPoint`→`SPAN`） |
| 375 / 414 | 220 / 181px | 批量重洗/移出书架/确定 | **点不到** |
| 721–860 | 171px | 移出书架/确定 | 768 起勉强可点 |
| 1024+ | 171px | 无（但在栏外） | 可点 |
| en-US 任意宽度 | 最多 511px | 4 个按钮全在栏外 | **点不到** |

**因果量化**：把披露元素 `display:none` 后，768px 下溢出从 171px → **13px**。那 13px 是存量
（HEAD 的同类栏也是 `nowrap`，7 个按钮自然宽 533px）；**038 把它放大 13 倍并推出视口**。

**修复**（`web/src/styles.css`，只动批量栏）：栏与两个子容器加 `flex-wrap: wrap`；`.shelf-batch-info`
加 `flex: 1 1 200px; min-width: 0`；`.shelf-batch-outsider` 由 `nowrap` 改 `normal` +
`overflow-wrap: anywhere`；新增 `@media (max-width: 600px)` 压内距。**不动** `width: min(640px, …)`
—— 该宽度下开换行即全绿，保持视觉宽度不变。复验 4 语言 × 11 宽度 = 44 组合，栏内溢出全 0、
无按钮跑出栏/视口；「移出书架」320/375/414/768/1180 全部可点且 `confirm` 文案正确。
代价是窄屏栏变高（zh-CN 320px 149→191px，en-US 320px 231px≈26% 视口），滚到最底实测
`blockedClicks=0`，未压住最后一张卡。

### 7.3 新发现 P1（存量，非 038 引入）

`.shelf-card-cover` 是 `role="button" tabIndex={0}` 但**只有 `onClick`、没有 `onKeyDown`**。
聚焦后按 `Enter` / `Space` 不开书（`hash` 仍 `#shelf`），鼠标点同一位置则进 `#reader`；
批量模式下 `Space` 也不切换选中。`git show HEAD:web/src/main.tsx` 里同一段就是这样 ⇒ **存量**。
对纯键盘/读屏用户，这 48 个「按钮」是死的。未夹带修（要动卡片激活契约，属另一议题）。

### 7.4 P2

1. 批量模式复选框是纯 `div`，AX 树里 `checkbox role=0`、无 `aria-checked`，读屏读不到选中态（存量）。
2. 键盘到分页控件要 **162 次 Tab**（1180px/371 本，可聚焦元素 166 个）—— 页码器在列表末尾，键盘实际不可用。
3. 375px 下悬浮钮点击目标仅 26×44px（<44×44 建议）。
4. 「取消全选」会连带清掉 244 本屏外选择，文案可读成「只取消当前筛选」。
5. 翻页后页码器不在视口内（只有 `aria-live` 播报）。

### 7.5 本轮教训（新增部落知识）

1. **「加一段提示文案」是布局变更，不是文案变更。** 上一轮加披露红字时只想着防误删，没算宽度：
   容器 `nowrap` + 子项 `nowrap` ⇒ 文案一长就把右侧操作按钮**挤出视口**，而且是静默的
   （`overflow: visible` 不报错、不滚动、无滚动条）。凡是往固定单行 flex 里加文案，
   必须量「自然宽 vs 容器宽」。
2. **固定单行工具条天然有「加一个按钮就崩」的负债。** 判据：`Σ(子项自然宽) + gap×(n-1) > 容器宽`
   就必须允许换行，而不是靠缩短文案。实测该栏自然宽 zh-CN 296+533、en-US 410+736、
   ja-JP 348+623 —— 语言一变就崩，说明「之前没崩」只是运气。
3. **「按钮在视口外」用 `page.click()` 会报 `Node is either not clickable`，但 `elementFromPoint`
   会返回被覆盖的元素而不是 null** —— 两者都要测，单看 rect 坐标会误判成"存在即可点"。
4. **探针脚本要用 `node` 而不是 `tsx`。** `tsx`（esbuild）会给传给 `page.evaluate` 的函数注入
   `__name(...)` 包装，浏览器上下文没有 `__name` ⇒ `ReferenceError: __name is not defined`。
   Node ≥23 原生类型剥离可直接跑 `.ts` 探针。
5. **复核别人（或上一轮自己）的结论时，"数字对不上"要先怀疑口径而不是结论。**
   上文「AX 树 144 个书名节点」与实测「48」差 3 倍，实际是统计了卡内全部 StaticText；
   结论（48 张全进树）一致。反过来，"结论对"也不代表"证据对"，证据口径要重算。
