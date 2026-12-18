export const DEFAULT_PROJECT_ID = 'default';

export function deploymentProjectId(configured: string | undefined): string {
  return configured || DEFAULT_PROJECT_ID;
}
