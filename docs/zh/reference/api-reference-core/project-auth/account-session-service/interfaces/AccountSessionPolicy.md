# Interface: AccountSessionPolicy

账号会话的生命周期限制。

## Properties

### idleSeconds

```ts
readonly idleSeconds: number;
```

会话在多长时间无活动后过期，单位为秒。

### maxSeconds

```ts
readonly maxSeconds: number;
```

会话的绝对生命周期，单位为秒。
