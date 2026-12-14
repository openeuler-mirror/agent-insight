/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

'use client';
import { parseTraceBatch } from '@/lib/trace-datasets/import';

import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Plus } from 'lucide-react';
import { toast } from 'sonner';
import { apiFetch } from '@/lib/client/api';
import { captureDatasetSnapshot, datasetWriteHeaders, type DatasetSnapshotVersion } from '@/lib/agent-dataset-concurrency';
import {
  type AgentDataset,
  type DatasetCase,
  type DatasetField,
  type DatasetFieldType,
  coerceDatasetKind,
  createEvaluatorCatalogField,
  createEmptyCase,
  evaluatorCatalogFieldKeyFromLabel,
  hasMeaningfulDatasetCaseValue,
  nextDatasetFieldKey,
  parseDatasetNumberValue,
  TRAJECTORY_PLACEHOLDER,
  withEvaluatorCatalogFields,
} from '@/lib/agent-dataset-model';
import {
  parseBatchAuto,
  parseBatchFromFileContent,
  readFileAsText,
} from '@/lib/dataset-batch-import';
import { safeUUID } from '@/lib/safe-uuid';
import { useAuth } from '@/lib/auth/auth-context';
import { reportClientUsage } from '@/lib/usage-analytics/client-events';
import { Input } from '@/components/ui/input';
import {AssetVersionPicker} from '@/components/eval/AssetVersionPicker';
import {ConversationEditor,newConversationTurn} from '@/components/eval/ConversationEditor';
import { ToolCatalogEditor } from '@/components/eval/ToolCatalogEditor';
import {normalizeConversationTurns,projectConversationCase} from '@/lib/evaluation-conversation';
import {evaluationAssetRequest,type AssetVersionView} from '@/lib/client/evaluation-assets';
import { Select } from '@/components/ui/select';
import styles from '@/components/DatasetItemsPage.module.css';
import { formatReliabilityFaultTypeFromCaseValues } from '@/lib/reliability/fault-type-display';
import { isBuiltinReliabilityDataset } from '@/lib/agent-dataset-builtin';
import {
  benchmarkPresentationText,
  benchmarkPresentationValue,
  truncateBenchmarkText,
} from '@/lib/benchmark/presentation';
import {
  buildFaultModeGuideGroups,
  type FaultModeGuideOption,
} from '@/lib/reliability/fault-mode-guide';

function IconRefresh({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden>
      <path
        d="M4 9h6V3M14 21v-6h6M18.364 18.364A9 9 0 005.636 5.636M5.636 18.364A9 9 0 0018.364 5.636"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function IconUploadTray({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden>
      <path
        d="M12 16V8m0 0l3 3m-3-3l-3 3M4 17v2a2 2 0 002 2h12a2 2 0 002-2v-2M7 10l5-5 5 5"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function IconPlusSm({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden>
      <path d="M9 4v10M4 9h10" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" />
    </svg>
  );
}

function TooltipCell({
  shortText,
  fullText,
  tdStyle,
  onClick,
}: {
  shortText: string;
  fullText: string;
  tdStyle?: React.CSSProperties;
  onClick?: () => void;
}) {
  const [show, setShow] = useState(false);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const tdRef = useRef<HTMLTableCellElement>(null);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelHide = () => {
    if (hideTimerRef.current) {
      clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  };

  const showTooltip = () => {
    cancelHide();
    setRect(tdRef.current?.getBoundingClientRect() ?? null);
    setShow(true);
  };

  const scheduleHide = () => {
    cancelHide();
    hideTimerRef.current = setTimeout(() => setShow(false), 150);
  };

  useEffect(() => () => {
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
  }, []);

  return (
    <td
      ref={tdRef}
      style={tdStyle}
      onMouseEnter={showTooltip}
      onMouseLeave={scheduleHide}
      onClick={onClick}
    >
      <span className={styles.cellText}>{shortText}</span>
      {show && rect && fullText && (
        <div
          style={{
            position: 'fixed',
            top: rect.bottom + 6,
            left: Math.min(rect.left, window.innerWidth - 440),
            zIndex: 9999,
            background: 'var(--card-bg)',
            border: '1px solid var(--border)',
            borderRadius: 8,
            padding: '10px 14px',
            fontSize: 14,
            lineHeight: 1.6,
            maxWidth: 440,
            maxHeight: 320,
            overflow: 'auto',
            whiteSpace: 'pre-wrap',
            wordBreak: 'break-word',
            boxShadow: '0 4px 16px rgba(0,0,0,0.12)',
            color: 'var(--foreground)',
            pointerEvents: 'auto',
            userSelect: 'text',
          }}
          onMouseEnter={cancelHide}
          onMouseLeave={scheduleHide}
          onMouseDown={event => event.stopPropagation()}
          onClick={event => event.stopPropagation()}
        >
          {fullText}
        </div>
      )}
    </td>
  );
}

function isDatasetPublished(d: AgentDataset): boolean {
  const n = d.cases?.length ?? 0;
  return n >= 1;
}

const BATCH_JSON_PLACEHOLDER = `请粘贴 JSON 数组，例如：
[
  {"input": "问题1", "expected_output": "答案1"},
  {
    "input": "读取配置并汇总关键项",
    "available_tools": [{"name": "read_file", "description": "读取文件"}],
    "available_skills": [{"name": "config-review", "description": "检查配置"}]
  }
]

若以逗号分隔且无表头，也可直接粘贴 CSV（前两列为输入、预期输出）。`;

function formatDateFull(value?: string) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function shorten(s: string, n: number) {
  const t = (s || '').trim();
  if (!t) return '—';
  return t.length <= n ? t : `${t.slice(0, n)}…`;
}

function fieldValue(row: DatasetCase, key: string): unknown {
  if (row.values && Object.hasOwn(row.values, key)) return row.values[key];
  if (key === 'input') return row.input;
  if (key === 'reference_output') return row.expectedOutput;
  if (key === 'trajectory' || key === 'trace') return row.trajectory;
  return '';
}

function fieldText(row: DatasetCase, key: string): string {
  const value = fieldValue(row, key);
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'string') return value;
  return JSON.stringify(value, null, 2);
}

function displayFieldText(row: DatasetCase, field: DatasetField): string {
  if (!field.path) return fieldText(row, field.key);
  return benchmarkPresentationText(benchmarkPresentationValue({
    input: row.input,
    externalCaseId: row.values?.externalCaseId,
    values: row.values,
  }, field.path), { format: field.format });
}

function HarborTaskTable({ cases, highlightedId }: { cases: DatasetCase[]; highlightedId: string }) {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  return (
    <div className={styles.tableScroll}>
      <table className={`${styles.dataTable} ${styles.harborTable}`}>
        <thead>
          <tr><th scope="col">任务标识</th><th scope="col">任务指令</th></tr>
        </thead>
        <tbody>
          {cases.length === 0 && <tr><td colSpan={2}>暂无任务</td></tr>}
          {cases.map(row => {
            const expanded = expandedId === row.id;
            const taskId = fieldText(row, 'externalCaseId');
            const instructionId = `instruction-${row.id}`;
            return (
              <tr key={row.id} id={`case-${row.id}`} data-case-row={row.id}
                data-highlighted={highlightedId === row.id}
                onClick={() => setExpandedId(expanded ? null : row.id)}>
                <td>
                  <button type="button" className={styles.taskToggle}
                    aria-expanded={expanded} aria-controls={instructionId}
                    aria-label={`${expanded ? '收起' : '展开'} ${taskId} 的任务指令`}>
                    {taskId}
                  </button>
                </td>
                <td>
                  <div id={instructionId} className={expanded ? styles.fullInstruction : styles.cellText}>
                    {expanded ? row.input : shorten(row.input, 160)}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export default function DatasetItemsPage() {
  const params = useParams();
  const router = useRouter();
  const id = typeof params?.id === 'string' ? params.id : '';
  const { user, apiKey } = useAuth();

  const [sourceDataset, setDataset] = useState<AgentDataset | null>(null);
  const [assetView,setAssetView]=useState<AssetVersionView|null>(null);
  const [versionStatus,setVersionStatus]=useState<'loading'|'ready'|'unsupported'|'error'>('loading');
  const [versionId,setVersionId]=useState('');
  const [versionRevision,setVersionRevision]=useState(0);
  const [viewDraft,setViewDraft]=useState(true);
  const [conversationValid,setConversationValid]=useState(true);
  const [toolCatalogValid,setToolCatalogValid]=useState(true);
  const historical=Boolean(assetView&&assetView.selectedVersion.version!==assetView.head.publishedVersion);
  const dataset=useMemo(()=>{
    if(!sourceDataset||!assetView)return sourceDataset;
    const content=viewDraft&&!historical&&assetView.draft?assetView.draft.content:assetView.selectedVersion.content;
    return {...sourceDataset,...content,benchmark:sourceDataset.benchmark} as unknown as AgentDataset;
  },[sourceDataset,assetView,viewDraft,historical]);
  const isReadOnly = versionStatus==='loading' || versionStatus==='error' || historical || Boolean(assetView?.readOnly) || Boolean(dataset?.readOnly) || isBuiltinReliabilityDataset(dataset || {});
  const fullDatasetRef = useRef<AgentDataset | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  // ?case=<caseId> 入参支持: 别处(如 grayscale 执行记录 modal 的 Case ID 链接)
  // 跳过来时滚动到对应行并短暂高亮, 让用户一眼定位。
  const searchParams = useSearchParams();
  const requestedVersionId = searchParams?.get('version') || '';
  useEffect(()=>{setVersionId(requestedVersionId);setAssetView(null);setVersionStatus('loading');setViewDraft(!requestedVersionId);},[id,requestedVersionId]);
  const highlightCaseId = searchParams?.get('case') || '';
  const [highlightActive, setHighlightActive] = useState(false);
  const [saving, setSaving] = useState(false);
  const [rowEditor, setRowEditor] = useState<{ mode: 'add' | 'edit'; row: DatasetCase; snapshot: AgentDataset; _storageEtag?: string } | null>(null);
  const [fieldEditorOpen, setFieldEditorOpen] = useState(false);
  const fieldEditorSnapshot = useRef<AgentDataset | null>(null);
  const [fieldDraft, setFieldDraft] = useState<{ label: string; type: DatasetFieldType }>({
    label: '',
    type: 'text',
  });
  const [fieldError, setFieldError] = useState('');
  const [batchModalOpen, updateBatchModalOpen] = useState(false);
  const batchSnapshot = useRef<AgentDataset | null>(null);
  const setBatchModalOpen = (open: boolean) => {
    if (open) batchSnapshot.current = dataset;
    updateBatchModalOpen(open);
  };
  const [batchImportMethod, setBatchImportMethod] = useState<'paste' | 'file'>('paste');
  const [batchPasteText, setBatchPasteText] = useState('');
  const [batchFile, setBatchFile] = useState<File | null>(null);
  const [batchModalError, setBatchModalError] = useState('');
  const [batchDropActive, setBatchDropActive] = useState(false);
  const batchFileInputRef = useRef<HTMLInputElement>(null);
  const [activeTab, setActiveTab] = useState<'items' | 'fault-modes'>('items');
  const [faultModeOptions, setFaultModeOptions] = useState<Array<FaultModeGuideOption & {
    parameters?: Array<{ key: string; label: string }>;
  }>>([]);

  const faultModeById = useMemo(() => {
    const map = new Map<string, {
      id: string;
      name: string;
      description?: string;
      injectionMethodLabel?: string;
      parameters?: Array<{ key: string; label: string }>;
      submodes?: Array<{ id: string; name: string; description?: string }>;
    }>();
    for (const option of faultModeOptions) map.set(option.id, option);
    return map;
  }, [faultModeOptions]);

  const formatFaultInjectionType = useCallback((row: DatasetCase, raw: string): string => {
    const id = raw.trim();
    const fromApi = id ? faultModeById.get(id) : undefined;
    const submodeId = String(row.values?.submode || '').trim();
    const apiSubmodeLabel = submodeId
      ? (fromApi?.parameters || []).find((p) => p.key === submodeId)?.label
      : undefined;
    return formatReliabilityFaultTypeFromCaseValues(row.values, {
      faultId: id,
      apiFaultName: fromApi?.name,
      apiInjectionMethodLabel: fromApi?.injectionMethodLabel,
      apiSubmodeLabel,
    });
  }, [faultModeById]);

  const load = useCallback(async () => {
    if (!user || !id) return;
    setError('');
    setLoading(true);
    try {
      const res = await apiFetch(`/api/agent-datasets/${id}?user=${encodeURIComponent(user)}&view=items`);
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || '加载失败');
      }
      const d = captureDatasetSnapshot(data as AgentDataset & { user?: string }, res.headers);
      setDataset({
        id: d.id,
        _storageEtag: d._storageEtag,
        generationSource: d.generationSource,
        generationStatus: d.generationStatus,
        name: d.name,
        description: d.description || '',
        targetAgent: d.targetAgent || '',
        targetSkill: d.targetSkill || '',
        tags: d.tags || [],
        datasetKind: coerceDatasetKind(d.datasetKind),
        fields: Array.isArray(d.fields) ? d.fields : [],
        cases: Array.isArray(d.cases) ? d.cases : [],
        createdAt: d.createdAt,
        updatedAt: d.updatedAt,
        readOnly: d.readOnly,
        benchmark: d.benchmark,
      });
      fullDatasetRef.current = null;
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载失败');
      setDataset(null);
    } finally {
      setLoading(false);
    }
  }, [user, id]);

  useEffect(() => {
    if (!dataset || dataset.datasetKind !== 'reliability') {
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const res = await apiFetch('/api/reliability/fault-modes');
        const data = await res.json();
        if (!res.ok || cancelled) return;
        const items = Array.isArray(data?.items) ? data.items : [];
        setFaultModeOptions(
          items
            .map((item: {
              id?: string;
              name?: string;
              description?: string;
              injectionMethodLabel?: string;
              injection_method_label?: string;
              parameters?: Array<{ key?: string; label?: string }>;
              submodes?: Array<{ id?: string; name?: string; description?: string }>;
            }) => ({
              id: String(item?.id || '').trim(),
              name: String(item?.name || item?.id || '').trim(),
              description: String(item?.description || '').trim() || undefined,
              injectionMethodLabel: String(
                item?.injectionMethodLabel || item?.injection_method_label || '',
              ).trim() || undefined,
              parameters: Array.isArray(item?.parameters)
                ? item.parameters
                  .map((p) => ({
                    key: String(p?.key || '').trim(),
                    label: String(p?.label || p?.key || '').trim(),
                  }))
                  .filter((p) => p.key)
                : undefined,
              submodes: Array.isArray(item?.submodes)
                ? item.submodes
                  .map((submode) => ({
                    id: String(submode?.id || '').trim(),
                    name: String(submode?.name || submode?.id || '').trim(),
                    description: String(submode?.description || '').trim() || undefined,
                  }))
                  .filter((submode) => submode.id)
                : undefined,
            }))
            .filter((item: { id: string }) => item.id),
        );
      } catch {
        if (!cancelled) setFaultModeOptions([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [dataset]);

  const faultModeGuideGroups = useMemo(
    () => buildFaultModeGuideGroups(dataset?.cases || [], faultModeOptions),
    [dataset?.cases, faultModeOptions],
  );

  const loadFullDataset = async (): Promise<AgentDataset> => {
    if(assetView&&dataset){const content=!historical&&assetView.draft?assetView.draft.content:assetView.selectedVersion.content;return {...dataset,...content} as unknown as AgentDataset;}
    if (!user || !id) throw new Error('缺少数据集信息');
    if (fullDatasetRef.current) return fullDatasetRef.current;
    const res = await apiFetch(`/api/agent-datasets/${id}?user=${encodeURIComponent(user)}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error || '完整数据加载失败');
    const full = captureDatasetSnapshot(data as AgentDataset, res.headers);
    fullDatasetRef.current = full;
    return full;
  };

  const loadFullCase = async (caseId: string): Promise<DatasetCase & DatasetSnapshotVersion> => {
    if(assetView){const full=await loadFullDataset();const item=full.cases.find(c=>c.id===caseId);if(!item)throw new Error('Case不存在');return { ...item, _storageEtag: full._storageEtag };}
    if (!user || !id) throw new Error('缺少数据集信息');
    const res = await apiFetch(
      `/api/agent-datasets/${id}?user=${encodeURIComponent(user)}&view=case&caseId=${encodeURIComponent(caseId)}`,
    );
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error || '完整数据项加载失败');
    return captureDatasetSnapshot(data as DatasetCase, res.headers);
  };

  useEffect(() => {
    void Promise.resolve().then(() => load());
  }, [load]);

  // ?case=<id> 处理: dataset 加载完后滚到目标行 + 短暂高亮 (1.8s)
  useEffect(() => {
    if (!highlightCaseId || !dataset || dataset.cases.length === 0) return;
    const exists = dataset.cases.some(c => c.id === highlightCaseId);
    if (!exists) return;
    // 用 rAF 让 DOM 渲染完再 query, 避免拿不到 node
    const tid = setTimeout(() => {
      const el = document.getElementById(`case-${highlightCaseId}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        setHighlightActive(true);
        setTimeout(() => setHighlightActive(false), 1800);
      }
    }, 100);
    return () => clearTimeout(tid);
  }, [highlightCaseId, dataset]);

  const persistCases = async (cases: DatasetCase[], snapshot: AgentDataset, changedIds: string[], ...sources: DatasetSnapshotVersion[]): Promise<boolean> => {
    if (!user || !dataset) return false;
    if (isReadOnly) {
      setError('内置可靠性评测集由系统维护，不可编辑');
      return false;
    }
    setSaving(true);
    setError('');
    try {
      const payload = {
        user,
        id: snapshot.id,
        fields: snapshot.generationSource === 'trace' ? snapshot.fields : withEvaluatorCatalogFields(snapshot.fields, cases),
        cases: cases.map(item => ({
          id: item.id,
          input: fieldText(item, 'input').trim(),
          expectedOutput: fieldText(item, 'reference_output').trim(),
          evaluationFocus: item.evaluationFocus?.trim() || '',
          tags: item.tags || [],
          trajectory: snapshot.datasetKind === 'trajectory'
            ? (snapshot.fields.some(field => field.key === 'trace') ? fieldText(item, 'trace') : fieldText(item, 'trajectory')).trim()
            : '',
          values: Object.fromEntries(
            Object.entries(item.values || {}).map(([key, value]) => [
              key,
              typeof value === 'string' && snapshot.generationSource !== 'trace' ? value.trim() : value,
            ]),
          ),
          source: item.source,
          traceSource: item.traceSource,
          ...(item.turns?{turns:item.turns}:{}),
        })),
      };
      const writeHeaders=datasetWriteHeaders(snapshot,...sources);
      if(assetView&&apiKey){
        let draft:AssetVersionView['draft']=assetView.draft;
        if(!draft)({draft}=await evaluationAssetRequest<{draft:NonNullable<AssetVersionView['draft']>}>(apiKey,{body:{action:'draft-create',kind:'dataset',businessId:dataset.id,expectedEtag:snapshot._storageEtag}}));
        const desired=new Map(payload.cases.map(item=>[item.id,item]));
        const ids=changedIds||[...new Set([...(draft!.content.cases as DatasetCase[]).map(item=>item.id),...desired.keys()])];
        for(const caseId of ids){
          const next:{draft:NonNullable<AssetVersionView['draft']>}=await evaluationAssetRequest<{draft:NonNullable<AssetVersionView['draft']>}>(apiKey,{body:{action:'case-save',kind:'dataset',businessId:dataset.id,expectedEtag:snapshot._storageEtag,caseId,case:desired.get(caseId)||null,revision:draft!.revision}});
          draft=next.draft;setAssetView(view=>view?{...view,draft:next.draft}:view);setViewDraft(true);
        }
        setAssetView({...assetView,draft});setViewDraft(true);setVersionRevision(v=>v+1);setRowEditor(null);return true;
      }
      const res = await apiFetch('/api/agent-datasets', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...writeHeaders },
        body: JSON.stringify(payload),
      });
      const result = await res.json();
      if (!res.ok || !result?.success) {
        throw new Error(result?.error?.message || result?.error || '保存失败');
      }
      await load();
      setRowEditor(null);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败');
      return false;
    } finally {
      setSaving(false);
    }
  };

  const openAdd = () => {
    if (isReadOnly || !dataset) return;
    setConversationValid(true);
    setToolCatalogValid(true);
    setRowEditor({ mode: 'add', row: createEmptyCase(), snapshot: dataset, _storageEtag: dataset._storageEtag });
  };

  const openFieldEditor = () => {
    fieldEditorSnapshot.current = dataset;
    setFieldDraft({ label: '', type: 'text' });
    setFieldError('');
    setFieldEditorOpen(true);
  };

  const closeFieldEditor = () => {
    setFieldEditorOpen(false);
    setFieldDraft({ label: '', type: 'text' });
    setFieldError('');
  };

  const openEdit = async (row: DatasetCase) => {
    if (isReadOnly || !dataset) return;
    setViewDraft(true);setConversationValid(true);setToolCatalogValid(true);
    setSaving(true);
    setError('');
    try {
      const fullRow = await loadFullCase(row.id);
      setRowEditor({ mode: 'edit', row: { ...fullRow, values: { ...(fullRow.values || {}) } }, snapshot: dataset, _storageEtag: fullRow._storageEtag });
    } catch (e) {
      setError(e instanceof Error ? e.message : '完整数据加载失败');
    } finally {
      setSaving(false);
    }
  };

  const persistFields = async (fields: DatasetField[], snapshot: AgentDataset) => {
    if(assetView?.draft){setError('请先发布或放弃Case草稿，再保存字段变更');return false;}
    if (!user || !dataset) return false;
    if (isReadOnly) {
      setError('内置可靠性评测集由系统维护，不可编辑');
      return false;
    }
    setSaving(true);
    setError('');
    try {
      const res = await apiFetch('/api/agent-datasets', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...datasetWriteHeaders(snapshot) },
        body: JSON.stringify({ user, id: snapshot.id, fields }),
      });
      const result = await res.json();
      if (!res.ok || !result?.success) throw new Error(result?.error || '字段保存失败');
      await load();
      setVersionId('');setAssetView(null);setVersionStatus('loading');setVersionRevision(value=>value+1);
      return true;
    } catch (e) {
      const message = e instanceof Error ? e.message : '字段保存失败';
      setError(message);
      setFieldError(message);
      return false;
    } finally {
      setSaving(false);
    }
  };

  const addField = async () => {
    if (dataset?.generationSource === 'trace') return;
    const snapshot = fieldEditorSnapshot.current;
    if (!dataset || !snapshot) return;
    const label = fieldDraft.label.trim();
    if (!label) {
      setFieldError('请输入字段名称');
      return;
    }
    if (snapshot.fields.some(field => field.label.trim().toLocaleLowerCase() === label.toLocaleLowerCase())) {
      setFieldError('字段名称已存在');
      return;
    }
    const catalogKey = evaluatorCatalogFieldKeyFromLabel(label);
    if (catalogKey && snapshot.fields.some(field => field.key === catalogKey)) {
      setFieldError(`${catalogKey} 已存在`);
      return;
    }
    const key = catalogKey ?? nextDatasetFieldKey(snapshot.fields.map(field => field.key));
    const ok = await persistFields([
      ...snapshot.fields,
      catalogKey
        ? createEvaluatorCatalogField(catalogKey, label)
        : { id: safeUUID(), key, label, type: fieldDraft.type },
    ], snapshot);
    if (ok) {
      closeFieldEditor();
    }
  };

  const setEditorFieldValue = (field: DatasetField, value: unknown) => {
    if (!rowEditor) return;
    const values = { ...(rowEditor.row.values || {}), [field.key]: value };
    setRowEditor({ ...rowEditor, row: { ...rowEditor.row, values } });
  };

  const removeRow = async (rowId: string) => {
    if (!dataset) return;
    if (isReadOnly) return;
    try {
      const full = await loadFullDataset();
      await persistCases(full.cases.filter(c => c.id !== rowId), dataset, [rowId], full);
    } catch (e) {
      setError(e instanceof Error ? e.message : '完整数据加载失败');
    }
  };

  const saveRowFromModal = async () => {
    if (!rowEditor || !dataset || saving || !toolCatalogValid) return;
    if (dataset.generationSource === 'trace' && (!fieldText(rowEditor.row, 'input').trim() || !fieldText(rowEditor.row, 'reference_output').trim())) { toast.error('input 与 reference_output 均为必填'); return; }
    if (!hasMeaningfulDatasetCaseValue(rowEditor.row, dataset.fields)) {
      toast.error('请至少填写一个字段');
      return;
    }
    const { mode } = rowEditor;
    const values = { ...(rowEditor.row.values || {}) };
    for (const field of dataset.fields) {
      const value = values[field.key];
      if (field.type === 'number') {
        try {
          values[field.key] = parseDatasetNumberValue(value);
        } catch {
          toast.error(`${field.label} 不是有效的数字`);
          return;
        }
        continue;
      }
      if (field.type !== 'json' || typeof value !== 'string' || !value.trim()) continue;
      try {
        values[field.key] = JSON.parse(value);
      } catch {
        toast.error(`${field.label} 不是有效的 JSON`);
        return;
      }
    }
    let row={...rowEditor.row,values};
    try{
      if(row.turns){
        row=projectConversationCase({...row,input:fieldText(row,'input'),expectedOutput:fieldText(row,'reference_output'),turns:normalizeConversationTurns(row)});
        row.values={...row.values,input:row.input,reference_output:row.expectedOutput};
      }
    }catch(e){setError(e instanceof Error?e.message:'逐轮配置无效');return;}
    if(!conversationValid){setError('请修正逐轮规则中的无效值');return;}
    setSaving(true);
    try {
      const full = await loadFullDataset();
      const next =
        mode === 'add'
          ? [...full.cases, row]
          : full.cases.map(c => (c.id === row.id ? row : c));
      await persistCases(next, rowEditor.snapshot, [row.id], full, rowEditor);
    } catch (e) {
      setError(e instanceof Error ? e.message : '完整数据加载失败');
    } finally {
      setSaving(false);
    }
  };

  const datasetVersionAction=async(action:'dataset-publish'|'draft-discard'|'case-revert',caseId?:string)=>{
    if(!apiKey||!assetView?.draft||!dataset||saving)return;
    if(action==='draft-discard'&&!window.confirm('放弃全部Case草稿修改？已发布版本不受影响。'))return;
    setSaving(true);setError('');
    try{
      const response=await evaluationAssetRequest<{version?:{id:string;version:number}}>(apiKey,{body:{action,kind:'dataset',businessId:dataset.id,revision:assetView.draft.revision,caseId,note:'发布Case修改'}});
      if(response.version){setVersionId(response.version.id);toast.success(`已发布 v${response.version.version}`);}
      setVersionRevision(v=>v+1);await load();
    }catch(e){setError(e instanceof Error?e.message:'版本操作失败');}finally{setSaving(false);}
  };

  const closeBatchModal = () => {
    setBatchModalOpen(false);
    setBatchModalError('');
    setBatchPasteText('');
    setBatchFile(null);
    setBatchImportMethod('paste');
    setBatchDropActive(false);
    if (batchFileInputRef.current) batchFileInputRef.current.value = '';
  };

  const runBatchImport = async () => {
    const snapshot = batchSnapshot.current;
    if (!dataset || !snapshot || !user || saving) return;
    if (isReadOnly) {
      setBatchModalError('内置可靠性评测集由系统维护，不可导入数据');
      return;
    }
    setBatchModalError('');
    setSaving(true);
    try {
      let text = '';
      if (batchImportMethod === 'paste') {
        text = batchPasteText;
        if (!text.trim()) {
          setBatchModalError('请先粘贴 JSON 或 CSV 内容');
          return;
        }
        const result = snapshot.generationSource === 'trace' ? parseTraceBatch(text) : parseBatchAuto(text, snapshot.datasetKind);
        if (result.cases.length === 0) {
          setBatchModalError(result.message || '未能解析出有效数据');
          return;
        }
        const full = await loadFullDataset();
        const merged = [...full.cases, ...result.cases];
        const ok = await persistCases(merged, snapshot, result.cases.map(item => item.id), full);
        if (!ok) {
          setBatchModalError('保存失败，请查看上方错误提示');
          return;
        }
        closeBatchModal();
        return;
      }

      if (!batchFile) {
        setBatchModalError('请选择要上传的文件');
        return;
      }
      text = await readFileAsText(batchFile);
      const result = snapshot.generationSource === 'trace' ? parseTraceBatch(text) : parseBatchFromFileContent(text, batchFile.name, snapshot.datasetKind);
      if (result.cases.length === 0) {
        setBatchModalError(result.message || '未能解析出有效数据');
        return;
      }
      const full = await loadFullDataset();
      const merged = [...full.cases, ...result.cases];
      const ok = await persistCases(merged, snapshot, result.cases.map(item => item.id), full);
      if (!ok) {
        setBatchModalError('保存失败，请查看上方错误提示');
        return;
      }
      // 一次导入记 1 次，不按样本数重复；与编辑样本共用 PATCH 接口，
      // 服务端无从区分，因此在这个只有导入会走到的分支上报。
      reportClientUsage('dataset', 'dataset.import');
      closeBatchModal();
    } catch (e) {
      setBatchModalError(e instanceof Error ? e.message : '导入失败');
    } finally {
      setSaving(false);
    }
  };

  if (!user) {
    return <div className="loading">请先登录</div>;
  }

  if (loading) {
    return <div className="loading">加载数据项...</div>;
  }

  if (error && !dataset) {
    return (
      <div style={{ padding: 22 }}>
        <p style={{ color: 'var(--error)' }}>{error}</p>
        <Link href="/dataset" className="ai-btn-s" style={{ display: 'inline-block', marginTop: 12 }}>
          返回评测集列表
        </Link>
      </div>
    );
  }

  if (!dataset) return null;

  const isTraj = dataset.datasetKind === 'trajectory';
  const isReliability = dataset.datasetKind === 'reliability';
  const isBenchmark = dataset.datasetKind === 'benchmark';
  const isHarbor = isBenchmark && dataset.benchmark?.adapterKey === 'harbor';
  const selectedTab = isReliability ? activeTab : 'items';
  const catalogDraftKey = evaluatorCatalogFieldKeyFromLabel(fieldDraft.label);

  return (
    <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      <div
        style={{
          padding: '14px 22px 10px',
          borderBottom: '1px solid var(--border)',
          background: 'var(--background)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 8 }}>
          <button type="button" className="ai-btn-s" onClick={() => router.push('/dataset')}>
            ← 返回
          </button>
          <span style={{ color: 'var(--foreground-muted)' }}>/</span>
          <h1 style={{ margin: 0, fontSize: 18, fontWeight: 600, color: 'var(--foreground)' }}>{dataset.name}</h1>
          {isDatasetPublished(dataset) ? (
            <span
              style={{
                fontSize: 11,
                fontWeight: 600,
                padding: '3px 10px',
                borderRadius: 999,
                background: 'rgba(34, 197, 94, 0.14)',
                color: '#15803d',
              }}
            >
              已发布
            </span>
          ) : (
            <span
              style={{
                fontSize: 11,
                fontWeight: 600,
                padding: '3px 10px',
                borderRadius: 999,
                background: 'rgba(245, 158, 11, 0.18)',
                color: '#c2410c',
              }}
            >
              迭代中
            </span>
          )}
          <span className="ai-badge ai-badge-gr">
            {isBenchmark ? 'Benchmark 数据集' : isTraj ? '轨迹评测集' : isReliability ? '可靠性评测集' : '理想输出评测集'}
          </span>
          {isReadOnly && (
            <span className={styles.readOnlyBadge} title={historical ? '历史版本只读' : versionStatus==='loading'?'正在加载版本':versionStatus==='error'?'版本加载失败，请刷新':isBenchmark ? '内容由 Benchmark 导入流程维护' : '内容由系统故障目录统一维护'}>
              只读
            </span>
          )}
        </div>
        <div className="mb-2 flex flex-wrap items-center gap-3">
          <AssetVersionPicker kind="dataset" businessId={id} value={versionId||undefined} revision={versionRevision} onStatus={setVersionStatus} onLoad={setAssetView} onChange={(version)=>{setVersionId(version.id);setViewDraft(false);setRowEditor(null);}}/>
          {assetView?.draft&&!historical&&<><span className="text-xs text-foreground-muted">草稿基于 v{assetView.draft.baseVersion}，保存草稿后需发布才用于新实验</span><button type="button" className="ai-btn-s" onClick={()=>setViewDraft(v=>!v)}>{viewDraft?'查看已发布内容':'继续编辑草稿'}</button><button type="button" className="ai-btn-p" disabled={saving} onClick={()=>void datasetVersionAction('dataset-publish')}>发布为新版本</button><button type="button" className="ai-btn-s" disabled={saving} onClick={()=>void datasetVersionAction('draft-discard')}>放弃草稿</button></>}
          {historical&&<span className="text-xs text-foreground-muted">历史版本只读，请选择最新版编辑</span>}
        </div>
        <div style={{ fontSize: 12, color: 'var(--foreground-muted)' }}>
          更新于 {formatDateFull(dataset.updatedAt)} · 共 {dataset.cases.length} 条数据项
        </div>
      </div>

      <div style={{ padding: '12px 22px', flex: 1, overflow: 'auto' }}>
        {error && (
          <div
            style={{
              border: '1px solid var(--error-subtle-border)',
              background: 'var(--error-subtle)',
              color: 'var(--error)',
              padding: 10,
              borderRadius: 8,
              marginBottom: 12,
            }}
          >
            {error}
          </div>
        )}

        <div className={styles.tableShell}>
          <div className={styles.tableToolbar}>
            <div className={styles.tabList} role="tablist" aria-label="数据集详情">
              <button
                type="button"
                role="tab"
                aria-selected={selectedTab === 'items'}
                className={`${styles.tabButton} ${selectedTab === 'items' ? styles.tabButtonActive : ''}`}
                onClick={() => setActiveTab('items')}
              >
                数据项
                <span className={styles.toolbarMeta}>{dataset.cases.length} 条</span>
              </button>
              {isReliability && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={selectedTab === 'fault-modes'}
                  className={`${styles.tabButton} ${selectedTab === 'fault-modes' ? styles.tabButtonActive : ''}`}
                  onClick={() => setActiveTab('fault-modes')}
                >
                  故障模式说明
                </button>
              )}
            </div>
            {selectedTab === 'items' && <div className={styles.toolbarRight}>
              <button
                type="button"
                className={styles.refreshGhost}
                onClick={openFieldEditor}
                disabled={saving || isReadOnly || dataset.generationSource === 'trace'}
                title={dataset.generationSource === 'trace' ? 'Trace 数据集固定为双字段' : isReadOnly ? '内置可靠性评测集不可新增字段' : '新增字段'}
              >
                <Plus size={15} aria-hidden />
                新增字段
              </button>
              <button type="button" className={styles.refreshGhost} onClick={() => void load()} disabled={saving}>
                <IconRefresh />
                刷新
              </button>
              <div className={styles.addSplit} role="group" aria-label="添加数据">
                <button
                  type="button"
                  className={styles.addSplitSecondary}
                  disabled={saving || isReadOnly}
                  title={isReadOnly ? '内置可靠性评测集不可导入数据' : '批量导入'}
                  onClick={() => {
                    setBatchModalError('');
                    setBatchModalOpen(true);
                  }}
                >
                  <IconUploadTray />
                  批量导入
                </button>
                <button
                  type="button"
                  className={styles.addSplitPrimary}
                  onClick={openAdd}
                  disabled={saving || isReadOnly}
                  title={isReadOnly ? '内置可靠性评测集不可添加数据' : '单个添加'}
                >
                  <IconPlusSm />
                  单个添加
                </button>
              </div>
            </div>}
          </div>

          {assetView?.draft&&!historical&&<div className="flex flex-wrap gap-2 text-xs">{((assetView.selectedVersion.content.cases||[]) as DatasetCase[]).filter(original=>!((assetView.draft!.content.cases||[]) as DatasetCase[]).some(current=>current.id===original.id)).map(original=><span key={original.id} className="rounded border border-border px-2 py-1">草稿已删除：{shorten(original.input||original.id,40)} <button type="button" className="text-primary" disabled={saving} onClick={()=>void datasetVersionAction('case-revert',original.id)}>恢复此Case</button></span>)}</div>}
          {isHarbor ? (
            <HarborTaskTable key={dataset.id} cases={dataset.cases} highlightedId={highlightActive ? highlightCaseId : ''} />
          ) : selectedTab === 'items' ? <div className={styles.tableScroll}>
            <table className={`${styles.dataTable} ${styles.itemsTable} ${assetView?.draft&&!historical?styles.itemsTableDraft:''}`}>
              <thead>
                <tr>
                  <th>ID</th>
                  {!isBenchmark&&!isReliability&&<th>类别</th>}
                  {dataset.fields.map(field => (
                    <th
                      key={field.id}
                      title={field.description || undefined}
                      style={field.width ? { width: field.width, minWidth: field.width } : undefined}
                    >
                      {field.label}
                    </th>
                  ))}
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {dataset.cases.length === 0 ? (
                  <tr>
                    <td colSpan={dataset.fields.length + (isBenchmark||isReliability?2:3)} style={{ padding: 36, textAlign: 'center', color: 'var(--foreground-muted)' }}>
                      暂无数据，使用右侧「批量导入」或「单个添加」录入。
                    </td>
                  </tr>
                ) : (
                  dataset.cases.map(row => {
                    const isHighlighted = highlightActive && row.id === highlightCaseId;
                    return (
                    <tr
                      key={row.id}
                      id={`case-${row.id}`}
                      data-case-row={row.id}
                      style={isHighlighted ? {
                        background: 'rgba(37,99,235,0.12)',
                        transition: 'background 0.4s ease',
                      } : { transition: 'background 0.4s ease' }}
                    >
                      <td title={row.id}>
                        <span className={styles.idTag}>{shorten(row.id, 10)}</span>
                      </td>
                      {!isBenchmark&&!isReliability&&<td>{row.turns&&row.turns.length>1?'多轮':'单轮'}</td>}
                      {dataset.fields.map(field => {
                        const fullText = displayFieldText(row, field);
                        const displayText = field.key === 'fault_injection_type' && isReliability
                          ? formatFaultInjectionType(row, fullText)
                          : fullText;
                        const isTrajectoryField = ['trace', 'trajectory'].includes(field.key.trim().toLocaleLowerCase());
                        const displayType = field.displayType || field.type;
                        return (
                        <TooltipCell
                          key={field.id}
                          shortText={truncateBenchmarkText(
                            displayText || '—',
                            field.truncate || (field.type === 'json' ? 40 : 80),
                          )}
                          fullText={displayText}
                          tdStyle={{
                            width: field.width,
                            minWidth: field.width,
                            maxWidth: field.width || (field.type === 'json' ? 220 : 260),
                            ...(['code', 'json'].includes(displayType) ? { fontFamily: 'var(--font-mono, ui-monospace, monospace)', fontSize: 12 } : {}),
                            ...(displayType === 'number' ? { textAlign: 'right', fontVariantNumeric: 'tabular-nums' } : {}),
                            ...(isTrajectoryField && !isReadOnly ? { cursor: 'pointer', color: 'var(--primary)' } : {}),
                          }}
                          onClick={isTrajectoryField && !isReadOnly ? () => void openEdit(row) : undefined}
                        />
                        );
                      })}
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <div className={styles.rowActions}>
                        <button
                          type="button"
                          className={styles.linkBtn}
                          onClick={() => void openEdit(row)}
                          disabled={saving || isReadOnly}
                          title={isReadOnly ? '内置可靠性评测集不可编辑' : '编辑数据项'}
                        >
                          编辑
                        </button>
                        <button
                          type="button"
                          className={styles.linkBtnDanger}
                          onClick={() => void removeRow(row.id)}
                          disabled={isReadOnly}
                          title={isReadOnly ? '内置可靠性评测集不可删除数据项' : '删除数据项'}
                        >
                          删除
                        </button>
                        {assetView?.draft&&!historical&&<button type="button" className={styles.linkBtn} disabled={saving} title="撤销这条 Case 的未发布修改，恢复已发布内容；草稿新增的 Case 将撤销新增。其他 Case 不受影响。" onClick={()=>void datasetVersionAction('case-revert',row.id)}>撤销修改</button>}
                        </div>
                      </td>
                    </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div> : (
            <div className={styles.guidePanel}>
              <div className={styles.guideIntro}>
                每条可靠性数据对应一个“故障模式 × 子模式”。运行实验时，系统按照对应注入方式制造故障，并观察 Agent 是否能够检测、处置或恢复。
              </div>
              <div className={styles.tableScroll}>
                <table className={`${styles.dataTable} ${styles.guideTable}`}>
                  <thead>
                    <tr>
                      <th>故障模式</th>
                      <th>子模式</th>
                      <th>注入方式</th>
                      <th>说明</th>
                    </tr>
                  </thead>
                  <tbody>
                    {faultModeGuideGroups.length === 0 ? (
                      <tr>
                        <td colSpan={4} className={styles.emptyCell}>当前数据集暂无可说明的故障模式。</td>
                      </tr>
                    ) : faultModeGuideGroups.map(group => group.submodes.map((submode, index) => (
                      <tr key={`${group.id}:${submode.id || 'default'}`}>
                        {index === 0 && (
                          <td rowSpan={group.submodes.length} className={styles.faultGroupCell}>
                            <div className={styles.faultModeName}>{group.name}</div>
                            <div className={styles.faultModeSummary}>{group.description || '—'}</div>
                          </td>
                        )}
                        <td className={styles.submodeCell}>{submode.name}</td>
                        {index === 0 && (
                          <td rowSpan={group.submodes.length} className={styles.faultGroupCell}>
                            <span className={styles.methodBadge}>{group.injectionMethodLabel || '—'}</span>
                          </td>
                        )}
                        <td className={styles.descriptionCell}>{submode.description || '—'}</td>
                      </tr>
                    )))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>

      {batchModalOpen && (
        <div
          role="presentation"
          className={styles.modalBackdrop}
          onMouseDown={event => {
            if (event.button === 0 && event.target === event.currentTarget && !saving) closeBatchModal();
          }}
        >
          <div
            role="dialog"
            aria-modal
            aria-labelledby="batch-import-title"
            className={styles.modalPanel}
          >
            <div className={styles.modalHeader}>
              <div className={styles.modalTitleWrap}>
                <div id="batch-import-title" className={styles.modalTitle}>
                  批量导入测试用例
                </div>
                <p className={styles.modalSubtitle}>JSON 数组或 CSV，一键合并进当前数据集</p>
              </div>
              <button
                type="button"
                className={styles.modalClose}
                aria-label="关闭"
                disabled={saving}
                onClick={() => closeBatchModal()}
              >
                ×
              </button>
            </div>

            <div className={styles.modalBody}>
              <div className={styles.segmented} role="tablist" aria-label="导入方式">
                <button
                  type="button"
                  role="tab"
                  aria-selected={batchImportMethod === 'paste'}
                  className={`${styles.segmentedBtn} ${batchImportMethod === 'paste' ? styles.segmentedBtnActive : ''}`}
                  disabled={saving}
                  onClick={() => {
                    setBatchImportMethod('paste');
                    setBatchModalError('');
                  }}
                >
                  JSON / CSV 文本
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={batchImportMethod === 'file'}
                  className={`${styles.segmentedBtn} ${batchImportMethod === 'file' ? styles.segmentedBtnActive : ''}`}
                  disabled={saving}
                  onClick={() => {
                    setBatchImportMethod('file');
                    setBatchModalError('');
                  }}
                >
                  文件上传
                </button>
              </div>

              {batchImportMethod === 'paste' ? (
                <textarea
                  className={styles.batchTextarea}
                  value={batchPasteText}
                  onChange={e => setBatchPasteText(e.target.value)}
                  placeholder={BATCH_JSON_PLACEHOLDER}
                  spellCheck={false}
                  disabled={saving}
                />
              ) : (
                <div>
                  <input
                    ref={batchFileInputRef}
                    type="file"
                    accept=".json,.csv,.txt,text/csv,application/json"
                    disabled={saving}
                    style={{ display: 'none' }}
                    onChange={e => setBatchFile(e.target.files?.[0] ?? null)}
                  />
                  <div
                    role="button"
                    tabIndex={0}
                    className={`${styles.dropZone} ${batchDropActive ? styles.dropZoneActive : ''} ${saving ? styles.dropZoneDisabled : ''}`}
                    onClick={() => !saving && batchFileInputRef.current?.click()}
                    onKeyDown={e => {
                      if (!saving && (e.key === 'Enter' || e.key === ' ')) {
                        e.preventDefault();
                        batchFileInputRef.current?.click();
                      }
                    }}
                    onDragEnter={e => {
                      e.preventDefault();
                      e.stopPropagation();
                      if (!saving) setBatchDropActive(true);
                    }}
                    onDragOver={e => {
                      e.preventDefault();
                      e.stopPropagation();
                    }}
                    onDragLeave={e => {
                      e.preventDefault();
                      e.stopPropagation();
                      setBatchDropActive(false);
                    }}
                    onDrop={e => {
                      e.preventDefault();
                      e.stopPropagation();
                      setBatchDropActive(false);
                      if (saving) return;
                      const f = e.dataTransfer.files?.[0];
                      if (f) setBatchFile(f);
                    }}
                  >
                    <div className={styles.dropZoneIcon} aria-hidden>
                      <IconUploadTray size={22} />
                    </div>
                    <p className={styles.dropZoneTitle}>点击选择或拖拽文件到此处</p>
                    <p className={styles.dropZoneHint}>{dataset.generationSource === 'trace' ? '支持 .json、.csv、.txt · CSV 须有双字段表头' : '支持 .json、.csv、.txt · 单行表头可选'}</p>
                    {batchFile ? <div className={styles.dropZoneFileName}>{batchFile.name}</div> : null}
                  </div>
                </div>
              )}

              <div className={styles.hintCard}>
                {dataset.generationSource === 'trace' ? <>每条仅包含必填文本 <strong>input</strong> 与 <strong>reference_output</strong>。支持 JSON 数组或带这两个表头的 CSV；保留正文中的空白与换行。</> : <>
                自动识别字段：<strong>input</strong> 与 <strong>expected_output</strong>（兼容 <strong>output</strong>、
                reference_output 等）。内容以 <strong>[</strong> 开头按 JSON，否则按 CSV。轨迹集可含{' '}
                <strong>trajectory</strong> 或 CSV 第三列。JSON 中的 <strong>available_tools</strong> 与{' '}
                <strong>available_skills</strong> 会自动新增为目录字段。
                </>}
              </div>

              {batchModalError ? <div className={styles.modalError}>{batchModalError}</div> : null}
            </div>

            <div className={styles.modalFooter}>
              <button type="button" className={styles.btnGhost} disabled={saving} onClick={() => closeBatchModal()}>
                取消
              </button>
              <button type="button" className={styles.btnPrimary} disabled={saving} onClick={() => void runBatchImport()}>
                {saving ? '导入中…' : '开始导入'}
              </button>
            </div>
          </div>
        </div>
      )}

      {fieldEditorOpen && (
        <div
          role="presentation"
          className={styles.modalBackdrop}
          onMouseDown={event => {
            if (event.button === 0 && event.target === event.currentTarget && !saving) closeFieldEditor();
          }}
        >
          <div role="dialog" aria-modal aria-labelledby="add-field-title" className={styles.modalPanel}>
            <div className={styles.modalHeader}>
              <div id="add-field-title" className={styles.modalTitle}>新增字段</div>
            </div>
            <div className={styles.modalBody} style={{ display: 'grid', gap: 14 }}>
              <label style={{ display: 'grid', gap: 5 }}>
                <span style={{ fontSize: 12, color: 'var(--foreground-muted)' }}>字段名称</span>
                <Input
                  value={fieldDraft.label}
                  onChange={e => {
                    const label = e.target.value;
                    setFieldDraft({
                      label,
                      type: evaluatorCatalogFieldKeyFromLabel(label) ? 'json' : fieldDraft.type,
                    });
                  }}
                  placeholder="如 available_tools 或 可用 Tool"
                />
              </label>
              <div style={{ display: 'grid', gap: 5 }}>
                <span style={{ fontSize: 12, color: 'var(--foreground-muted)' }}>字段类型</span>
                <Select
                  modal={false}
                  value={catalogDraftKey ? 'json' : fieldDraft.type}
                  onChange={type => {
                    if (!catalogDraftKey) setFieldDraft({ ...fieldDraft, type });
                  }}
                  options={[
                    { value: 'text', label: '文本' },
                    { value: 'number', label: '数字' },
                    { value: 'boolean', label: '布尔值' },
                    { value: 'json', label: 'JSON' },
                  ]}
                  size="md"
                  className="w-full justify-between"
                  contentClassName="z-[1200]"
                  aria-label="字段类型"
                />
              </div>
              {catalogDraftKey && (
                <div style={{ fontSize: 12, lineHeight: 1.6, color: 'var(--foreground-secondary)' }}>
                  将识别为 <code>{catalogDraftKey}</code>，并固定使用 JSON 类型，供工具类评估器读取。
                </div>
              )}
              {fieldError && <div className={styles.modalError}>{fieldError}</div>}
            </div>
            <div className={styles.modalFooter}>
              <button type="button" className={styles.btnGhost} onClick={closeFieldEditor} disabled={saving}>取消</button>
              <button type="button" className={styles.btnPrimary} onClick={() => void addField()} disabled={saving}>{saving ? '保存中…' : '新增'}</button>
            </div>
          </div>
        </div>
      )}

      {rowEditor && (
        <div
          role="presentation"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1000,
            background: 'rgba(0,0,0,0.45)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 20,
          }}
          onMouseDown={event => {
            if (event.button === 0 && event.target === event.currentTarget && !saving) setRowEditor(null);
          }}
        >
          <div className="ai-card" style={{ width: '100%', maxWidth: rowEditor.row.turns?840:560, maxHeight: '90vh', overflowY: 'auto', padding: 16 }}>
            <div style={{ fontWeight: 600, marginBottom: 12 }}>{rowEditor.mode === 'add' ? '添加数据' : '编辑数据'}</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {dataset.fields.map(field => (
                <div key={field.id} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <span style={{ fontSize: 11, color: 'var(--foreground-muted)' }}>{field.label} · {field.key}</span>
                  {field.key === 'available_tools' ? (
                    <ToolCatalogEditor key={rowEditor.row.id + field.id} value={fieldValue(rowEditor.row, field.key)} onChange={value => setEditorFieldValue(field, value)} onValid={setToolCatalogValid}/>
                  ) : field.type === 'boolean' ? (
                    <input
                      type="checkbox"
                      aria-label={`${field.label} · ${field.key}`}
                      checked={Boolean(fieldValue(rowEditor.row, field.key))}
                      onChange={e => setEditorFieldValue(field, e.target.checked)}
                      style={{ width: 18, height: 18 }}
                    />
                  ) : field.key === 'fault_injection_type' && isReliability ? (
                    <Select
                      modal={false}
                      contentClassName="z-[1200]"
                      value={fieldText(rowEditor.row, field.key)}
                      onChange={value => setEditorFieldValue(field, value)}
                      options={[
                        { value: '', label: '选择故障模式…' },
                        ...faultModeOptions.map(option => ({
                          value: option.id,
                          label: option.injectionMethodLabel
                            ? `${option.name} · ${option.injectionMethodLabel}`
                            : option.name,
                        })),
                      ]}
                      aria-label="故障注入类型"
                    />
                  ) : (
                    <textarea
                      aria-label={`${field.label} · ${field.key}`}
                      value={fieldText(rowEditor.row, field.key)}
                      onChange={e => setEditorFieldValue(field, e.target.value)}
                      rows={field.type === 'json' ? 6 : 3}
                      disabled={Boolean(rowEditor.row.turns)&&['input','reference_output'].includes(field.key)}
                      spellCheck={field.type !== 'json'}
                      placeholder={field.key === 'trajectory' ? TRAJECTORY_PLACEHOLDER : undefined}
                      style={{
                        fontFamily: field.type === 'json' ? 'ui-monospace, monospace' : undefined,
                        borderRadius: 7,
                        border: '1px solid var(--input-border)',
                        padding: 8,
                        fontSize: field.type === 'json' ? 12 : 14,
                      }}
                    />
                  )}
                </div>
              ))}
            </div>
            {assetView&&!isBenchmark&&!isReliability&&<div className="mt-4 grid gap-3">
              <label className="text-sm"><input type="checkbox" checked={Boolean(rowEditor.row.turns)} onChange={event=>{
                setConversationValid(true);
                setRowEditor({...rowEditor,row:{...rowEditor.row,turns:event.target.checked?[newConversationTurn(fieldText(rowEditor.row,'input'),fieldText(rowEditor.row,'reference_output'))]:undefined}});
              }}/> 配置逐轮对话与业务规则</label>
              {rowEditor.row.turns&&<ConversationEditor turns={rowEditor.row.turns} onChange={turns=>setRowEditor({...rowEditor,row:{...rowEditor.row,turns,input:turns[0].input,expectedOutput:turns.at(-1)!.expectedOutput,values:{...rowEditor.row.values,input:turns[0].input,reference_output:turns.at(-1)!.expectedOutput}}})} onValid={setConversationValid}/>}
            </div>}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
              <button type="button" className="ai-btn-s" onClick={() => setRowEditor(null)} disabled={saving}>
                取消
              </button>
              <button type="button" className="ai-btn-p" onClick={() => void saveRowFromModal()} disabled={saving||!conversationValid||!toolCatalogValid}>
                {saving ? '保存中…' : assetView?'保存草稿':'保存'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
