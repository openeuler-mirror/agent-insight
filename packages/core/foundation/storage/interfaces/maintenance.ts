/**
 * Defines the schema maintenance entry that a deployment process injects for a database storage component.
 *
 * @packageDocumentation
 */

/**
 * 只注入受运维授权的部署进程。迁移版本和证据格式由对应后端校验。
 *
 * @remarks
 * `currentVersion` is the version of the last applied migration; a migration version is the three-digit prefix of its file name and a plan lists migrations in version order.
 */
export interface SchemaState {
  /** Database backend that owns the schema. */
  readonly backend: 'sqlite' | 'postgresql' | 'opengauss' | 'clickhouse';
  /** Version of the last applied migration; `null` for a database without any migration. */
  readonly currentVersion: string | null;
  /** Version that the running service requires. */
  readonly requiredVersion: string;
}

/**
 * Inspects and upgrades the schema of one database component from a deployment process.
 *
 * @remarks
 * Caller: the deployment process that runs migrations. No implementation of this contract exists in this module yet; `migratePlatformStorage` in `packages/core/foundation/storage/runtime/platform-runtime.ts` performs the platform migration through backend-specific functions.
 */
export interface StorageMaintenance {
  /**
   * Reads the applied and the required schema version.
   *
   * @returns the versions as they are at the time of the call
   */
  inspect(): Promise<SchemaState>;
  /**
   * Lists every migration of the backend in application order.
   *
   * @returns the version and checksum of each migration, whether applied or not
   */
  plan(): Promise<readonly {
    /** Version of the migration; the three-digit prefix of its file name. */
    readonly version: string;
    /** SHA-256 checksum of the migration SQL. */
    readonly checksum: string;
  }[]>;
  /**
   * 取得维护独占保护，复查目标为空后初始化。
   *
   * @returns the schema state after the empty database has been initialized
   */
  initializeEmpty(): Promise<SchemaState>;
  /**
   * 和普通写入使用同一迁移协调范围，独占期间暂停受影响的业务写入。
   * 取得独占保护后重新核对当前版本和备份证据。确认迁移已生效后才报告目标版本。
   *
   * @param input - the versions to migrate between and the evidence of a backup
   * @returns the schema state after the migration; `currentVersion` equals `targetVersion` once the migration has taken effect
   */
  migrate(input: {
    /** Version that the database is expected to be at when the migration starts. */
    expectedVersion: string;
    /** Version to migrate to. */
    targetVersion: string;
    /** Evidence that a backup of the database exists. */
    backupEvidence: {
      /** Kind of the backup evidence; the backend validates the format that it expects. */
      readonly kind: 'sqlite-backup' | 'verified-manifest';
      /** Identifier of the backup evidence. */
      readonly id: string;
    };
  }): Promise<SchemaState>;
}
