# Interface: AccessService

校验请求凭据，并对外提供已认证上下文的身份。

## Remarks

权限范围：一个部署只服务一个项目；`projectId` 与部署所属的项目不一致时，以 `PROJECT_FORBIDDEN` 拒绝。
调用方：`apps/server/src/http/shared/project-request.ts`，由它派生出所有控制器的鉴权函数。

## Methods

### authenticate()

```ts
authenticate(input): Promise<WorkspaceContext>;
```

校验凭据并返回其项目的调用上下文。

#### Parameters

##### input

请求的凭据、请求所针对的项目，以及请求 id。

###### credential

`string` \| `undefined`

###### projectId

`string`

###### requestId

`string`

#### Returns

`Promise`\<`WorkspaceContext`\>

调用方的调用上下文；`workspaceId` 等于 `projectId`。

#### Throws

AUTH_REQUIRED - 凭据缺失、格式不合法、已过期，或属于已停用的账号。

PROJECT_FORBIDDEN - 请求所针对的项目与部署所属的项目不一致。

#### Remarks

凭据：本地账号会话、mock 账号会话、外部身份会话或部署的引导令牌，以 Bearer 令牌或会话 Cookie 的形式携带。个人采集密钥改由 `AccountScopedKeys` 校验。
REST 对应接口：所有项目路由都经过它；`GET /v1/projects/{projectId}/access/identity` 返回得到的身份。

#### Example

```ts
import type { AccessService } from './access-service';

declare const service: AccessService;
declare const credential: string | undefined;

const context = await service.authenticate({ credential, projectId: 'default', requestId: 'request-1' });
console.log(context.principalId);
```

### getIdentity()

```ts
getIdentity(context): ProjectIdentity;
```

返回已认证上下文的身份。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

#### Returns

[`ProjectIdentity`](../type-aliases/ProjectIdentity.md)

调用方的身份，不含请求 id。
