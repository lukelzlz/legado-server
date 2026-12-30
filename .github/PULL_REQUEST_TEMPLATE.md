## 变更说明

<!-- 简述本次 PR 解决了什么问题、做了哪些改动，以及为什么选择当前方案 -->

- 关联 Issue：<!-- 例如 Closes #123，若无则留空 -->

## 验证方式与结果

<!-- 说明本地实操步骤、核心验证场景，或附上界面前后对比截图 -->

- [ ] 前端类型检查与构建通过（`npm --prefix web run check && npm --prefix web run build`）
- [ ] 前端测试套件通过（`npx tsx web/test/run-all.ts`）
- [ ] 服务端单元测试通过（`./gradlew :server:test`）
- [ ] 已在本地真实启动服务 / 浏览器人工验证核心流程

## 规范核对

- [ ] PR 标题符合 Conventional Commits 规范（如 `feat(web): ...`、`fix(server): ...`）
- [ ] 未引入任何 Android 平台依赖，未遗留临时文档或调试代码
- [ ] 如涉及界面文案改动，已同步更新 `web/src/i18n/locales/` 下 4 套语言包
- [ ] 未包含密码、Cookie、Token 或受版权保护的书源/正文内容
