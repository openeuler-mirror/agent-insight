# Interface: SkillOptimizationService

以候选的形式提出对 Skill 的改动，验证它们，并发布通过验证的候选。

## Remarks

权限范围：候选属于调用方和某一个 Skill 版本；其他调用方或其他 Skill 的候选会被报告为不存在。
跨请求状态：候选从 `pending_retest` 出发，经过复测或人工确认，进入 `published` 或 `abandoned`；可选方法只在服务端接入实验优化时才存在。
调用方：`apps/server/src/controllers/optimization/skill-optimization.ts`。

## Methods

### abandonCandidate()

```ts
abandonCandidate(
   context, 
   name, 
   id
): Promise<SkillCandidate>;
```

放弃候选。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### name

`string`

候选所属的 Skill 名称。

##### id

`string`

候选 id。

#### Returns

`Promise`\<[`SkillCandidate`](SkillCandidate.md)\>

状态为 `abandoned` 的候选。

#### Throws

OPTIMIZATION_RESOURCE_NOT_FOUND - 该 Skill 名下没有这个 id 的候选。

OPTIMIZATION_CANDIDATE_STATE_CONFLICT - 候选已经发布。

#### Remarks

幂等：再次放弃候选会原样返回该候选。
REST 对应接口：`POST /v1/projects/{projectId}/optimization/skill-workbench/skills/{name}/optimizations/{id}/abandon`。

### confirmManualVerification()?

```ts
confirmManualVerification?(
   context, 
   name, 
   id
): Promise<SkillCandidate>;
```

以人工确认代替复测来确认候选。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### name

`string`

候选所属的 Skill 名称。

##### id

`string`

候选 id。

#### Returns

`Promise`\<[`SkillCandidate`](SkillCandidate.md)\>

状态为 `manual_verified` 的候选。

#### Throws

OPTIMIZATION_INVALID_REQUEST - 候选的文件不是合法的 Skill。

OPTIMIZATION_RESOURCE_NOT_FOUND - 该 Skill 名下没有这个 id 的候选。

OPTIMIZATION_CANDIDATE_STATE_CONFLICT - 候选不允许人工确认，或在检查期间发生了变化。

#### Remarks

幂等：已经人工确认过的候选会原样返回。
REST 对应接口：`POST /v1/projects/{projectId}/optimization/skill-workbench/skills/{name}/optimizations/{id}/confirm-manual`。

### downloadCandidate()

```ts
downloadCandidate(
   context, 
   name, 
   version, 
   id
): Promise<Uint8Array<ArrayBufferLike>>;
```

下载候选的文件。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### name

`string`

候选所属的 Skill 名称。

##### version

`number`

候选所基于的版本。

##### id

`string`

候选 id。

#### Returns

`Promise`\<`Uint8Array`\<`ArrayBufferLike`\>\>

候选的文件，打包为未压缩的 ZIP 压缩包，不含目录项。

#### Throws

OPTIMIZATION_RESOURCE_NOT_FOUND - 候选不存在、已关闭，或不是基于给定的版本。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/optimization/skill-workbench/skills/{name}/optimizations?version={version}&downloadCandidate={id}`。

### listCandidates()

```ts
listCandidates(
   context, 
   name, 
   version, 
   diagnosisId?
): Promise<SkillCandidate[]>;
```

列出某个 Skill 版本的候选。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### name

`string`

Skill 名称。

##### version

`number`

候选所基于的版本。

##### diagnosisId?

`string`

只列出源自该诊断的候选；缺省时为全部候选。

#### Returns

`Promise`\<[`SkillCandidate`](SkillCandidate.md)[]\>

按创建时间降序排列的候选；最多 200 个。

#### Throws

OPTIMIZATION_RESOURCE_NOT_FOUND - 该 Skill 版本不存在。

#### Remarks

REST 对应接口：`GET /v1/projects/{projectId}/optimization/skill-workbench/skills/{name}/optimizations?version={version}&diagnosisId={diagnosisId}`。

### listDiagnosisPoints()?

```ts
listDiagnosisPoints?(
   context, 
   name, 
   version, 
   cursor?
): Promise<{
  nextCursor?: string;
  points: SourceFinding[];
}>;
```

列出以往诊断中可用于优化的发现。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### name

`string`

Skill 名称。

##### version

`number`

发现必须指向的版本。

##### cursor?

`string`

上一页的游标。

#### Returns

`Promise`\<\{
  `nextCursor?`: `string`;
  `points`: [`SourceFinding`](SourceFinding.md)[];
\}\>

一页发现；某一页可能为空但仍然给出 `nextCursor`。

#### Throws

OPTIMIZATION_RESOURCE_NOT_FOUND - 该 Skill 版本不存在。

#### Remarks

错误：诊断模块的错误码原样透传，例如游标格式不合法时。
REST 对应接口：`GET /v1/projects/{projectId}/optimization/skill-workbench/skills/{name}/optimizations?diagnosisPoints=true&version={version}&cursor={cursor}`。

### listTeamPlans()?

```ts
listTeamPlans?(context, diagnosisId): Promise<TeamOptimizationPlan[]>;
```

列出从某一个诊断发起的团队优化计划。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份和项目范围。

##### diagnosisId

`string`

计划所源自的诊断。

#### Returns

`Promise`\<[`TeamOptimizationPlan`](TeamOptimizationPlan.md)[]\>

该诊断下每一项都指向某个发现的计划。

#### Remarks

仅在服务端装配了优化会话记录时可用。
调用方：`apps/server/src/controllers/optimization/skill-optimization.ts`。
REST 对应接口：`GET /v1/projects/{projectId}/optimization/team-plans?diagnosisId={diagnosisId}`。

### proposeFromDiagnosis()

```ts
proposeFromDiagnosis(
   context, 
   diagnosisId, 
   asset, 
   key, 
   selection?
): Promise<{
  id: string;
}>;
```

根据诊断的发现创建候选。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### diagnosisId

`string`

诊断 id。

##### asset

[`SkillReference`](SkillReference.md)

要改进的 Skill 版本；`id`、`revision` 和 `digest` 必须与已存储的版本一致。

##### key

`string`

幂等键；同一个键配合相同的输入返回先前的候选。

##### selection?

[`DiagnosisFindingSelection`](DiagnosisFindingSelection.md)

要使用的诊断发现；缺省时使用全部发现。

#### Returns

`Promise`\<\{
  `id`: `string`;
\}\>

新候选的 id；其状态为 `pending_retest`。

#### Throws

OPTIMIZATION_INVALID_REQUEST - `selection` 格式不合法。

OPTIMIZATION_RESOURCE_NOT_FOUND - Skill 版本或诊断不存在。

OPTIMIZATION_STATE_CONFLICT - `asset` 的摘要与已存储的版本不一致。

OPTIMIZATION_CANDIDATE_STATE_CONFLICT - 诊断没有任何发现、草稿与基线相同、选中的发现与 Skill 版本不匹配，或该键被用于另一个输入。

OPTIMIZATION_CANDIDATE_OUTPUT_INVALID - 模型没有返回合法的 Skill 草稿。

#### Remarks

错误：评测、诊断和模型模块的错误码原样透传。
REST 对应接口：`POST /v1/projects/{projectId}/optimization/candidates`。

#### Example

```ts
import type { SkillOptimizationService, SkillReference } from './skill-optimization-service';
import type { CallContext } from '../../foundation/common/context/call-context';

declare const service: SkillOptimizationService;
declare const context: CallContext;
declare const asset: SkillReference;

const candidate = await service.proposeFromDiagnosis(context, 'diagnosis-1', asset, 'proposal-1');
console.log(candidate.id);
```

### proposeFromExperiments()?

```ts
proposeFromExperiments?(
   context, 
   asset, 
   points, 
   constraints, 
   key, 
   verificationMode?
): Promise<{
  id: string;
}>;
```

根据实验的发现创建候选。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### asset

[`SkillReference`](SkillReference.md)

要改进的 Skill 版本；`id`、`revision` 和 `digest` 必须与已存储的版本一致。

##### points

[`SourcePointRef`](../type-aliases/SourcePointRef.md)[]

要处理的发现；1 到 30 项。

##### constraints

`string` \| `undefined`

改动必须遵守的要求。

##### key

`string`

幂等键；同一个键配合相同的输入返回先前的候选。

##### verificationMode?

`"platform"` \| `"manual"`

`manual` 或 `platform`；缺省时由发现推导。

#### Returns

`Promise`\<\{
  `id`: `string`;
\}\>

新候选的 id；其状态为 `pending_retest`。

#### Throws

OPTIMIZATION_INVALID_REQUEST - `points` 为空、超过 30 项，或含有格式不合法的引用。

OPTIMIZATION_RESOURCE_NOT_FOUND - 该 Skill 版本不存在。

OPTIMIZATION_STATE_CONFLICT - `asset` 的摘要与已存储的版本不一致。

OPTIMIZATION_SOURCE_CHANGED - 该键被用于另一个输入，或某个发现不再指向该 Skill 版本。

OPTIMIZATION_VERIFICATION_BLOCKED - 草稿存在阻断性问题、缺少被引用的文件，或与基线相同。

#### Remarks

错误：评测模块和模型模块的错误码原样透传。
REST 对应接口：`POST /v1/projects/{projectId}/optimization/candidates`。

### publishCandidate()

```ts
publishCandidate(
   context, 
   name, 
   id
): Promise<SkillPublication>;
```

把通过验证的候选发布为 Skill 的新版本。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### name

`string`

候选所属的 Skill 名称。

##### id

`string`

候选 id。

#### Returns

`Promise`\<[`SkillPublication`](SkillPublication.md)\>

Skill 及被创建的版本；该版本不会被激活。

#### Throws

OPTIMIZATION_RESOURCE_NOT_FOUND - 候选或 Skill 版本不存在。

OPTIMIZATION_STATE_CONFLICT - 候选所基于的版本发生了变化。

OPTIMIZATION_CANDIDATE_STATE_CONFLICT - 候选未通过验证、已被放弃，或在发布前发生了变化。

#### Remarks

幂等：已经发布的候选返回先前的结果。
REST 对应接口：`POST /v1/projects/{projectId}/optimization/skill-workbench/skills/{name}/optimizations/{id}/publish`。

### retestCandidate()

```ts
retestCandidate(
   context, 
   name, 
   id
): Promise<CandidateRetest>;
```

参照来源实验复测候选；没有来源实验时通过静态检查复测。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### name

`string`

候选所属的 Skill 名称。

##### id

`string`

候选 id。

#### Returns

`Promise`\<[`CandidateRetest`](CandidateRetest.md)\>

两个版本的得分，以及候选是否通过。

#### Throws

OPTIMIZATION_RESOURCE_NOT_FOUND - 该 Skill 名下没有这个 id 的候选。

OPTIMIZATION_CANDIDATE_STATE_CONFLICT - 候选带有实验工作流、已有复测正在运行、候选已关闭、没有可复测的来源，或在复测期间发生了变化。

#### Remarks

取消：每个测试用例开始前检查 `context.signal`；已经开始的执行不会被取消。
REST 对应接口：`POST /v1/projects/{projectId}/optimization/skill-workbench/skills/{name}/optimizations/{id}/retest`。

### retestWithPlan()

```ts
retestWithPlan(
   context, 
   candidateId, 
   plan, 
   key
): Promise<{
  id: string;
}>;
```

按给定的计划为候选安排一次复测。

#### Parameters

##### context

`CallContext`

调用上下文；携带调用方身份、项目范围，以及可选的中止信号。

##### candidateId

`string`

候选 id。

##### plan

[`SkillRetestPlan`](../type-aliases/SkillRetestPlan.md)

复测使用的数据集、评估器和模式。

##### key

`string`

幂等键；同一个键配合相同的计划返回先前的任务。

#### Returns

`Promise`\<\{
  `id`: `string`;
\}\>

后台任务的 id。

#### Throws

OPTIMIZATION_RESOURCE_NOT_FOUND - 候选不存在。

OPTIMIZATION_CANDIDATE_STATE_CONFLICT - 候选带有实验工作流、已关闭、有正在运行的任务，或在入队前发生了变化。

#### Remarks

错误：评测模块的错误码原样透传，例如缺少证据，或该键被用于另一个计划时。
REST 对应接口：`POST /v1/projects/{projectId}/optimization/candidates/{id}/retests`。

### verifyFromExperiments()?

```ts
verifyFromExperiments?(
   context, 
   id, 
   settings, 
   key, 
   files?
): Promise<{
  id: string;
}>;
```

为候选安排针对其来源实验的验证。

#### Parameters

##### context

`WorkspaceContext`

调用上下文；携带调用方身份、项目与工作空间范围，以及可选的中止信号。

##### id

`string`

候选 id。

##### settings

[`VerificationSettings`](VerificationSettings.md)

验证使用的实验、目标和停止规则。

##### key

`string`

幂等键；同一个键配合相同的输入返回先前的任务。

##### files?

`Readonly`\<`Record`\<`string`, `string`\>\>

用于替换候选草稿的文件；只在验证首次入队时读取。

#### Returns

`Promise`\<\{
  `id`: `string`;
\}\>

后台任务的 id；结果会写入候选。

#### Throws

OPTIMIZATION_INVALID_REQUEST - `settings` 或 `files` 格式不合法。

OPTIMIZATION_RESOURCE_NOT_FOUND - 候选不存在，或没有实验工作流。

OPTIMIZATION_SOURCE_CHANGED - 候选不在等待复测的状态，或其诊断或来源已不再匹配。

OPTIMIZATION_VERIFICATION_BLOCKED - 替换后的草稿存在阻断性问题、缺少被引用的文件，或与基线相同。

#### Remarks

错误：评测模块的错误码原样透传，例如该键被用于另一个请求时。
REST 对应接口：`POST /v1/projects/{projectId}/optimization/candidates/{id}/retests`。
