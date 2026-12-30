# 参与贡献指南

感谢你关注 **Legado Server**！无论你是修复一个小缺陷、适配书源规则、完善测试、改进 Web 交互，还是参与服务端架构演进，我们都非常欢迎。

本项目由无头后端（`server/`：Kotlin JVM + Ktor + SQLite）与现代化 Web 客户端（`web/`：React 19 + TypeScript + Vite）组成。提交代码前，请花几分钟了解下面的协作约定，这能帮你避开大部分踩坑与 CI 拦截。

---

## 一、贡献方式

- **反馈问题与建议**：提交前请先搜索已有的 [Issues](https://github.com/lukelzlz/legado-server/issues) 和 [Discussions](https://github.com/lukelzlz/legado-server/discussions)，避免重复。
  - 普通 Bug → 使用 `🐛 Bug 报告` 模板
  - 新功能建议 → 使用 `✨ 功能建议` 模板
  - 特定书源规则解析异常 → 使用 `📖 书源异常` 模板
- **提交代码 / 测试 / 文档**：Fork 仓库并从 `main` 拉取功能分支，完成自测后向 `main` 提交 Pull Request。

---

## 二、工程理念与文档驱动工作流

本仓库奉行务实的**文档驱动开发与质量门禁**理念，核心原则如下：

### 1. 大路重装甲，小路极速道（按改动规模分级）

- **轻量快修（小 Bug、UI 微调、文案修正）**：
  - 不搞形式主义，无需撰写冗长提案文档。
  - 直击根因、保持最小改动面，跑通最短验证命令并完成回归测试即可提 PR。
- **中大型变更（新功能、核心重构、数据库或协议改动）**：
  - **先对齐边界再编码**：提前想清楚需求目标（User Story）、明确**不做的事（Non-Goals）**以及异常退化路径，避免写到一半反复推倒重来。
  - 建议先开 Issue 讨论，或在 PR 中同步补充结构化文档，统一收敛至 `docs/` 目录：
    - `docs/proposals/` — 需求提案（PRD）
    - `docs/decisions/` — 架构决策记录（ADR，记录选型 Why 与权衡）
    - `docs/sessions/` — 复杂排障与踩坑复盘
    - `docs/acceptance/` — 自包含的实操验收手册
  - **保持仓库整洁**：严禁在根目录或源码目录遗留 `PLAN.md`、`TODO.md`、`NOTES.md`、`temp/` 等临时文档。

### 2. 复杂度惩罚与最简解法

- 选择能完整满足当前需求的**最简、最直接实现**。
- 严禁为了单次补丁引入臆测性的抽象层、工厂模式、胶水代码或无意义的配置项。
- 不为废弃路径堆砌历史包袱式兼容层，过时逻辑应果断清理。

### 3. 对抗自审与测试优先

- 写代码很快，让代码真正稳定靠的是边界穷举与测试验证。提 PR 前请站在「挑刺者」视角做一次自我审查：
  - 空值 / 空目录 / 异常格式 / 网络超时 / 并发竞态是否都有清晰兜底？
  - 是否破坏既有 API 契约或老数据读取？
  - 日志是否提供了足够的排障上下文？
- 任何行为变更都应附带确定性的回归测试；涉及第三方外部站点的在线测试用例必须使用条件跳过机制（如 JUnit `Assume`），避免上游站点波动拖红 CI。

### 4. 使用 AI 编程助手的协作约定

欢迎使用 Claude Code、Cursor、Codex、Antigravity 等 AI 工具辅助开发，但请遵守两条底线：

1. **先读宪法再动手**：让 AI 改代码前，务必先读取根目录 [AGENTS.md](AGENTS.md) 中的架构红线、历史踩坑（部落知识）与最短验证命令，避免重复踩已知深坑。
2. **验收责任归于人类**：你可以借助 AI 写代码，但**绝对不能外包验收**。提交 PR 前请亲自跑通本地构建、核心交互与验收路径，不要提交未经人工验证的纯 AI 产物。

---

## 三、架构与代码红线

以下约束属于项目底线，PR 审查将严格核对：

1. **零 Android 平台依赖**：`server/` 与 `web/` 严禁引入任何 Android Framework 组件（Activity、Context、Room、Android WebView 等），必须使用纯 JVM 与标准 Web API。
2. **强类型与安全约束**：
   - Ktor 路由响应严禁使用非多态的 `Map<String, Any>`，统一使用 `@Serializable data class`；
   - `bookSourceUrl` 允许任意非空唯一字符串（兼容聚合/自定义书源），不可硬性限制必须以 `http(s)://` 开头；
   - 表单内的辅助按钮必须显式声明 `type="button"`，防止误触发默认提交；
   - 反向代理第三方页面的 `iframe` 严禁开启 `allow-same-origin`。
3. **多语言文案同步**：Web 端新增或修改可见文案时，请同步更新 `web/src/i18n/locales/` 下的全部 4 套语言包（`zh-CN`、`zh-TW`、`en-US`、`ja-JP`）。
4. **构建源合规**：`gradle/wrapper/gradle-wrapper.properties` 必须保持官方 Gradle 下载源，禁止替换为国内私有镜像（会导致 GitHub Actions 海外 Runner 超时）。

更多高频踩坑与模块细节，请查阅 [AGENTS.md](AGENTS.md)。

---

## 四、本地开发与提交前自测

### 环境要求（与 CI 一致）

- **JDK 21**
- **Node.js 22**

### 启动开发环境

```bash
# 1. 启动无头服务端（默认监听 8080，首次启动需至少 12 位初始密码）
# 本地明文 HTTP 调试务必设置 LEGADO_SECURE_COOKIES=false，否则浏览器不回传 Cookie 会导致登录后立即掉线
ADMIN_PASSWORD='dev_password_123456' LEGADO_SECURE_COOKIES=false ./gradlew :server:run

# 2. 启动前端开发服务（另开终端）
cd web && npm install && npm run dev
```

### 提交前必跑的最短验证命令

以下检查与 `.github/workflows/ci.yml` 保持一致，提交 PR 前请确保全部通过：

```bash
# 前端类型检查、生产构建与自动化测试
npm --prefix web run check && npm --prefix web run build && npx tsx web/test/run-all.ts

# 服务端 JVM 单元测试
./gradlew :server:test
```

> **Windows 开发者提示**：部分历史单测在 Windows 下因 SQLite 文件句柄释放时序会产生固定的 `FileSystemException`（macOS / Linux CI 下正常）。判断本次改动是否引入回归时，请与干净 `main` 基线的失败集合逐条比对，详见 [AGENTS.md](AGENTS.md)。

---

## 五、PR 标题与提交规范（CI 门禁）

本仓库采用 **Squash Merge + `release-please`** 自动维护 `CHANGELOG.md` 与语义化版本号。**PR 标题**将直接成为合入 `main` 后的提交信息，并由 `.github/workflows/pr-title.yml` 强制校验。

PR 标题必须遵循 **Conventional Commits** 格式：

```text
<type>(<可选 scope>): <简明中文描述>
```

常用 `type` 说明：

| Type | 说明 | 示例 |
|---|---|---|
| `feat` | 新功能 | `feat(reader): 支持章节目录关键词高亮搜索` |
| `fix` | 缺陷修复 | `fix(tts): 修复章末尾部静音帧导致的播放停滞` |
| `refactor` | 重构（不改变对外行为） | `refactor(server): 精简书源导入解析分发逻辑` |
| `perf` | 性能优化 | `perf(web): 优化长目录虚拟滚动高度计算` |
| `docs` | 文档变更 | `docs: 补充本地调试与贡献指南` |
| `test` | 测试补充或修复 | `test(server): 补充聚合书源正文清洗回归用例` |
| `chore` / `ci` | 构建脚本、依赖或 CI 配置 | `ci: 优化服务端测试缓存策略` |

同时请尽量做到：
- **单一职责**：一个 PR 只解决一个明确的问题，避免把多个无关改动混在一起；
- **清晰呈现**：在 PR 描述中写明改动背景、验证步骤，涉及界面变化时附带前后对比截图。

---

## 六、安全与合规底线

- 严禁在代码、Commit、Issue 或 PR 中提交任何管理员密码、`.env` 文件、签名密钥或个人付费书源的 Cookie / Token。
- 严禁在仓库或测试用例中夹带受版权保护的小说、漫画完整正文或侵权资源。
- 如发现安全漏洞（如鉴权绕过、沙箱逃逸、路径穿越等），请优先通过 GitHub Security Advisories 或私密渠道联系维护者，避免直接公开利用细节。
