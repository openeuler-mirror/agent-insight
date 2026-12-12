# Backup and restore

[中文](../../../zh/how-to/platform/backup-and-restore.md) · [Installation](deploy.md) · [Upgrade and rollback](upgrade-and-rollback.md) · [Configuration](../../reference/platform/configuration.md)

Historical Traces depend on matching transactional records and ClickHouse data. Capture the following items in one window with writes paused. SQLite alone or the platform images alone cannot restore the entire platform.

| Item | Source | Images |
| --- | --- | --- |
| Configuration and secrets | Selected environment file, deployment `config/` and externally supplied secrets | Same, plus Compose project name, image digests and actual volume names |
| Transactional database | Default `data/platform.sqlite3` or custom path | Default `/data/platform.sqlite3` on `platform-data` |
| Analytics | External ClickHouse backup | Bundled `clickhouse-data` volume or external ClickHouse backup |
| Artifacts | Default `data/artifacts/` or custom directory | `/data/artifacts/` on `platform-data` |

For external transactional storage, back up the actual PostgreSQL, openGauss or MariaDB database. Include external artifact storage, Harbor datasets and signing keys where applicable. Encrypt configuration backups and restrict access. A replacement `PLATFORM_SETTINGS_ENCRYPTION_KEY` cannot decrypt credentials encrypted with the original key.

## Create a backup

1. Pause ingestion, device tasks and experiments. Drain writes and stop every API replica. Record the backup time, release and a known Trace ID for verification.
2. For source, stop the foreground process and close any remaining SQLite connections before copying the data directory. Include custom paths separately. This example covers configuration, SQLite and artifacts in the default layout only. Use a fresh archive name.

```sh
(
  set -eu
  cd /opt/insight
  umask 077
  test ! -e ../insight-platform-backup.tar.gz
  tar -czf ../insight-platform-backup.tar.gz .env data
  tar -tzf ../insight-platform-backup.tar.gz
)
```

3. For images, use the original deployment directory, environment file and Compose project from the repository root. This example uses bundled ClickHouse. For external ClickHouse omit `--profile bundled-clickhouse` and back up the external service separately. After shutdown take offline snapshots or complete archives of the actual persistent volumes, preserving ownership and permissions. Avoid `down -v`.

```sh
export AGENT_INSIGHT_ENV_FILE=/opt/insight/.env
docker compose --project-directory /opt/insight --env-file "$AGENT_INSIGHT_ENV_FILE" \
  -f deploy/compose/platform.yaml --profile bundled-clickhouse stop
```

4. For external databases, use their backup tools or managed snapshots. Keep all restore points inside the same write pause. Record a manifest, checksums and compatible versions. Rehearse restoration in isolation before ending maintenance.

### MariaDB logical backup

Include routines and triggers. Replace the example hosts and accounts. The backup account needs permission to read routine definitions. Run the second command only during restoration into an empty database of the same name on another instance, with the required definer accounts and grants.

```sh
mariadb-dump --host=SOURCE_HOST --user=BACKUP_USER --password --single-transaction --routines --triggers agent_insight > agent_insight.sql
mariadb --host=RESTORE_HOST --user=RESTORE_USER --password agent_insight < agent_insight.sql
```

Migration 066 enforces conditional uniqueness through `agent_insight_change_claim` and 13 triggers. The platform account needs visibility into `information_schema.ROUTINES` and `information_schema.TRIGGERS` for the database. Missing routines or required triggers cause `/ready` to report an incompatible schema. Restore a complete backup and check again before switching traffic. [mariadb-dump options](https://mariadb.com/docs/server/clients-and-utilities/backup-restore-and-import-clients/mariadb-dump)

## Restore and verify

1. Keep writes paused. Restore to isolated directories, empty volumes or separate databases. Retain the originals and verify versions and checksums first. Keep test instances disconnected from production data and devices.
2. Restore matching transactional and ClickHouse data, artifacts, configuration and secrets. Recover the whole offline SQLite copy without mixing in unrelated `-wal` or `-shm` files. Check mounts and service account permissions.
3. Start the matching release using the original method with one migration process. Check API readiness, sign in with an existing account, open the recorded Trace and its Spans, download an artifact and test a model connection.
4. Resume traffic and device connections only after verification. For missing history, verify the database targets, volumes and recovery point. For decryption failures, check the original encryption key.
