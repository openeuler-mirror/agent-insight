# ucode 用户名直连安装设计

## 1. 背景

ucode 只传用户名，平台给出安装命令；命令里只有用户名，执行时由 `/api/ingest/setup` 换成 API Key 并返回脚本。

## 2. 结论

| 项 | 结论 |
|---|---|
| 接口 | `GET /api/ingest/setup?username=<用户名>&yes=1&frameworks=opencode` |
| 新增接口 | 无，扩展现有 setup |
| 调用方鉴权 | 不做（按需求） |
| 用户不存在 | 自动创建（organization 身份，无密码），用其 API Key 生成脚本 |
| 用户已存在且正常 | 用现有 API Key |
| 用户已存在但被禁用 | 403，不自动启用 |
| admin 类账号 | 409，拒绝 |
| 同时带 `key` | 以 `key` 为准，忽略 `username` |
| 数据库 | 不改表结构 |

## 3. 安装命令

### Linux

```bash
curl -sSf "http://insight.example:3000/api/ingest/setup?username=zhangsan&yes=1&frameworks=opencode" | bash
```

### Windows

```powershell
Invoke-Expression (Invoke-RestMethod -Uri "http://insight.example:3000/api/ingest/setup?username=zhangsan&yes=1&frameworks=opencode" -Headers @{'x-platform'='windows'})
```

平台判断沿用现有逻辑：`x-platform` 头优先，其次 `User-Agent`。

## 4. 处理流程

```text
ucode / 用户
    │   GET /api/ingest/setup?username=zhangsan&yes=1&frameworks=opencode
    ▼
/api/ingest/setup
    │   1. 有 key → 按现有逻辑校验
    │   2. 没有 key、也没有 username → 按现有逻辑（脚本运行时询问）
    │   3. 没有 key、有 username：
    │      - 规范化用户名：trim + 小写
    │      - admin 类账号 → 拒绝（409）
    │      - 非 standalone → 拒绝（503）
    │      - readWebAccount(username)：
    │          · 正常 → 用其 API Key
    │          · 已禁用 → 拒绝（403）
    │          · 不存在 → createWebAccount('organization', username)
    │   4. 用解析到的 API Key 生成脚本
    ▼
返回 bash / PowerShell 脚本
```

## 5. 账号解析

插入点在 [setup/route.ts](file:///d:/trae_pro/agent-insight-g/src/app/api/ingest/setup/route.ts#L2638) 读取 `key` 之后、校验 `key` 之前：

```ts
let apiKey = requestUrl.searchParams.get('key') || requestUrl.searchParams.get('apiKey') || '';
const usernameParam = requestUrl.searchParams.get('username') || '';

if (!apiKey && usernameParam) {
  const username = normalizeAccountUsername(usernameParam);

  if (isAdminUser(username)) {
    return json({ error: 'Admin account is not allowed' }, 409);
  }
  if (resolveLoginMode() !== 'standalone') {
    return json({ error: 'Account creation unavailable' }, 503);
  }

  let account = await readWebAccount(username);
  if (account?.disabledAt) return json({ error: 'Account disabled' }, 403);

  if (!account) {
    try {
      account = await createWebAccount('organization', username);
    } catch (error) {
      if (!isDuplicateUsernameError(error) && error?.status !== 409) throw error;
      account = await readWebAccount(username);
    }
  }
  if (!account) return json({ error: 'Account creation failed' }, 502);
  if (account.disabledAt) return json({ error: 'Account disabled' }, 403);

  apiKey = account.apiKey;
}
```

后续脚本生成逻辑不变，仍用 `apiKey` 参数。

## 6. 安全边界

- setup 变成「用户名换 API Key」的匿名入口：知道用户名就能拿 Key，不存在的用户名会建号。
- 建号发生在 GET 里，安装 URL 不要放到会被浏览器预取或扫描的位置。
- 拒绝 admin 类账号，避免管理员 Key 被取走。
- 被禁用账号不自动启用。
- 只在 standalone 登录模式下工作。
- 新账号没有密码，要登录 Web 端须由管理员重置密码。

## 7. 改动清单

| 文件 | 改动 |
|---|---|
| `src/app/api/ingest/setup/route.ts` | 增加 `username` 解析、账号查询/创建 |
| `test/setup-username-install.test.ts` | 新增测试 |
| `design/README.md` | 登记本需求 |

不改 `prisma/schema.prisma`、`src/lib/storage-core/web-accounts.ts`、安装页面和现有 OpenCode 安装逻辑。

## 8. 测试清单

1. 已存在用户：返回脚本，脚本里是该用户的 API Key。
2. 新用户：自动建号（无密码），脚本里是新账号的 API Key。
3. 已禁用用户：403。
4. admin 用户名：409。
5. 非 standalone 模式：503。
6. 同时传 `key` 和 `username`：使用 `key`。
7. 两者都不传：行为与改动前一致。
8. Windows：返回 PowerShell 脚本。
9. 并发建号：不报 500。

## 9. 不做的事

- 不新增 `install-command` 接口。
- 不发初始密码。
- 不新增数据库字段。
- 不新增 `ucode` 框架。
- 不做调用方鉴权。
- 不做限流和审计。
