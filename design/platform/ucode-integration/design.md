# ucode 一键接入接口设计

> 本方案为两步调用；直接用用户名安装见 [design-username-setup.md](design-username-setup.md)。

## 1. 背景

ucode 是客户基于 OpenCode 魔改的客户端。ucode 只传用户名，平台返回安装命令；命令执行后自动安装 OpenCode 插件并上报 Trace。

## 2. 结论

| 项 | 结论 |
|---|---|
| 接口 | `POST /api/integrations/ucode/install-command` |
| 调用方鉴权 | 不做（按需求） |
| 用户不存在 | 自动创建，无密码，只发 API Key |
| 用户已存在且正常 | 直接返回其安装命令 |
| 用户已存在但被禁用 | 拒绝，不自动启用 |
| admin 类账号 | 拒绝 |
| 安装框架 | 复用 `opencode`，不改现有安装脚本 |
| 数据库 | 不改表结构 |

## 3. 建号方式

用 `createWebAccount('organization', username)`：

- 不需要管理员 Key，Core 允许 organization 无密码建号（见 `services/storage/web_accounts.py` 的 `authorize`）。
- 建出的账号只有 API Key、没有密码。
- 用户需要登录 Web 端时，由管理员在「配置 → 用户管理」重置密码，首次登录强制改密。

不用 `admin` 身份建号：需要至少一个可用管理员账号，且会多发一个用不到的初始密码。

## 4. 接口定义

### 请求

```http
POST /api/integrations/ucode/install-command
Content-Type: application/json

{
  "username": "zhangsan",
  "platform": "unix"
}
```

`platform` 可选：`unix`（默认）/ `windows`。

### 成功响应

```json
{
  "username": "zhangsan",
  "host": "http://insight.example:3000",
  "framework": "opencode",
  "created": true,
  "command": "curl -sSf \"http://insight.example:3000/api/ingest/setup?key=api_xxx&yes=1&frameworks=opencode\" | bash",
  "windowsCommand": "Invoke-Expression (Invoke-RestMethod -Uri \"http://insight.example:3000/api/ingest/setup?key=api_xxx&yes=1&frameworks=opencode\" -Headers @{'x-platform'='windows'})"
}
```

- `created = true`：本次新建了用户，无密码。
- `created = false`：用户原本就存在。
- 响应含 API Key，ucode 不要整个写日志。

### 失败响应

| 情况 | HTTP | 返回 |
|---|---|---|
| 用户名是 admin 类账号 | 409 | `{ "error": "Admin account is not allowed" }` |
| 用户已存在但被禁用 | 403 | `{ "error": "Account disabled" }` |
| 非 standalone 登录模式 | 503 | `{ "error": "Account creation unavailable" }` |
| 创建时并发冲突 | — | 重读用户，按已存在处理 |

## 5. 处理流程

```text
ucode 客户端
    │   POST /api/integrations/ucode/install-command
    │   { "username": "zhangsan", "platform": "unix" }
    ▼
平台（无调用方鉴权）
    │   1. 规范化用户名：trim + 小写
    │   2. 如果是 admin 类账号 → 拒绝（409）
    │   3. 非 standalone 登录模式 → 拒绝（503）
    │   4. 查平台用户：
    │      - 已存在且正常 → 取出现有 API Key
    │      - 已存在但被禁用 → 拒绝（403），不自动启用
    │      - 不存在 → 用 organization 身份自动创建（无密码）
    │   5. 拼安装命令
    ▼
返回 command / windowsCommand
```

## 6. 自动创建

1. 调 `createWebAccount('organization', username)`，不传密码。
2. 成功则直接用返回的账号（含 API Key）。
3. 抛 409（并发下已被创建）时重新 `readWebAccount`，按已存在处理。
4. 新账号 `mustChangePassword = false`、没有密码。

### 伪代码

```ts
const normalized = normalizeAccountUsername(body.username);

if (isAdminUser(normalized)) {
  return json({ error: 'Admin account is not allowed' }, 409);
}

if (resolveLoginMode() !== 'standalone') {
  return json({ error: 'Account creation unavailable' }, 503);
}

let account = await readWebAccount(normalized);
let created = false;

if (account) {
  if (account.disabledAt) return json({ error: 'Account disabled' }, 403);
} else {
  try {
    account = await createWebAccount('organization', normalized);
    created = true;
  } catch (error) {
    if (!isDuplicateUsernameError(error) && error?.status !== 409) throw error;
    account = await readWebAccount(normalized);
    if (!account) return json({ error: 'Account creation failed' }, 502);
    if (account.disabledAt) return json({ error: 'Account disabled' }, 403);
  }
}

const base = publicBaseUrl(request);
const setupUrl = `${base}/api/ingest/setup?key=${encodeURIComponent(account.apiKey)}&yes=1&frameworks=opencode`;

return json({
  username: normalized,
  host: base,
  framework: 'opencode',
  created,
  command: `curl -sSf "${setupUrl}" | bash`,
  windowsCommand: `Invoke-Expression (Invoke-RestMethod -Uri "${setupUrl}" -Headers @{'x-platform'='windows'})`,
});
```

## 7. 平台地址

优先用 `AGENT_INSIGHT_PUBLIC_URL`。没配时按请求头推导：

1. `x-forwarded-proto` / `x-forwarded-host`；
2. 否则用 `Host` 和 `request.url` 的协议；
3. `0.0.0.0`、`::` 替换成 `127.0.0.1`。

## 8. 安装命令

```text
/api/ingest/setup?key=<该用户 API Key>&yes=1&frameworks=opencode
```

`yes=1` 跳过框架选择；`frameworks=opencode` 直接复用现有插件安装逻辑，不新增 `ucode` 框架。

## 9. 安全边界

不做调用方鉴权，因此：

- 知道已存在用户名就能拿到该用户的 API Key；
- 不认识用户名会被自动建号并拿到 Key。

保留的限制：

1. 拒绝 admin 类账号，避免管理员 Key 被取走。
2. 只允许内网访问。
3. 不记录 Key，命令按敏感数据处理。
4. 被禁用用户不自动启用。
5. 只在 standalone 登录模式下工作。
6. 新账号没有密码，要登录 Web 端须由管理员重置密码。

## 10. 改动清单

| 文件 | 改动 |
|---|---|
| `src/app/api/integrations/ucode/install-command/route.ts` | 新增接口 |
| `design/README.md` | 登记本需求 |
| `test/ucode-install-command.test.ts` | 新增测试 |

不改 `prisma/schema.prisma`、`src/lib/storage-core/web-accounts.ts`、`/api/ingest/setup`、安装页面和现有 OpenCode 安装逻辑。

## 11. 测试清单

1. 新用户：`created = true`，有可执行命令，无密码。
2. 已存在用户：`created = false`。
3. 已禁用用户：403。
4. admin 用户名：409。
5. 非 standalone 模式：503。
6. 并发创建同一用户名：不报 500，最多一个 `created = true`。
7. 命令能被 `/api/ingest/setup` 正常接收并生成脚本。
8. 新账号无密码；管理员重置后可登录并改密。

## 12. 不做的事

- 不做 ticket / 短期令牌。
- 不新增 `ucode` 框架。
- 不新增数据库字段。
- 不做调用方鉴权。
- 不发初始密码。
- 不做限流和审计。
