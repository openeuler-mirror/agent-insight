---
title: "Upgrade and rollback"
description: "Upgrade by deployment method while keeping application and data versions together."
keywords: ["Agent Insight", "version upgrades", "deployment rollback", "data compatibility"]
changefreq: "monthly"
---

An upgrade changes application version, database schema, and runtime state together. The runtime requires Storage Core: one transactional backend (SQLite, PostgreSQL, or openGauss) plus ClickHouse. Core uses versioned migrations; Web startup checks readiness and never runs legacy `prisma db push`. Replacing the binary with an older version does not guarantee compatibility with upgraded data. There is no unified `upgrade` / `rollback` CLI command.

## Before upgrading

When switching from the `schema_meta` global row lock to resource locks, stop accepting writes and drain transactions from all old Core, ingestion, evaluation and projection workers before starting new writers. On rollback, drain new writers first and verify that the older release supports the current schema version. Mixing the two write protocols can cause inconsistent updates.

1. Record the current package version, source commit or image digest, runtime root, database, external configuration directories, and client versions.
2. Choose an explicit target release and read its changes and configuration-migration requirements. Retain the current package, runnable source build, or image.
3. Pause new work and writes, stop the platform and related writers, and [back up](./backup-and-restore.md) before installing. Include the transactional database, ClickHouse, artifacts, and identity mappings.
4. Prefer testing the target version against a backup copy, using a separate runtime root, database, and port and isolating real clients and model calls.

Existing `.env` files are not automatically filled with every new template setting. Compare with the target version's template, preserving local secrets and real addresses instead of overwriting the file. See [runtime configuration](../../reference/platform/configuration.md).

If you deployed the legacy standalone Benchmark evaluator, let existing jobs finish and stop the service before upgrading. Legacy jobs that still lack results are marked as failed. Historical scores, logs, and traces remain available. The new version ignores any remaining `evaluator.local.yaml`.

## Update using the original deployment method

| Method | Update | Retain |
| --- | --- | --- |
| npm | After stopping and backing up, install the explicit version in the original installation scope. For global installations, use `npm install -g agent-insight@<target-version>` with the original runtime user and root | Previous version/package, runtime root, external configuration, and database backup |
| Source | Check out the target commit in a separate deployment directory, follow that version's dependency/build instructions, validate, then switch the startup directory. Continue using `bash scripts/start.sh` for production startup | Previous commit and runnable build, plus runtime data; do not overwrite an uncommitted development checkout |
| Docker | Change the deployment to an explicit image tag or digest. Stop the old container, then start the new one with the expected persistent mounts | Previous image digest, deployment configuration, and volume backup; do not run two containers against one runtime root |

Replace angle-bracket placeholders before executing. Avoid changing deployment method or database type as part of the same upgrade. See the [repository README](https://gitcode.com/openeuler/agent-insight/blob/master/README.md) for source builds and [Docker image publishing, Chinese](../../../zh/how-to/platform/release-docker-image.md) for image materials.

## Next.js security upgrade

The dependency baseline is `next` 16.4.6 / `eslint-config-next` 16.4.3. Commit the updated `package-lock.json`, install from it in a clean build directory, and regenerate standalone output, static assets, and the release package. Do not reuse old `.next` output. Verify that the final artifact loads Next.js 16.4.6 and `sharp` 0.35.5 or later, with matching native binaries for the target platform.

Docker source mode uses dependencies baked into the image. Rebuild the image after changing source dependencies; updating mounted source and restarting is insufficient. The entrypoint checks for missing direct dependencies and mismatches in exact version declarations, including Next.js, and stops with a rebuild instruction. Audit range dependencies separately against the lockfile and final artifact.

Validate tests, production builds, actual package startup, login, legacy ingestion URLs, SSE output and cancellation, RAS WebSocket commands and receipts, and long polling. Use an isolated runtime root and database. Drain evaluation tasks before switching: startup cleanup can mark unfinished tasks as failed. Roll back using the retained previous artifact, noting that it may still contain known vulnerabilities.

## First startup and acceptance

Start through the original deployment entry point and inspect configuration, database synchronization, and background-task logs. If synchronization warns about data loss, stop and review the schema difference. `prisma db push --accept-data-loss` is not a routine upgrade step.

Before restoring external writes, verify:

- Login, historical Traces, experiments, and attachments remain accessible.
- Model/client settings remain present, and runtime/database paths are correct.
- A controlled client can send one Trace through receipt, consumption, and UI display.
- For Benchmarks, run one existing small case to verify client submission and Harbor grading on the platform. For RAS or FI, verify client and platform version compatibility and upgrade clients as required by the release.

A successful installation, reachable port, or health response alone does not prove data or workflow compatibility.

After upgrading to a release with OpenCode data isolation, restart the platform and run both fault diagnosis and Skill optimization once. The platform initializes a private OpenCode database and creates new sessions for new runs. The user's CLI continues to use its existing database.

## Built-in example data cleanup

Older releases injected example Agents, Skills, datasets, and Traces when a user first logged in. Current releases no longer inject them and, on each startup, clean up migrated demo records within verified Core owner scopes using the fixed identifiers written at injection time (Agent name and description, dataset name, Skill name and description, and the `builtin_msg_` taskId prefix). Agents and Skills with different descriptions, other owners’ data, and read-only datasets remain. Control records are tombstoned and Traces use the deletion barrier. Imported source databases and artifacts are retained; repeated cleanup is idempotent. A `builtin demo cleanup` line in the startup log reports records removed by that run.

Cleanup only covers database records. Client-local files such as `~/.agent-insight/example/messages` are not removed and can be deleted manually.

## Rollback

1. Stop the new version and related writers. Preserve upgraded data separately, noting which Traces and experiments were created after the upgrade.
2. Restore the old application version or image.
3. Restore its pre-upgrade backup into a new runtime root or independent database. Follow [restore steps](./backup-and-restore.md), including absolute-path checks, before starting the old version.
4. Verify login, historical data, and a core case, then switch the service entry point and clients back.

When the schema changed, default to the old version's matching pre-upgrade backup. A binary downgrade does not automatically downgrade the database. Post-backup data will not appear automatically; retain it separately for possible export/migration instead of mixing database files.

Compatibility across arbitrary versions is not guaranteed. Retain logs, versions, and configuration differences for troubleshooting, and remove secrets or sensitive business data before sharing them.

[中文权威版本](../../../zh/how-to/platform/upgrade-and-rollback.md)

### SQLite upgrade for evaluation diagnosis

The following tool only prepares an isolated legacy SQLite copy. It is not part of current Web startup. After preparing the historical diagnosis schema, follow the [Storage Core guide](./storage-core.md) for offline import and reconciliation. Never reconnect the legacy single database as a runtime source.

Rehearse on an isolated copy of the deployed database. Quiesce writers and background jobs. Back up external Skill files and report assets alongside the database. Run `python3 scripts/migrations/diagnosis-inputs.py --database /path/to/witty_insight.db` for preflight, then add `--apply --backup /backup/diagnosis-before.db` with a new backup path. The script uses SQLite's backup API, validates integrity and foreign keys, and compares every pre-existing column and row before committing. Save the JSON verification report.

Repeat on the copy with another backup destination and restore the initial backup into a separate directory for verification. After new writes have been accepted, preserve the latest database and assets before recovery; rolling back to an old backup alone discards those writes.

## External database upgrades

Database software is operated independently. Application installation and restart never upgrade database software. Stop application writes, back up both databases and artifacts, and validate explicit Core migrations on isolated copies. Use migrate-sqlite with a new sibling backup, or migrate-relational with a verified backup manifest. The old managed-runtime helper is for historical environments only. Restore both stores and artifacts together for rollback.

### Upgrading accounts and evaluation assets from Core 021

Use the explicit upgrade command above on a copy of the previous transaction database. Check that the plan lists 022 and 023. Migration 022 preserves Web account state and legacy password verifiers. Migration 023 stores published evaluation asset versions and drafts. After upgrading with a backup, check for an empty pending list and verify all 19 ClickHouse tables. Test an existing collector key, first-time password setup, a disabled account and an experiment pinned to a historical asset version.

For a legacy Prisma SQLite database, use the offline export and semantic import. Back up the SQLite snapshot, Skill directories, Benchmark artifacts and evaluation artifacts together. Restore to an independent directory, run the SQLite integrity check, verify the export, and compare each referenced file against its byte count and SHA-256. Preserve original owner labels, keys, hashes and paths for unresolved records. Keep the original deployment and backup available until full reconciliation succeeds.
