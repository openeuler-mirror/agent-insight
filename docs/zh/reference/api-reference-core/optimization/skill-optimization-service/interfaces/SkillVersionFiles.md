# Interface: SkillVersionFiles

Skill 的一个版本，带有主文件，并按需带有全部文件。

## Properties

### activeVersion

```ts
activeVersion: number;
```

生效版本的版本号。

### content

```ts
content: string;
```

`SKILL.md` 的全文。

### fileContents?

```ts
fileContents?: Readonly<Record<string, string>>;
```

按路径索引的每个文件的内容；只在请求时出现。

### files

```ts
files: string[];
```

该版本每个文件的路径。

### name

```ts
name: string;
```

Skill 名称。

### skill

```ts
skill: SkillReference;
```

被返回版本的引用。

### version

```ts
version: number;
```

被返回版本的版本号。
