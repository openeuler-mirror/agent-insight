import { prepareDatasetWrite } from '../../packages/core/evaluation/application/datasets';
import type { DatasetDocument } from '../../packages/core/evaluation/interfaces/dataset-service';

type PrepareArgs = Parameters<typeof prepareDatasetWrite>;
type SkippedCase = { ordinal: number; caseId: string; faultMode: string; reason: 'DATASET_FAULT_MODE_UNKNOWN' };

export async function prepareWittyDataset(context: PrepareArgs[0], id: string, document: DatasetDocument,
  options: PrepareArgs[4]) {
  const prepare = (value: DatasetDocument) => prepareDatasetWrite(context, id, value, 'witty:' + id, options);
  const skippedCases: SkippedCase[] = [];
  try {
    return { write: await prepare(document), skippedCases };
  } catch (error) {
    if (document.datasetKind !== 'reliability' ||
        (error as { definition?: { code?: string } }).definition?.code !== 'DATASET_FAULT_MODE_UNKNOWN') throw error;
  }
  // Preserve explicit case identities and ordering when selecting a subset. An implicit ID would change after filtering.
  const modes = await options.listFaultModes?.(context);
  if (!modes) throw Error('Unavailable fault mode catalogue');
  const known = new Set(modes.map(mode => mode.id));
  const ids = new Set<string>();
  const kept = document.cases.filter((entry, index) => {
    const caseId = entry.id;
    if (typeof caseId !== 'string' || !caseId.trim() || ids.has(caseId.trim())) throw Error('Ambiguous source case identity');
    ids.add(caseId.trim());
    const mode = entry.values?.fault_injection_type;
    if (typeof mode !== 'string' || !mode.trim() || known.has(mode)) return true;
    skippedCases.push({ ordinal: index + 1, caseId, faultMode: mode, reason: 'DATASET_FAULT_MODE_UNKNOWN' });
    return false;
  });
  // No native empty dataset for an entirely unsupported source. Revalidate every retained case together.
  return { write: kept.length ? await prepare({ ...document, cases: kept }) : undefined, skippedCases };
}
