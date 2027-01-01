# 文档解析

## 端点

### 提取 PDF 或文本文件的正文

`POST /v1/projects/{projectId}/platform/document-parsing`

接收 UTF-8 文档；配置 PLATFORM_PDFTOTEXT_BINARY 后可提取 PDF 文本。

#### 参数

- `projectId` (string)，路径，必填，最小 1 个字符 — 项目编号。
- 请求体（JSON，必填）：

#### 返回

- `200` — 提取 PDF 或文本文件的正文
  返回一个对象，字段如下：
    - `content` (string)，必填 — 提取到的文本内容。
- 失败时返回 [ApiError](../conventions.md#apierror错误对象)：
  - 错误响应的状态码分类见[REST API 通用约定](../conventions.md#状态码与错误分类)。

#### 示例

```sh
curl -X POST "https://<平台地址>/v1/projects/default/platform/document-parsing"
  -H "Authorization: Bearer <项目令牌>"
```

响应：

```json
{
  "content": "# 订单路由规范\n\n根据订单来源、金额和目的地选择发货仓库。"
}
```
