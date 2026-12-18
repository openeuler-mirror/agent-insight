# Develop a diagnosis analyzer

[Documentation](../../../README.md) · [简体中文](../../../zh/how-to/diagnosis/develop-analyzer.md)

For prompt or reference changes, start with the [diagnosis Skill registry](../../../../extensions/diagnosis/skills/registry.json). Extend the analyzer for new evidence, execution stages or report formats. The example uses artifact diagnosis.

## Register and assemble

The [analyzer manifest](../../../../extensions/diagnosis/analyzers/registry.json) defaults to `diagnosis`. The following entry registers artifact diagnosis.

```json
{"key":"artifact-diagnosis","entry":"artifact-diagnosis/index.ts","factory":"createArtifactDiagnosisPlugin"}
```

- [Server assembly](../../../../apps/server/src/bootstrap/diagnosis.ts) loads `index.ts` one directory below the manifest and invokes the named factory. Keys must be unique with at most one default. The factory's `descriptor.ref.key` must match the entry.
- The [plugin contract](../../../../packages/core/diagnosis/interfaces/diagnosis-plugin-service.ts) requires protocol version 1, implementation version, a 64-character lowercase hex digest, bilingual title, evidence requirements, options object schema, model requirement and report type, version and renderer. Check [registry validation](../../../../extensions/diagnosis/analyzers/registry.ts). Different versions cannot register the same key twice.
- Use the supplied runtime. When a model is required, assembly selects a runtime based on `modelKey`. Package module Skill resources and check the corresponding `SKILL.md` and references with the [Skill loader](../../../../extensions/diagnosis/skills/index.ts).

## Implement a traceable analysis

1. In `analyze(context, input, host)` read authorized evidence with `host.readEvidence`. Record available and missing material. Process the host's `savedScan` only if the analyzer supports reuse.
2. Call `host.publish` for `stage`, `activity` and `artifact` events. Keep stage IDs stable and distinguish running, completed, skipped and failed. Choose `progress` or `final` visibility per artifact.
3. Return the summary, findings and report. Supported sections include Markdown, tables, metrics and evidence references. Match the renderer's schema. A new renderer also needs Web support.
4. [Artifact diagnosis](../../../../extensions/diagnosis/analyzers/artifact-diagnosis/index.ts) requires one to four references per finding. Each `artifactId` must belong to the bundle and each `quote` must occur verbatim in the source. Test invalid IDs and paraphrased quotes for `DIAGNOSIS_ARTIFACT_REPORT_INVALID`. These rules belong to this analyzer.

## Verify

```sh
node --import tsx --test test/UT/extensions/diagnosis/*.test.ts test/UT/apps/server/diagnosis/trace-diagnosis-registry.test.ts test/UT/core/diagnosis/diagnosis-protocol.test.ts
```

Open an authorized source in [diagnosis](diagnosis.md). Compare progress, the final report and history after reload. Exercise missing evidence, model failures, stop and retry. Check that stages and references remain scoped to one run.
