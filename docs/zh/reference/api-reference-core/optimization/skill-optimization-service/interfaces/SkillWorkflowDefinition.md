# Interface: SkillWorkflowDefinition

从 Skill 内容解析出的工作流。

## Properties

### branches?

```ts
branches?: object[];
```

工作流中的两路分支；最多 25 个。

#### condition

```ts
condition: string;
```

选择该分支的条件。

#### falseStepId

```ts
falseStepId: string;
```

条件不成立时执行的步骤。

#### trueStepId

```ts
trueStepId: string;
```

条件成立时执行的步骤。

### conditionalGroups?

```ts
conditionalGroups?: object[];
```

工作流中的多路分支；最多 25 组。

#### branches

```ts
branches: object[];
```

组内的分支，每个分支带有标签和它运行的步骤。

#### condition

```ts
condition: string;
```

选择该组的条件。

#### id

```ts
id: string;
```

组的标识符。

### loopGroups?

```ts
loopGroups?: object[];
```

工作流中的循环。

#### bodyStepIds

```ts
bodyStepIds: string[];
```

循环体中的步骤。

#### expectedMaxCount?

```ts
expectedMaxCount?: number;
```

循环预计最多执行的次数。

#### expectedMinCount?

```ts
expectedMinCount?: number;
```

循环预计至少执行的次数。

#### id

```ts
id: string;
```

循环的标识符。

#### loopCondition

```ts
loopCondition: string;
```

使循环继续运行的条件。

### steps

```ts
steps: object[];
```

按顺序排列的工作流步骤；最多 50 个。

#### controlFlowType?

```ts
controlFlowType?: "required" | "conditional" | "optional" | "loop" | "handoff";
```

该步骤所处的控制流；缺省为 `required`。

#### description

```ts
description: string;
```

步骤的描述。

#### id

```ts
id: string;
```

步骤的标识符；在工作流内唯一。

#### isOptional?

```ts
isOptional?: boolean;
```

该步骤可以跳过时为 `true`。

#### name

```ts
name: string;
```

步骤的名称。

#### type

```ts
type: "output" | "action" | "decision";
```

`action` 表示操作，`decision` 表示分支点，`output` 表示结果。

### summary

```ts
summary: string;
```

工作流的摘要。
