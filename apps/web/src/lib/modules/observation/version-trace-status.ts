export type VersionTraceStatus = 'running' | 'success' | 'failed' | 'interrupted' | 'timed_out';
export type VersionTraceStatusKind = 'running' | 'success' | 'warning' | 'error' | 'cancelled';

export function versionTraceStatusKind(status: VersionTraceStatus): VersionTraceStatusKind {
  switch (status) {
    case 'success': return 'success';
    case 'running': return 'running';
    case 'failed': return 'error';
    case 'interrupted': return 'cancelled';
    case 'timed_out': return 'warning';
  }
}

export function versionTraceStatusLabel(status: VersionTraceStatus): string {
  switch (status) {
    case 'success': return 'evaluation.versionAnalysis.completed';
    case 'running': return 'evaluation.versionAnalysis.inProgress';
    case 'failed': return 'tracePage.statusFailed';
    case 'interrupted': return 'observation.trace-search.interrupted';
    case 'timed_out': return 'tracePage.statusTimedOut';
  }
}
