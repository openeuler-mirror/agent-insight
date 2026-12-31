# Interface: ProjectMembershipService

回答项目内谁可以执行哪些操作，并列出项目成员。

## Remarks

权限范围：调用限定在部署所属的项目内；属于其他项目或工作空间的上下文永远不会被允许。
跨请求状态：角色来自部署的本地账号；管理员账号拥有 `admin` 角色，其余账号拥有 `member` 角色。
调用方：`apps/server/src/controllers/project-auth/access.ts`。

## Methods

### checkAccess()

```ts
checkAccess(context, input): Promise<{
  allowed: boolean;
}>;
```

检查调用方是否可以在项目内执行某个操作。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### input

要检查的操作，以及它所针对的项目 id。

###### action

`string`

###### resourceId

`string`

#### Returns

`Promise`\<\{
  `allowed`: `boolean`;
\}\>

是否允许该操作；未知的操作或其他项目永远不会被允许。

#### Remarks

操作：`project:read` 对所有成员开放；`project:manage` 和 `members:list` 只对管理员开放。
REST 对应接口：`POST /v1/projects/{projectId}/access/access-checks`。

#### Example

```ts
import type { ProjectMembershipService } from './project-membership-service';
import type { WorkspaceContext } from '../../foundation/common/context/call-context';

declare const service: ProjectMembershipService;
declare const context: WorkspaceContext;

const check = await service.checkAccess(context, { action: 'project:read', resourceId: context.projectId });
console.log(check.allowed);
```

### listMembers()

```ts
listMembers(context, query): Promise<{
  items: object[];
  nextCursor?: string;
}>;
```

列出项目成员。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### query

页大小和上一页的游标；REST 入口缺省为每页 50 个成员。

###### cursor?

`string`

###### limit

`number`

#### Returns

`Promise`\<\{
  `items`: `object`[];
  `nextCursor?`: `string`;
\}\>

按用户名排序的一页成员；后面还有成员时附带下一页的游标。

#### Throws

PROJECT_MEMBERS_FORBIDDEN - 调用方不是项目管理员。

PROJECT_MEMBERS_CURSOR_INVALID - `cursor` 格式不合法。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/access/members`。
