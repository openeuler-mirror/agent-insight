/** 只注入受运维授权的部署进程。迁移版本和证据格式由对应后端校验。 */
export interface SchemaState {
  readonly backend: 'sqlite' | 'postgresql' | 'opengauss' | 'clickhouse';
  readonly currentVersion: string | null;
  readonly requiredVersion: string;
}

export interface StorageMaintenance {
  inspect(): Promise<SchemaState>;
  plan(): Promise<readonly { readonly version: string; readonly checksum: string }[]>;
  /** 取得维护独占保护，复查目标为空后初始化。 */
  initializeEmpty(): Promise<SchemaState>;
  /**
   * 和普通写入使用同一迁移协调范围，独占期间暂停受影响的业务写入。
   * 取得独占保护后重新核对当前版本和备份证据。确认迁移已生效后才报告目标版本。
   */
  migrate(input: { expectedVersion: string; targetVersion: string; backupEvidence: { readonly kind: 'sqlite-backup' | 'verified-manifest'; readonly id: string } }): Promise<SchemaState>;
}
