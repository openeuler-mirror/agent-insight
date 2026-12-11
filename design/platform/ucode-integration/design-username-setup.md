# ucode 用户名直连安装

## 1. 背景

ucode 只传用户名，平台据此签发采集 Key 并直接下发安装脚本，不要求调用方持有登录会话。

## 2. 结论

| 项 | 结论 |
|---|---|
| 接口 | `GET /v1/platform/installers/{standard\|auto}?platform=<平台>&frameworks=<框架>&username=<用户名>` |
| 新增接口 | 无，复用安装器下载入口 |
| 调用方鉴权 | 不做（按需求） |
| 账号不存在 | 自动创建，无密码，仅供采集 |
| 账号已存在 | 复用该账号 |
| 账号被禁用 | 403，不自动启用 |
| 管理员账号 | 409 |
| 同时带 Bearer | 以 Bearer 为准，忽略 `username` |
| 采集 Key | 账号级 `aic1_` Key，平台签名，不落库 |
| 非独立账号模式 | 503 |
| 数据模型 | 不变 |

## 3. 安装命令

### Linux / macOS

```bash
curl -fsS "http://insight.example:8080/v1/platform/installers/standard?platform=linux&frameworks=opencode&username=zhangsan" | bash
```

### Windows

```powershell
Invoke-Expression (Invoke-RestMethod -Uri "http://insight.example:8080/v1/platform/installers/standard?platform=windows&frameworks=opencode&username=zhangsan")
```

平台由 `platform` 参数决定，不再根据 `User-Agent` 猜测。`auto` 安装器在终端里选择框架。

## 4. 处理流程

```text
ucode / 用户
    │   GET .../installers/standard?platform=linux&frameworks=opencode&username=zhangsan
    ▼
client-install-download 控制器
    │   1. 带 Bearer → 按现有逻辑校验并忽略 username
    │   2. 无 Bearer、有 username：
    │      - 非 standard / auto → 400
    │      - 本地账号未启用 → 503
    │      - 规范化用户名（trim + 小写）
    │      - 管理员账号 → 409
    │      - 不存在 → 建号（无密码）
    │      - 已禁用 → 403
    │      - 为账号签发采集 Key
    │   3. 用该 Key 生成安装脚本
    ▼
返回 bash / PowerShell 脚本
```

## 5. 代码落点

| 位置 | 改动 |
|---|---|
| [client-install-download.ts](../../../apps/server/src/controllers/client-install-download.ts) | `username` 分支、账号策略与错误码 |
| [integration-account-service.ts](../../../packages/core/project-auth/interfaces/integration-account-service.ts) | 账号解析接口 |
| [postgres-account-sessions.ts](../../../packages/core/project-auth/adapters/credentials/postgres-account-sessions.ts) | `integration.resolve` 查号/建号；采集 Key 查找放行未设密码账号 |
| [http.ts](../../../apps/server/src/bootstrap/http.ts) | 装配账号解析服务 |

旧单体 `/api/ingest/setup` 不迁移。

## 6. 安全边界

- 安装入口按用户名换 Key：知道用户名即可拿到该账号的采集 Key，不存在的用户名会建号。入口是 GET，不要放在会被浏览器预取或安全扫描的位置。
- 拒绝管理员账号，避免管理员 Key 被取走。
- 被禁用账号不自动启用。
- 只在独立账号模式（`PLATFORM_LOCAL_ACCOUNT=1`）生效。
- 新账号没有密码，登录 Web 端需管理员重置密码；重置前只能上报和查看自己的 Trace。
- 只放行 `standard` 和 `auto`，不开放设备常驻客户端等其它安装器。

## 7. 测试清单

[client-install-username.test.ts](../../../test/UT/apps/server/foundation/client-install-username.test.ts) 覆盖：

1. 新用户名建号并返回带该账号采集 Key 的脚本，Key 可校验且重复请求稳定。
2. Windows 平台返回 PowerShell 脚本。
3. 禁用账号 403、管理员账号 409。
4. 非独立账号模式 503。
5. 同时带 Bearer 时以 Bearer 为准。
6. 非 `standard` / `auto` 安装器 400，非法用户名 400，缺少平台参数 400。

## 8. 不做的事

- 不迁移旧 `/api/ingest/setup`，不新增独立 `install-command` 接口。
- 不发初始密码，不新增数据库字段。
- 不做调用方鉴权、限流和审计。
