# AGENTS.md

本分支按[前后端重构方案](design/platform/frontend-backend-separation/Agent-Insight前后端重构方案.md)搭建新平台。

## 开发、重构和代码评审前必读

- 开始开发、重构或代码评审前，必须先阅读并遵守[模块接口与依赖规则](docs/zh/how-to/platform/refactor-module-boundaries.md)。涉及 Web 时，还必须先阅读[Web 开发指南](docs/zh/how-to/platform/extend-web.md)。
- 新增或移动文件前，必须依据上述规范核对文件职责、所属模块、目标目录和依赖方向，优先使用已有目录。代码评审时逐一核对新增和移动的文件。

## 目录与迁移

- 新页面、REST 入口、设备客户端分别归入 `apps/web/`、`apps/server/` 和 `apps/client/`。业务接口和实现归入 `packages/core/`，可替换实现按类型登记在 `extensions/`。
- Web 在 `apps/web/src/` 下按职责组织。路由与页面组合归 `app/`，渲染和交互归 `components/`，非渲染逻辑归 `lib/`。组件与辅助逻辑分别在 `shared/` 放跨业务能力，在 `modules/<业务域>/` 放业务专用实现。业务域沿用 `observation`、`evaluation`、`diagnosis`、`optimization`、`platform`。共享代码不依赖业务页面、业务组件或业务辅助逻辑，`lib/` 不导入组件。文件归属及迁移检查见 [Web 开发指南](docs/zh/how-to/platform/extend-web.md)。
- Web 通用请求和流式响应处理归 `lib/api/shared/`，不依赖模块客户端。REST 客户端归 `lib/api/modules/<契约归属>/`，与 `apps/server/rest-interfaces/` 的模块路径一致，包括 `project-auth/` 和 `foundation/<子模块>/`。公共布局可调用所需的账号、安装和用量客户端。现有 `lib/api/coding-demo.ts` 保留原位。
- Server 契约与控制器分别归 `apps/server/rest-interfaces/` 和 `apps/server/src/controllers/`，按 Core 所属模块或 `foundation/<子模块>/` 归档。`src/http/` 下的通用处理归 `shared/`，模块专用处理归 `modules/`，沿用 Core 的目录层级，包括 `modules/foundation/<子模块>/`。跨入口调度工具归 `src/runtime/`，启动装配归 `src/bootstrap/`。见 [Server 文件归属](docs/zh/how-to/platform/refactor-module-boundaries.md#server-文件归属)。
- Core 业务模块的公开服务和扩展契约放在 `interfaces/` 根层，内部存储和协作契约放在 `interfaces/internal/`，显式声明操作、输入和结果。`application/` 实现业务流程，`adapters/` 实现存储和外部接入。业务流程使用对应契约，适配器工厂的返回类型仅供实现内部推导。
- 需要在仓库结构中新增目录时（含子目录），在创建前说明拟用路径、职责以及现有目录为何不适用，经人工评审通过后再创建。目录方案可随需求设计一起评审。
- 新增或调整部署配置时，独立的环境变量登记到根目录的 `.env.example`，结构化 YAML 示例按用途放到 `deploy/config-examples/`。开发和评审遵守[新增部署配置的归属](docs/zh/how-to/platform/refactor-module-boundaries.md#新增部署配置的归属)。
- Agent 框架专用的采集与格式转换归 `extensions/observation/agent-runtimes/<框架>/`，本机导出命令归 `apps/client/cli/`。设备任务的执行编排归 `apps/client/src/capabilities/execution/`。
- 历史实现通过 Git 历史查阅。功能的调用、实现和测试归入当前模块。运行与构建只使用当前目录结构。
- 新 API 和数据模型的设计登记在 [design/](design/README.md)。开发或部署方式发生变化时同步更新 [docs/](docs/README.md)。有多种合理的跨模块方案时，先对齐职责边界。
- 新增或调整页面、交互和用户可见文案时，同一改动必须同步更新 [中文词典](apps/web/src/i18n/zh.json) 与 [英文词典](apps/web/src/i18n/en.json)。界面通过文案键读取，保持两份词典的键和插值参数一致。代码评审核对中英文展示及布局。
- 类型契约用 TypeScript 5.9.3 执行 `tsc -p tsconfig.contracts.json`。单元测试放 `test/UT/` 并按 Core、Server、Web 或设备的业务模块组织，使用 `npm test` 递归执行。系统测试按被测模块归入 `test/ST/<模块>/`，foundation 的系统测试归入 `test/ST/foundation/<子模块>/`。跨模块的核心 E2E 统一放 `test/ST/e2e/`。测试夹具、测试运行辅助代码及配套资源放 `test/support/`。功能迁入时增加对应验证，注明实际覆盖范围。
- 已有功能变更直接扩展对应的现有 UT，优先更新已有用例的输入和断言。全新功能才按所属模块新增独立 UT。
- 项目按需运行的开发、维护工具放 `tools/`，包括独立的数据库迁移、回填和校验工具。数据库版本迁移 SQL、维护接口及部署启动入口仍由对应的存储和部署模块负责。

## 评测沙箱镜像版本管理

- `agent-insight-verifier` 只提供运行环境。评分程序和安全脚本随 API 发布，按次只读注入。单独修改前端、API 或评分业务代码无需升级运行环境。
- 修改评分镜像的基础镜像、运行依赖、OpenCode 版本或构建方式时，执行 `python3 -IB deploy/images/verifier_version.py`，核对在线和离线构建输入。按提示在 `extensions/evaluation/benchmarks/harbor/verifier-runtime.json` 末尾追加更高的 `v主.次.补丁` 和新指纹，再次执行校验。新增运行依赖时同步扩展指纹覆盖范围。禁止修改历史条目或覆盖已发布的镜像。
- 评分镜像版本独立于 Git 提交和平台版本。在线构建标签为 `<版本>-<架构>`，离线 UBI 镜像使用 `<版本>-ubi9-<架构>`。支持通过 `EVALUATION_HARBOR_VERIFIER_IMAGE` 指定可信镜像。拉取不得阻塞平台启动，离线包禁止自动拉取。

## 1. 分支与 PR 流程

当前仓库协作依赖两个固定 remote：

- **`origin`** —— 分支推送仓 `gyctl/agent-insight`，日常 feature branch push 目标。
- **`upstream`** —— 上游合并仓 `openeuler/agent-insight`，MR 默认目标分支 **`master`**。

> ⚠️ 第一次操作前仍须运行 `git remote -v` 核对实际配置；如果本地 remote 与上述约定不一致，以实际 URL 和用户确认结果为准。必须和用户确定是否需要拉取远端代码、目标仓库和目标分支后，再执行自动拉代码或自动提 MR。

**默认流程**：

1. 从 `upstream/master` 起新分支（或基于它 rebase）。
2. 推到 `origin` 的 `<feature-branch>`。
3. 提 PR（GitCode 称 MR），target = **`upstream` (`openeuler/agent-insight`) 的 `master`**。

**禁止**：

- 直接推 `upstream/master`。
- 未经用户授权执行 `push --force`、`reset --hard`、删分支等破坏性操作。

## 2. Commit 规范

使用 **Conventional Commits** 前缀：`feat:` / `fix:` / `refactor:` / `docs:` / `test:` / `chore:` / `perf:` / `style:`。

- subject 可中文；保持一行简述 + 可选 body。
- 一次 commit 聚焦一件事；不要把无关改动捎带进同一个 commit。
- **除非用户明确要求**，不要用 `--amend` / `--no-verify`。pre-commit 失败就修问题、重新 stage、新建 commit。

## 3. Commit + Push（gitcode 提示）

仓库托管在 **gitcode**，不是 GitHub —— **不要用** **`gh`**。

push 前先 `git remote -v` 确认 `origin` 仍指向 `gyctl/agent-insight`，然后 `git push -u origin <branch>`。输出里会有 MR 创建链接，连同建议的 PR 标题/描述转发给用户。

⚠️ GitCode MR 页面默认 target 可能仍是源仓的 `master`，创建时必须确认 base repository 为 `openeuler/agent-insight`、base branch 为 `master`。

## 9. 默认禁止 / 需要确认的操作

未经用户授权不要：

- 推送到任何远端、创建/合并 PR、关闭 issue。
- 修改 CI、`package.json` 的 scripts、除 `.env.example` 外的 `.env*`；`.env.example` 可随功能配置契约同步修改，但只允许提交通用变量名、说明以及空值或虚构示例，禁止写入真实密钥、内部域名、账号或其他部署敏感信息。
- 升级/降级依赖、删除依赖。
- 删除文件、目录、分支。
- 改 git config。
