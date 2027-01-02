# Changelog

## [1.2.0](https://github.com/lukelzlz/legado-server/compare/v1.1.0...v1.2.0) (2027-01-02)


### Features

* **debug:** 新增前后端分离的 debug 日志接口 ([#148](https://github.com/lukelzlz/legado-server/issues/148)) ([5912a72](https://github.com/lukelzlz/legado-server/commit/5912a72d4ef6e8026b049bd771cdca1acc963103))
* **import:** 备份导入后自动补取目录 ([#146](https://github.com/lukelzlz/legado-server/issues/146)) ([929ef54](https://github.com/lukelzlz/legado-server/commit/929ef5482c7f85b54e3ec06955cae10f50501271))


### Bug Fixes

* **cache:** 新章检测后重置自动缓存状态 ([#144](https://github.com/lukelzlz/legado-server/issues/144)) ([af23f59](https://github.com/lukelzlz/legado-server/commit/af23f59c50abfac0eee34e9a3f1a1a8d41ca3f4c))
* **shelf:** 修复 PostgreSQL 阅读进度与备份总章数 ([#145](https://github.com/lukelzlz/legado-server/issues/145)) ([930f9ec](https://github.com/lukelzlz/legado-server/commit/930f9ec99e8eb76c22c04ea2834e8e55e1932767))
* 修复 Edge-TTS v2 鉴权、书架分组记忆/未分组隐藏、更新检查及多处 UI 错位 ([#147](https://github.com/lukelzlz/legado-server/issues/147)) ([4292953](https://github.com/lukelzlz/legado-server/commit/4292953aec94ffd7390ad062d6e28b3e5600c1e0))

## [1.1.0](https://github.com/lukelzlz/legado-server/compare/v1.0.0...v1.1.0) (2027-01-01)


### Features

* **cover:** 支持在设置页开关自动补封面 ([#135](https://github.com/lukelzlz/legado-server/issues/135)) ([f5437b6](https://github.com/lukelzlz/legado-server/commit/f5437b6da44f9048a019951b5c9b85a315e1d084))
* **search:** PostgreSQL 后台构建中文正文索引 ([#142](https://github.com/lukelzlz/legado-server/issues/142)) ([a204ca7](https://github.com/lukelzlz/legado-server/commit/a204ca7f1a449ccd73bc7012baa30c73aa66cb11))
* **shelf:** 修正分组隐藏语义并新增独立密码隐私空间 ([#136](https://github.com/lukelzlz/legado-server/issues/136)) ([9e546a2](https://github.com/lukelzlz/legado-server/commit/9e546a221c9163a46dfeba42bbb10bfe130ce461))
* 支持视频书源播放、书架即时更新提醒与默认打开书架 ([#130](https://github.com/lukelzlz/legado-server/issues/130)) ([bcdd4ec](https://github.com/lukelzlz/legado-server/commit/bcdd4ec2358d09a9a6be8fce7797cd2e8b4af15e))
* 数据目录默认值、分卷缓存与 emoji 路径修复 ([#141](https://github.com/lukelzlz/legado-server/issues/141)) ([6748a32](https://github.com/lukelzlz/legado-server/commit/6748a32d50a8d85648be108df88ce07e12d85c4d))


### Bug Fixes

* **cache,search:** 修复批量调试缓存无法取消卡死与换源扫描显示 undefined ([#139](https://github.com/lukelzlz/legado-server/issues/139)) ([b556d1d](https://github.com/lukelzlz/legado-server/commit/b556d1db481ca2cf63bcedcd9d6569aa24bf8ccb))
* **search:** 修复书架正文搜索修改关键词卡死与 LIMIT 溢出 ([#140](https://github.com/lukelzlz/legado-server/issues/140)) ([8e79f9a](https://github.com/lukelzlz/legado-server/commit/8e79f9a8f744ecea273ecfe493c912b0be0227bb))
* **search:** 修复全局搜索结果渲染时 chapterLabel 触发 TDZ 崩溃 ([#143](https://github.com/lukelzlz/legado-server/issues/143)) ([9c2daad](https://github.com/lukelzlz/legado-server/commit/9c2daad04ab4069159bf44ddaf0b566caf28b0f6))
* **ui:** 精简书籍详情页、修复进度条/多分组搜索及侧栏按钮排版 ([#134](https://github.com/lukelzlz/legado-server/issues/134)) ([f70bf9f](https://github.com/lukelzlz/legado-server/commit/f70bf9ff5e1782c98e5063c081f241b94701a6c0))


### Performance Improvements

* 优化使用体验 ([#138](https://github.com/lukelzlz/legado-server/issues/138)) ([c81fa88](https://github.com/lukelzlz/legado-server/commit/c81fa88a4daa988306dab325cc13fc4137589a2b))

## [1.0.0](https://github.com/lukelzlz/legado-server/compare/v0.5.0...v1.0.0) (2026-12-27)


### Features

* **web:** 全面重构前端现代化扁平 UI 与组件解耦（PROPOSAL-041 / ADR-040） ([#126](https://github.com/lukelzlz/legado-server/issues/126)) ([efe0eac](https://github.com/lukelzlz/legado-server/commit/efe0eac13cd074a5aaea0abeb0917c0e013bc803))


### Miscellaneous Chores

* release 1.0.0 ([#129](https://github.com/lukelzlz/legado-server/issues/129)) ([15bd059](https://github.com/lukelzlz/legado-server/commit/15bd05918fb591af4b8d25d82a14cc852e89f36a))

## [0.5.0](https://github.com/lukelzlz/legado-server/compare/v0.4.0...v0.5.0) (2026-12-26)


### Features

* refine reader controls, CJK fonts, and batch source health checks ([#121](https://github.com/lukelzlz/legado-server/issues/121)) ([9a853e1](https://github.com/lukelzlz/legado-server/commit/9a853e1130b2df909a7a149086f1cdc7bdfe1487))
* **web:** 书源编辑器打开自动格式化 + 在线调试面板 ([#122](https://github.com/lukelzlz/legado-server/issues/122)) ([044ce41](https://github.com/lukelzlz/legado-server/commit/044ce410645ac76087853efd94926a9c5ec9e75f))


### Bug Fixes

* harden loopback check, upstream budget order, and cache GC timestamp ([#124](https://github.com/lukelzlz/legado-server/issues/124)) ([0398e57](https://github.com/lukelzlz/legado-server/commit/0398e576ae1d6432a6a7d5450b22ba4e07a3e43b))
* stabilize BulkCacheCancelTest and show full test diffs in CI ([#125](https://github.com/lukelzlz/legado-server/issues/125)) ([ab20291](https://github.com/lukelzlz/legado-server/commit/ab20291bad0b1ad7f45ea863da65a6ed086a5198))
* 书架详情、缓存与内置浏览器多项修复 ([17e0721](https://github.com/lukelzlz/legado-server/commit/17e07211cf4b48c60fda48d19305ec532f22c319))

## [0.4.0](https://github.com/lukelzlz/legado-server/compare/v0.3.0...v0.4.0) (2026-12-21)


### Features

* **reader:** 重实现连续滚动引擎与全链路双轨进度同步 ([#118](https://github.com/lukelzlz/legado-server/issues/118)) ([180277e](https://github.com/lukelzlz/legado-server/commit/180277e160d14f08bb4e72c5a6a2ece9356f77f8))

## [0.3.0](https://github.com/lukelzlz/legado-server/compare/v0.2.1...v0.3.0) (2026-12-21)


### Features

* **shelf:** 书籍简介缓存与分组多选 ([#114](https://github.com/lukelzlz/legado-server/issues/114)) ([96a56c0](https://github.com/lukelzlz/legado-server/commit/96a56c0fdee810017f3037736e2945ca8a9ce456))
* 书籍详情页、阅读器进度与缓存工具 ([#115](https://github.com/lukelzlz/legado-server/issues/115)) ([5d713f6](https://github.com/lukelzlz/legado-server/commit/5d713f67a36f152000e46752900e65ec977f397d))

## [0.2.1](https://github.com/lukelzlz/legado-server/compare/v0.2.0...v0.2.1) (2026-12-09)


### Bug Fixes

* **reader:** 目录为空时不再整屏崩溃，改为提示空态 ([#112](https://github.com/lukelzlz/legado-server/issues/112)) ([b2aa1e6](https://github.com/lukelzlz/legado-server/commit/b2aa1e6edfa0608c877ddd54fa8151bbfa2752d4))

## [0.2.0](https://github.com/lukelzlz/legado-server/compare/v0.1.0...v0.2.0) (2026-12-06)


### Features

* **release:** 用 release-please 版本化发版，产物与镜像带版本号 ([#110](https://github.com/lukelzlz/legado-server/issues/110)) ([77104a5](https://github.com/lukelzlz/legado-server/commit/77104a58253fe51ef3a749e0e2995e8ad864f86d))
