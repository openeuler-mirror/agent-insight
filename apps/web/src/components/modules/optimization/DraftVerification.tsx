import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import { useI18n } from '@/i18n/provider';
import { isDraftVerification, type OptimizationDraftVerification } from '@/lib/api/modules/optimization/skill-optimization-session';

export function DraftVerification({ verification }: { verification?: OptimizationDraftVerification }) {
  const { t } = useI18n();
  if (!isDraftVerification(verification)) return null;
  const { restoredPaths, missingReferences, blockingFindings } = verification;
  const passed = !missingReferences.length && !blockingFindings;
  const Icon = passed ? CheckCircle2 : AlertTriangle;
  const copy = 'optimization.skillOptimizationSessions.';
  return <div className="mt-2 min-w-0 space-y-1 break-words text-[11px] [overflow-wrap:anywhere]">
    {restoredPaths.length > 0 && <p className="rounded border border-warning-border bg-warning-subtle px-2 py-1.5 text-warning">
      {t(copy + 'restoredDraftFiles', { files: restoredPaths.join(', ') })}
    </p>}
    <div className={passed
      ? 'flex items-start gap-2 rounded border border-success-border bg-success-subtle px-2 py-1.5 text-success'
      : 'flex items-start gap-2 rounded border border-warning-border bg-warning-subtle px-2 py-1.5 text-warning'}>
      <Icon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <div className="min-w-0">
        <p>{t(copy + (passed ? 'draftStructurePassed' : 'draftStructureFailed'))}</p>
        {missingReferences.length > 0 && <p>{t(copy + 'missingDraftReferences', { files: missingReferences.join(', ') })}</p>}
        {blockingFindings > 0 && <p>{t(copy + 'draftBlockingFindings', { count: blockingFindings })}</p>}
      </div>
    </div>
  </div>;
}
