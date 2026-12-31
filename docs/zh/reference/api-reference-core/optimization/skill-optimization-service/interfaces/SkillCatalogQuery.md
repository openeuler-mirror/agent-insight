# Interface: SkillCatalogQuery

Skill 库的筛选和分页。

## Properties

### category?

```ts
category?: string;
```

要列出的分类，精确匹配。

### cursor?

```ts
cursor?: string;
```

上一页最后一个 Skill 的名称；优先于 `page`。

### page?

```ts
page?: number;
```

页码，从 1 开始；缺省为 1。

### pageSize?

```ts
pageSize?: number;
```

每页的 Skill 数；缺省为 20。

### search?

```ts
search?: string;
```

不区分大小写的子串匹配，范围为名称和描述。

### source?

```ts
source?: "all" | "uploaded" | "generated";
```

要列出的 Skill 来源；`all` 表示全部 Skill。
