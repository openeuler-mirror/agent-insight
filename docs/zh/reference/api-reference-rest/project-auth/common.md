# 身份与访问 API 通用对象

下列对象被多个端点引用，统一在这里说明。各资源页遇到这些对象时链接到这里。

状态码与错误分类的对应关系见 [REST API 通用约定](../conventions.md#状态码与错误分类)。

## NewPassword（新密码）

不可与该账号用户名相同。

```json
"Renewed-Passw0rd"
```

- 类型：string，format password，范围 8 到 128 个字符
