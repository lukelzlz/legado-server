---
id: ADR-037
title: 书架大列表采用懒加载、content-visibility 与前端增量分批渲染
status: accepted # proposed | accepted | superseded | deprecated
date: 2026-11-29
---

# ADR-037: 书架大列表采用懒加载、content-visibility 与前端增量分批渲染

> **状态更新（2026-11-29，用户 luke 拍板）**：最终裁定为 **方案 B（页码分页 + 两侧悬浮翻页钮 + 末尾显式「加载更多（剩余 X 本）」按钮）**，本文第 2 节原「方案 A」裁定已被覆盖，详见文末 **第 5 节 用户拍板记录**；方案 A 中的 `loading="lazy"` 与 `content-visibility: auto` 作为 P0 项并行落地。

## 1. 决策背景 (Context)

在 issue #103 中，用户反馈在局域网 / 本机 `localhost` 环境下，书架藏书达到 371 本时出现明显卡顿，并希望后续书量继续增加时仍能保持流畅。

经只读代码核查，当前实现存在以下性能瓶颈：
1. `ShelfPage`（`web/src/main.tsx`）对分组和状态过滤后的全量数组 `visibleItems` 直接执行 `.map(...)`，一次性挂载全部 `<article className="shelf-card">`；
2. `BookCover`（`web/src/BookCover.tsx`）的 `<img>` 未设置 `loading="lazy"`，首屏即触发全部封面拉取与解码；
3. `web/src/styles.css` 未使用 `content-visibility` 对视口外卡片做渲染隔离；
4. `GET /api/bookshelf`（`server/.../Routes.kt`）返回全量列表，且前端分组计数、状态计数、离线快照（`saveShelfSnapshot`）与缓存进度轮询均依赖该列表。

## 2. 裁定方案 (Decision)

推荐采用 **渐进式前端优化组合（方案 A）**：
1. **图片懒加载与异步解码**：在 `BookCover` 的 `<img>` 上启用 `loading="lazy"` 与 `decoding="async"`；
2. **CSS 渲染隔离**：在 `.shelf-card` 上配置 `content-visibility: auto` 与合理的 `contain-intrinsic-size` 占位估算，使视口外已挂载卡片跳过完整布局与绘制；
3. **前端增量分批渲染**：`ShelfPage` 仅首屏挂载前 `N` 本（如 48 本），当用户向下滚动接近底部时通过 `IntersectionObserver` 自动追加下一批，贴合用户「先加载前多少本，往后就再加载」的原始诉求，同时保持 `GET /api/bookshelf` 全量快照与各计数逻辑不变；
4. **后端分页保留为可选演进（P1）**：仅当未来单用户书架达到数千本、导致 `/api/bookshelf` JSON 传输或解析成为瓶颈时，再为接口增加可选 `limit`/`offset` 与独立计数接口。

## 3. 备选方案与否决理由 (Alternatives Considered & Why Rejected)

- **备选方案 B：页码分页（含两侧悬浮翻页按钮）**
  - *暂不作为首选的理由*：
    1. 与提出者 `wfanan`「先加载前多少本、往后就再加载」的连续增量诉求不符；
    2. 页码分页天然存在「回上一页需翻到页面底部」的体验缺陷，即便补充左右两侧悬浮按钮，也会在移动端窄屏下引入遮挡卡片与 `.shelf-batch-bar` 的布局冲突；
    3. 书架默认按 `last_read_at desc` 排序，阅读返回后书籍顺序变化容易造成跨页跳动。
- **备选方案 C：多列自适应网格虚拟滚动（Virtual Scroll）**
  - *否决理由*：
    1. `.shelf-grid` 采用 `repeat(auto-fill, minmax(210px, 1fr))` 响应式自适应列数，虚拟滚动需引入 `ResizeObserver` 动态计算列数与行高，复杂度高、在窗口缩放和卡片高度微调时易出现闪烁与滚动跳变，违反项目「工程复杂度惩罚」原则；
    2. 虚拟滚动会破坏浏览器原生 `Ctrl+F` 页内查找、无障碍 Tab 顺序以及部分滚动位置恢复能力；
    3. 针对数百至上千本规模的书架，方案 A 已能以极低复杂度解决首屏与滚动卡顿，无需为此付出高昂维护代价。

## 4. 后果与权衡 (Consequences & Trade-offs)

- **正面收益**：
  - 改动极小、零新增第三方依赖、对服务端和离线快照机制零破坏；
  - 首屏 DOM 节点数与图片并发解码数可控，371 本及上千本藏书下首屏与滚动流畅；
  - 完全保留浏览器 `Ctrl+F`（针对已展开部分）、响应式 CSS Grid 布局与各分组/状态精确计数。
- **负面代价与缓解**：
  - `content-visibility: auto` 若估算高度偏差较大，快速拖动滚动条时可能有轻微滚动条长度微调，需依据 `.shelf-card`（3:4 封面 + 信息/底部操作区）设置贴近真实高度的 `contain-intrinsic-size`；
  - 前端增量分批展开下，若用户未滚到底部就使用「全选当前」或 `Ctrl+F`，需在交互上明确范围（如「全选当前」直接作用于筛选后的 `visibleItems`）。

---

## 5. 用户拍板记录（2026-11-29）

> 2026-11-29 用户（luke）对 PROPOSAL-038 的第 7 节 Open Questions 作出裁定，**覆盖本文第 2 节原「方案 A」决策**。`status` 由 `proposed` 更新为 `accepted`。

### 裁定：采用方案 B（页码分页）

1. **分页主体**：`visibleItems` 按**每页 48 本**切片，页码分页为交互主体；不做触底自动追加。
2. **保留显式增量入口**：列表末尾保留 **「加载更多（剩余 X 本）」按钮**，让用户可继续向下展看（B 为主体、A 的「加载更多」按钮作为补充）。
3. **两侧悬浮翻页钮**：按 User Story 3 保留，「上一页 / 下一页」在任意滚动位置可用，首末页禁用/隐藏，窄屏避让卡片点击区与 `.shelf-batch-bar`。
4. **「全选当前」**：作用于筛选后的**全部 `visibleItems`**，不是仅已渲染卡片。
5. **后端零改**：分页在前端客户端切片完成（`visibleItems.slice()`），`server/` 下代码一行不动；接口 `limit`/`offset` 仍作为 P1 可选演进，本次不做。

### 与第 2 节的关系

第 2 节「方案 A」的自动追加主流程被否决，但其 P0 项——`BookCover` 的 `loading="lazy"` / `decoding="async"` 与 `.shelf-card` 的 `content-visibility: auto` / `contain-intrinsic-size`——**继续作为本次一并落地的性能项**。

### 权衡说明（接受的风险）

- 页码分页打断连续浏览、跨页边界受 `last_read_at desc` 排序影响可能跳页：由两侧悬浮钮与「加载更多」按钮缓解；
- 移动端窄屏悬浮钮遮挡风险：需在 CSS 中做响应式避让与 `.shelf-batch-bar` 层级避让；
- 由于是纯前端切片，全量 JSON 仍一次返回：对 371～1,000 本规模可接受，接口分页留作 P1。

---

## 6. 复审修订：`content-visibility` 予以否决（2026-11-29，同日 /doc-review 实测）

> **本 § 覆盖本文第 2 节与 §5「P0 项保留」中关于 `.shelf-card { content-visibility: auto }` 的部分。该属性已从代码中移除。**

### 为什么改判

第 2 节把「`content-visibility: auto` + `contain-intrinsic-size`」列为与分页并行的 P0 性能项，依据是**方案 A 的语境**（一次性渲染 371–1200 张卡）。但 §5 拍板改成方案 B 之后，DOM 恒定为 48 张，这个前提消失了。真实浏览器 A/B（Chrome，`web/dist` 产物，`/api/**` 夹具拦截）实测：

| 指标 | 有 `content-visibility` | 无（分页 48 张） |
|---|---|---|
| 逐屏滚动 `scrollHeight` 累计漂移（375px / 2 列 / 371 本） | **+278px**（每屏 +14~+30） | **0px** |
| 同上，把估算值改成 `auto 357px` | −45px（反向漂移） | 0px |
| 无障碍树里的书名节点数（48 张卡） | **30**（仅 18 张卡进树） | **144**（48 张全部进树） |
| 滚动 p95 帧间隔（371 本） | 77ms | 77ms |
| 滚动 p95 帧间隔（1200 本） | 81ms（无分页对照） | 81ms |
| 长任务总时长（371 / 1200 本） | 0ms / 0ms | 0ms / 0ms |

三条结论：

1. **收益归零**：分页已经把 DOM 压到 48 张，`content-visibility` 在帧率与长任务上**测不出任何差别**。
2. **代价是真实的**：卡片真实高 338px（2 列 375px），估算 340px 看似只差 2px，但因为 `auto` 关键字只能记忆**已进过视口**的卡片，逐屏滚动时整个列表高度持续**单调漂移 278px** —— 这正是方案 A 文档里"风险 1（滚动条高度估算抖动）"描述的症状，无法靠调数值消除。
3. **最严重的是无障碍**：`content-visibility: auto` 会把屏外卡片从**无障碍树**里摘掉（`Accessibility.getFullAXTree` 只有 30 个书名节点，禁用后 144 个），**而这个截断在无障碍检查器里不报错**。读屏用户会以为书架只有视口里的十几本书。

### 现在的决策

- `.shelf-card` **不加** `content-visibility` / `contain-intrinsic-size`；渲染隔离由**分页本身**承担（DOM 恒定 48 张）。
- 保留 `BookCover` 的 `loading="lazy"` + `decoding="async"`：它只影响**图片解码时机**，不动布局与无障碍树，实测首屏仅发起视口内 ~10 个封面请求（滚动后补齐 48 个）。
- 若将来要处理「不分页、一次性渲染上千卡」的场景（回到方案 A 语义），`content-visibility` 可重新引入，但**必须先解决无障碍截断**（例如对卡片容器改用 `contain: layout paint` 而非 `content-visibility`，或提供"全部渲染"的无障碍开关）。

### 同日复审的另两处修订（详见 `SESSION-061`）

- **悬浮翻页钮的安全沟槽**：原实现靠"半透明压在卡片上"规避，实测 375px 下点卡片封面左上角命中的是 `.prev` 按钮（**点封面变成翻页**），且 320–1180px 全区间重叠。改为 `<1180px` 内容内距 ≥54px、`≤720px` 内距 30px。
- **「全选当前」的真实语义**：按钮状态原按 `selectedKeys.size === visibleItems.length` 判定（跨筛选误判），改为逐 key 比对；并**必须在批量栏披露「其中 N 本不在当前筛选内」** —— 否则筛出 48 本后批量移出会连带删掉 323 本屏幕上看不见的书。

