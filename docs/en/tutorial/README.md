# Your first trace

[Documentation](../../README.md) · [简体中文](../../zh/tutorial/README.md)

[Start the platform](../how-to/platform/deploy.md) or sign in to an existing deployment. Use a URL reachable from the Agent host. The default Web port is 4311.

## Try a local import

From the repository root, use Node.js to generate a trace without a model or network call.

```sh
node example/order-lookup/run.mjs > order-trace.json
```

In **Runtime Observability → Trace Analysis**, import the file. Search for `A-1024` and inspect `lookup_order` and its result `已发货` (shipped). This checks the import and viewer. The next section tests live collection.

## Connect OpenCode

1. Run a task in your configured OpenCode environment. Select OpenCode under **Configuration → Client Installation** and run the copied command as that same user. Check [prerequisites and paths](../how-to/platform/client-install.md).
2. Restart any running OpenCode process. Run `opencode run 'Reply only with AI-DEMO-17'`.
3. Search **Trace Analysis** for `AI-DEMO-17`. Check the input and model response. Separately, check for an online device under **Client Config** before dispatching tasks.
4. [Create an experiment](../how-to/evaluation/experiments.md) with this trace, label the expected result `AI-DEMO-17` and use exact match. Inspect the actual answer for extra punctuation or commentary if the score is low.

## Next steps

- [Order walkthrough](order-workflow.md) covers a script bug and a second evaluation.
- [Coding Agent demo](../how-to/platform/coding-demo.md) runs two repair rounds on a sandbox-capable device.
- [Troubleshooting](../how-to/platform/faq.md) helps isolate failures.
