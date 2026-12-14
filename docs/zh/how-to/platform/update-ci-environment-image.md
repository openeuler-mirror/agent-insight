---
title: "更新 PR 流水线环境镜像"
description: "为 IAM 用户授权，并在华为云 SWR 发布和验证 Agent Insight PR 流水线的新环境镜像。"
keywords: ["Agent Insight", "AtomGit", "SWR", "IAM", "PR 门禁"]
changefreq: monthly
---

# 更新 PR 流水线环境镜像

本指南供维护 `openeuler/agent-insight` 流水线的同事使用。IAM 用户先把新镜像推到 SWR，再通过 PR 切换流水线的固定标签。通常在 Node、Playwright、OpenCode 等工具链变化时重建。依赖锁文件更新后也可重建，以便各 Job 继续复用镜像中的预装依赖。当前 PR 工作流在锁文件不匹配时会在隔离目录重新安装。Prisma schema 单独变化时，Job 会用检出的 schema 生成 Client。[核心 E2E 指南](https://atomgit.com/openeuler/agent-insight/blob/master/test/e2e/README.md)

| 项目 | 值 |
| --- | --- |
| SWR 区域 | 华北-北京四（`cn-north-4`） |
| 镜像仓库 | `swr.cn-north-4.myhuaweicloud.com/agent-insight/agent-insight-e2e` |
| Runner 架构 | `linux/amd64` |
| 构建文件 | `test/e2e/control/Dockerfile`，构建上下文为仓库根目录 |
| 流水线 | `PR Build UT E2E`，文件为 `.atomgit/workflows/pr-e2e.yml` |

## 1. 管理员给 IAM 用户授权

1. 确认同事使用的是镜像所属华为云账号下的 IAM 用户。由对目标镜像有「管理」权限的用户操作。
2. 在华为云控制台顶部选择 **华北-北京四**，打开 **SWR → 我的镜像 → 自有镜像**，搜索 `agent-insight-e2e`。
3. 点击蓝色镜像名称进入详情。打开顶部 **权限管理 → 添加授权**，选择同事的 IAM 用户，授予这个镜像的 **编辑** 权限。
4. 确认同事能访问 SWR 控制台并生成客户端登录指令。若客户端登录提示没有编程访问权限，由 IAM 管理员检查该用户的访问方式。

镜像级「编辑」权限可用 Docker 客户端推送新标签。「读取」只允许下载。「编辑」权限也不包含给其他人授权。另一个独立华为云账号通过镜像共享只能下载。 [镜像授权管理](https://support.huaweicloud.com/usermanual-swr/swr_01_0015.html) · [跨账号共享](https://support.huaweicloud.com/usermanual-swr/swr_01_0026.html) · [客户端登录故障说明](https://support.huaweicloud.com/intl/zh-cn/swr_faq/swr_faq_0016.html)

## 2. 构建并检查候选镜像

在要验证的提交上构建。常规刷新从最新 `upstream/master` 起分支。若某个 PR 会更新依赖或工具链，就从包含这些改动的提交构建。确认构建所需文件都已提交，记录源码提交 SHA，并从干净的工作区执行。Docker 和 Buildx 需要可用，builder 要支持 `linux/amd64`。

```bash
docker buildx inspect --bootstrap
git status --short
git rev-parse HEAD

CI_IMAGE_REPO=swr.cn-north-4.myhuaweicloud.com/agent-insight/agent-insight-e2e
CI_IMAGE_TAG="amd64-$(date +%Y%m%d-%H%M%S)-$(git rev-parse --short HEAD)"
CI_IMAGE="${CI_IMAGE_REPO}:${CI_IMAGE_TAG}"

docker buildx build \
  --platform linux/amd64 \
  --file test/e2e/control/Dockerfile \
  --build-arg BASE_IMAGE=node:24-bookworm-slim \
  --build-arg DEBIAN_MIRROR=https://repo.huaweicloud.com \
  --build-arg RUNTIME_UID=0 \
  --provenance=false --sbom=false \
  --output type=docker,oci-mediatypes=false \
  --tag "$CI_IMAGE" .
```

如果这次变更就是升级基础镜像，使用本次 PR 选定的 `BASE_IMAGE`。每次发布使用新标签，旧标签保留供回退。构建沿用 `test/e2e/control/Dockerfile.dockerignore` 的文件白名单，公开镜像中只放构建所需的依赖清单、Prisma schema 和工具链。镜像从按摘要固定的官方镜像复制 ClickHouse，构建时将二进制版本与 `scripts/clickhouse-server-release.json` 比对。升级 ClickHouse 时需同步更新 Dockerfile 中的官方镜像标签和摘要。这里导出 Docker 格式以匹配 SWR 基础版。 [Docker 导出格式](https://docs.docker.com/build/exporters/oci-docker/) · [SWR 推送限制](https://support.huaweicloud.com/usermanual-swr/swr_01_0011.html)

在同一个终端，从同一源码目录执行以下检查。命令会比对镜像中的两份锁文件并启动一次离线 Chromium，同时核对镜像架构、运行用户及 CI 用到的工具。

```bash
docker run --rm -i --platform linux/amd64 --network none --shm-size=256m \
  --mount "type=bind,src=$PWD,dst=/checkout,readonly" "$CI_IMAGE" sh -eu <<'SH'
test "$(node -p 'process.platform + "/" + process.arch')" = linux/x64
test "$(id -u)" = 0
cmp /checkout/package-lock.json /opt/dependencies/package-lock.json
cmp /checkout/test/e2e/package-lock.json /opt/e2e/package-lock.json
node --version
ps -eo pid=,ppid= >/dev/null
pwsh -NoProfile -NonInteractive -Command '$PSVersionTable.PSVersion.ToString()'
/opt/e2e-python/bin/python -c 'import yaml, pydantic'
clickhouse_version="$(node -p 'require("/checkout/scripts/clickhouse-server-release.json").version')"
"$E2E_CLICKHOUSE_BINARY" --version | rg -F "version $clickhouse_version "
/opt/opencode-v2/node_modules/@opencode/cli-linux-x64/bin/opencode --version
cd /opt/e2e
node <<'NODE'
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
async function checkBrowser() {
  const browser = await chromium.launch({ channel: 'chromium', headless: true });
  try {
    const page = await browser.newPage();
    await page.goto('data:text/html,<title>Agent Insight CI</title>');
    assert.equal(await page.title(), 'Agent Insight CI');
    console.log('Chromium:', browser.version());
  } finally {
    await browser.close();
  }
}
checkBrowser().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
NODE
SH
```

## 3. 推送新标签并读取远端摘要

用自己的 IAM 用户登录 **华北-北京四 → SWR → 总览 → 登录指令**，生成临时 Docker 登录指令，在自己的终端执行。登录地址应为 `swr.cn-north-4.myhuaweicloud.com`。临时指令含凭据，保留在自己的终端操作。 [华为云 Docker 登录与推送步骤](https://support.huaweicloud.com/usermanual-swr/swr_01_0011.html)

推送前在镜像详情的「镜像版本」确认新标签未被占用。推送后读取远端镜像，记录 `sha256` 摘要，确认最后一条命令输出 `linux/amd64`。

```bash
docker push "$CI_IMAGE"
docker buildx imagetools inspect "$CI_IMAGE"
docker buildx imagetools inspect "$CI_IMAGE" --format '{{.Image.OS}}/{{.Image.Architecture}}'
```

社区 Runner 处理 fork PR 时也会拉取这套公开镜像。提交 PR 前，在没有 SWR 登录凭据的环境中对新标签再运行一次 `docker buildx imagetools inspect`，确认读到的摘要与上一步一致。 [核心 E2E 指南](https://atomgit.com/openeuler/agent-insight/blob/master/test/e2e/README.md)

## 4. 切换流水线并验证

1. 在 `.atomgit/workflows/pr-e2e.yml` 中将这套镜像的所有 `container.image` 引用换成新标签。当前共 8 处，分别用于生产编译、UT、001～005 和汇总与门禁。用 `git diff -- .atomgit/workflows/pr-e2e.yml` 核对引用一致。 [流水线配置](https://atomgit.com/openeuler/agent-insight/blob/master/.atomgit/workflows/pr-e2e.yml)
2. 把分支推到自己的 fork，向 `openeuler/agent-insight:master` 提 PR。PR 描述写明源码 SHA、新旧标签、新镜像摘要和发布前检查结果。
3. 到 **PR → 检查（Checks）→ PR Build UT E2E** 打开这次运行。查看各 Job 的镜像拉取及准备步骤，核对正在测试的提交。若本次目的是把新锁文件预装进镜像，在生产编译、UT 和五例 E2E 的准备日志里确认两份锁文件的依赖来源都为 `image`。确认生产编译、UT、001～005 和汇总通过，再查看 `pr-e2e` 制品中的报告。 [AtomGit 查看流水线结果](https://docs.atomgit.com/docs/help/home/org_project/pipeline/running-pipelines/view-run-results/)
4. PR 合入后，默认分支开始引用新标签。需要回退时，通过 PR 把以上引用统一切回上一个已验证标签，再跑门禁。

## 常见问题

| 现象 | 怎么处理 |
| --- | --- |
| 自有镜像只显示 SWE-bench、ZSoft 镜像 | 查看控制台顶部区域，切到华北-北京四，再搜索 `agent-insight-e2e`。 |
| 看得到镜像，找不到「权限管理」或「添加授权」 | 先点击镜像名称进入详情，在顶部找「权限管理」页签。若仍缺少入口，请该镜像的管理员为需要发布的 IAM 用户添加镜像级「编辑」权限。 |
| `docker login` 成功，但 `docker push` 被拒绝 | 确认临时登录指令来自北京四、登录身份是已授权的 IAM 用户、镜像路径正确，并请管理员核对其推送权限。 |
| 发布后准备日志仍显示 `npm-ci` | 核对工作流的 8 处镜像引用，以及构建提交和 PR 检出提交的两份锁文件是否一致。若锁文件发生变化，用包含新锁文件的源码重建。 |
