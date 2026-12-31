# Upgrade and rollback

[中文](../../../zh/how-to/platform/upgrade-and-rollback.md) · [Installation](deploy.md) · [Backup and restore](backup-and-restore.md) · [Configuration](../../reference/platform/configuration.md)

This guide covers deployments of the frontend/backend refactor. Importing the old `master` SQLite database or moving between transactional engines requires a separate data migration.

## Before upgrading

1. Record the source revision or API, Web and verifier image tags and digests, deployment directory, environment file, databases and volumes. Preserve the Compose project name to avoid switching to empty volumes. Keep a runnable copy of the previous release.
2. Pause tasks and ingestion. Drain writes and stop every old API instance accessing these databases. Close other processes using the SQLite file. Save a complete pre-upgrade copy following [Backup and restore](backup-and-restore.md).
3. Review [configuration and privileges](../../reference/platform/configuration.md). Refresh custom client installer directories. For existing Harbor Job deployments, upgrade resident clients on execution devices first.

## Automatic repairs from the retired Skill workbench

Pause repair submissions and let existing jobs finish where possible before stopping all old API instances. Transactional migration `077` cancels any remaining queued or running repairs and clears their leases. It preserves historical records and files and never replays model calls.

In the original project and workspace, the submitter can use the original `optSessionId` to call `GET /v1/projects/{projectId}/optimization/skill-opt/sessions/{optSessionId}`. If `session.cancellationReason` is `WORKBENCH_REPAIR_RETIRED`, check the Skill files first. Diagnose a related case or trace and open [Skill Optimization](../optimization/skills.md) from the root cause report.

## Existing environment files

Remove `NODE_TLS_REJECT_UNAUTHORIZED=0` from the API startup environment if an earlier deployment set it. It disables default TLS verification in the API process. OpenCode child processes do not inherit it. For a model gateway signed by a private CA, configure `NODE_EXTRA_CA_CERTS` on each API instance as described in the [configuration reference](../../reference/platform/configuration.md). Restart all API instances and run an OpenCode task to verify the model connection.

Both startup scripts upgrade the selected file in place before starting services. Nonempty new variables win. Blank new variables inherit old values. Existing passwords, tokens, encryption keys, bindings and explicit public addresses are preserved. For read-only locations, upgrade a writable copy and redeploy it.

| Previous setting | Current setting |
| --- | --- |
| `WEB_BIND_HOST`, `PLATFORM_LOCAL_ACCOUNT_ORIGIN` | `WEB_HOST`, `PLATFORM_PUBLIC_URL` |
| `OBS_HOST`, `OBS_PORT`, `OBS_INSTANCE_ID` | `API_HOST`, `API_PORT`, `API_INSTANCE_ID` |
| `OBS_TOKEN`, `OBS_ARTIFACT_DIRECTORY`, `OBS_LOG_DIRECTORY` | `PLATFORM_BOOTSTRAP_TOKEN`, `PLATFORM_ARTIFACT_DIRECTORY`, `PLATFORM_LOG_DIRECTORY` |
| `OBS_DATABASE_URL` | Use the configured adapter to select `POSTGRESQL_URL`, `OPENGAUSS_URL` or `MARIADB_URL`, default PostgreSQL |
| `OBS_CLICKHOUSE_*`, `OBS_*_ADAPTER` | `CLICKHOUSE_*`, `STORAGE_*_ADAPTER` |
| `OBS_LOG_LEVEL`, `OBS_LOG_MAX_*`, `OBS_LOG_RETENTION_DAYS` | `LOG_LEVEL`, `LOG_MAX_*`, `LOG_RETENTION_DAYS` |
| `OBS_LEASE_MS`, `OBS_WORK_FALLBACK_MS`, `OBS_MAX_BODY_BYTES` | `WORKER_LEASE_MS`, `WORKER_FALLBACK_MS`, `OBSERVATION_MAX_BODY_BYTES` |

The runtime reads only the new names. Update variables injected by deployment systems, custom Compose files and script references separately. To allow direct IP access on a previously loopback-only host, set `WEB_HOST=0.0.0.0`, clear any fixed `PLATFORM_PUBLIC_URL` and restrict network access.

## Start the new version

From the new release root, run the command for your deployment. The examples reuse `/opt/insight/.env`. If you selected a different file, set the original `AGENT_INSIGHT_ENV_FILE` before running the command.

An unset or blank `EVALUATION_HARBOR_VERIFIER_IMAGE` selects the [default repository](../../../../extensions/evaluation/benchmarks/harbor/verifier-image.json) bundled with the target API version. Existing deployments can omit this variable. Configured overrides remain in effect. To keep using a local short name, set the full local tag explicitly. For the default or a custom repository, check that the [verifier image](deploy.md#prepare-the-verifier-image) required by the target API is available before upgrading or rolling back. To keep using Docker’s implicit `:latest` from an older deployment, specify `:latest` explicitly. Check compatibility for any pinned tag or digest.

- Source reinstalls dependencies, builds and starts the services.

```sh
bash scripts/start-source.sh /opt/insight
```

- For image deployments, pull or load the matching API and Web images, save their tags in the selected file and preserve volumes. Reuse a compatible verifier runtime for grading logic changes. Upgrade the API before or alongside the first runtime-only image. When rolling back to an API that expects grading files in the image, restore its previous verifier image too. A plain `docker restart` neither reloads settings nor upgrades variables.

```sh
bash scripts/start-image.sh /opt/insight
```

Let one deployment run migrations before starting other replicas. The source script and Compose’s `migrate` service use the same entry point. When managing Compose directly, prepare the actual file with `bash scripts/prepare-deployment-env.sh .env image` and preserve the project, settings and service selection.

Each API validates the SQLite migration history when opening the database. MariaDB preflights legacy identifier lengths and character sets. Resolve invalid data, missing dialect registrations or checksum mismatches before retrying with a matching release. Never edit migration history to bypass checks.

Visibility summary migrations rebuild indexes and repair sub-Agent classification for indexed Jiuwen Traces using original Spans. When synchronization versions are absent or inconsistent, queries still check transactional receipts. Allow time for large databases.

## Verify and roll back

1. Check API readiness. For default source installs run `curl -fsS http://127.0.0.1:4310/ready` on the server. In Compose confirm successful migration exit and healthy API and Web services.
2. Sign in with an existing account. Check historical Traces, experiments, downloads and a registered model connection. Resume traffic after clients reconnect.
3. On failure keep writes paused and save logs. If the databases are confirmed unchanged, restore the original release and configuration. If migrations ran, DDL stopped midway or state is uncertain, stop the new release, [restore](backup-and-restore.md) matching data, artifacts and keys, then start the old release and repeat verification. Reconcile any writes made after the backup.
