'use client';
import { readCaseDiagnosisContext } from '../../../../../../../packages/core/diagnosis/interfaces/case-diagnosis-context';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { diagnosisReportHref } from '@/lib/modules/diagnosis/diagnosis-navigation';
import { Loader2, RotateCw, Square } from 'lucide-react';
import Link from 'next/link';
import { Button } from '@/components/shared/ui/button';
import { ConfirmDialog } from '@/components/modules/diagnosis/confirm-dialog';
import { createDiagnosisClient, type DiagnosisRun } from '@/lib/api/modules/diagnosis/diagnosis';
import { requestResponse } from '@/lib/api/shared/json-request';
import { errorMessage } from '@/lib/shared/errors/api-request';
import { safeUUID } from '@/lib/shared/client/safe-uuid';
import { useDiagnosisText } from '@/lib/modules/diagnosis/locale';
import { DiagnosisProject } from '@/lib/modules/diagnosis/project-context';
import { buildDiagnosisWorkbench, workbenchArtifactKeys } from '@/lib/modules/diagnosis/workbench-profiles';
import type { ModeNames } from '@/lib/modules/diagnosis/presentation';
import type { WorkbenchArtifactData } from '@/lib/modules/diagnosis/workbench-model';
import { DiagnosisWorkbench } from './DiagnosisWorkbench';
const client = createDiagnosisClient();
interface Props {
    projectId: string;
    runId?: string;
    initialRun?: DiagnosisRun;
    selectedTrace?: {
        executionId: string;
        label: string;
    };
    reload?(): void;
}
export function DiagnosisRunDetail(props: Props) {
    return <DiagnosisProject projectId={props.projectId}><RunController {...props}/></DiagnosisProject>;
}
function RunController({ projectId, runId, initialRun, selectedTrace, reload }: Props) {
    const ui = useDiagnosisText();
    const router = useRouter();
    const [fetched, setFetched] = useState<DiagnosisRun>();
    const [data, setData] = useState<WorkbenchArtifactData>({});
    const [names, setNames] = useState<ModeNames>({});
    const [error, setError] = useState<string>();
    const [stopError, setStopError] = useState('');
    const [stopPending, setStopPending] = useState(false);
    const [startError, setStartError] = useState<string>();
    const [startPending, setStartPending] = useState(false);
    const [confirm, setConfirm] = useState(false);
    const replay = useRef<{
        key: string;
        fingerprint: string;
    } | undefined>(undefined);
    const loaded = useRef(new Map<string, string>());
    const run = initialRun ?? fetched;
    const url = '/v1/projects/' + encodeURIComponent(projectId) + '/diagnosis/runs/' + encodeURIComponent(runId ?? run?.id ?? '');
    const controlled = !!initialRun;
    useEffect(() => { setData({}); setNames({}); loaded.current.clear(); setFetched(undefined); setError(undefined); setStartPending(false); setStopPending(false); setConfirm(false); setStartError(undefined); }, [runId]);
    useEffect(() => {
        if (controlled || !runId)
            return;
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout>;
        async function poll() {
            try {
                const current = await client.getRun(projectId, runId!, controller.signal);
                if (controller.signal.aborted)
                    return;
                setFetched(current);
                setError(undefined);
                if (!['queued', 'running', 'stopping'].includes(current.state))
                    return;
            }
            catch (error) {
                if (controller.signal.aborted)
                    return;
                setError(errorMessage(error));
            }
            if (!controller.signal.aborted)
                timer = setTimeout(poll, 2000);
        }
        void poll();
        return () => { controller.abort(); clearTimeout(timer); };
    }, [projectId, runId, controlled]);
    useEffect(()=>{
      if(!run?.diagnosisDetails||run.protocol)return;
      const controller=new AbortController();
      requestResponse(fetch,url+'/artifacts/catalog',controller.signal).then(r=>r.json()).then(value=>{if(!controller.signal.aborted)setNames(value);}).catch(()=>{});
      return ()=>controller.abort();
    },[url,!!run?.diagnosisDetails,!!run?.protocol]);
    const refs = run?.protocol ? Object.fromEntries(Object.entries(run.protocol.artifacts).map(([key, value]) => [key, value.artifact])) : run?.diagnosisDetails?.artifacts ?? {};
    const signature = JSON.stringify(workbenchArtifactKeys(run).map(key => [key, refs[key as keyof typeof refs]?.digest]));
    useEffect(() => {
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout>;
        async function load() {
            const results = await Promise.allSettled(workbenchArtifactKeys(run).filter(key => { const ref = refs[key as keyof typeof refs]; return ref && (!['output', 'validation'].includes(key) || run?.state === 'completed') && loaded.current.get(key) !== ref.digest; }).map(async (key) => {
                const value = await (await requestResponse(fetch, url + '/artifacts/' + encodeURIComponent(key), controller.signal)).json();
                return { key, value, digest: refs[key as keyof typeof refs]!.digest };
            }));
            if (controller.signal.aborted)
                return;
            const updates = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
            updates.forEach(({ key, digest }) => loaded.current.set(key, digest));
            const catalog=updates.find(item=>item.key==='catalog');
            if(catalog&&catalog.value&&typeof catalog.value==='object'&&!Array.isArray(catalog.value))setNames(catalog.value);
            if (updates.length)
                setData(previous => ({ ...previous, ...Object.fromEntries(updates.map(({ key, value }) => [key, value])) }));
            const rejected = results.find(result => result.status === 'rejected');
            if (rejected) {
                setError(ui('diagnosis.workbench.72f0086ead'));
                timer = setTimeout(load, 2000);
            }
            else if (updates.length)
                setError(undefined);
        }
        void load();
        return () => { controller.abort(); clearTimeout(timer); };
    }, [url, signature]);
    const snapshot = useMemo(() => buildDiagnosisWorkbench(run, data, names, url, { t: ui, label: ui.label }, error), [run, data, names, url, error, ui]);
    const active = !!run && ['queued', 'running', 'stopping'].includes(run.state);
    const stopping = stopPending || run?.state === 'stopping';
    const anchors = run?.protocol?.input.options.anchors ?? run?.diagnosisDetails?.anchors ?? [];
    const executionId = selectedTrace?.executionId ?? run?.protocol?.input.executionId ?? run?.diagnosisDetails?.executionId ?? run?.evidence?.[0]?.traceId;
    const canRestart = !!run && !active && !readCaseDiagnosisContext(run) && (!Array.isArray(anchors) || !anchors.length);
    async function stop() {
        if (stopPending || !run)
            return;
        setStopPending(true);
        setStopError('');
        try {
            const path = url + '/stop';
            const result = await (await requestResponse(fetch, path, undefined, { method: 'POST' })).json();
            if (!controlled)
                setFetched(result);
            reload?.();
        }
        catch (error) {
            setStopError(errorMessage(error));
        }
        finally {
            setStopPending(false);
        }
    }
    async function start() {
        if (startPending)
            return;
        setStartPending(true);
        setStartError(undefined);
        const body = { ...(executionId ? { executionId, evidence: [] } : { evidence: run?.evidence ?? [] }), options: run?.protocol?.input.options ?? {} };
        const fingerprint = JSON.stringify(body);
        if (replay.current?.fingerprint !== fingerprint)
            replay.current = { fingerprint, key: safeUUID() };
        try {
            const result = await (await requestResponse(fetch, '/v1/projects/' + encodeURIComponent(projectId) + '/diagnosis/runs', undefined, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': replay.current.key }, body: JSON.stringify(body) })).json();
            replay.current = undefined;
            setConfirm(false);
            router.push(diagnosisReportHref(result.id));
        }
        catch (error) {
            setStartError(errorMessage(error));
            setStartPending(false);
        }
    }
    const canStart = !!selectedTrace || canRestart;
    const actions = active ? <Button type="button" size="sm" variant="outline" disabled={stopping} onClick={() => void stop()} className="shrink-0 text-xs text-error hover:text-error">{stopping ? <Loader2 aria-hidden="true" className="size-3.5 motion-safe:animate-spin"/> : <Square aria-hidden="true" className="size-3.5"/>}{ui(stopping ? 'diagnosis.workbench.70ce06316e' : 'diagnosis.workbench.c1cc6d6f43')}</Button> : canStart ? <Button type="button" size="sm" variant={runId ? 'ghost' : 'default'} className={runId ? 'shrink-0 text-xs text-foreground-secondary' : 'shrink-0 text-xs'} aria-haspopup="dialog" disabled={startPending} onClick={() => setConfirm(true)}>{startPending ? <Loader2 aria-hidden="true" className="size-3.5 motion-safe:animate-spin"/> : runId && <RotateCw aria-hidden="true" className="size-3.5"/>}{ui(startPending ? 'diagnosis.workbench.82ada8265b' : runId ? 'diagnosis.workbench.6e1dce9241' : 'diagnosis.workbench.98640d70b8')}</Button> : undefined;
    return <DiagnosisWorkbench snapshot={snapshot} actions={actions} placeholder={selectedTrace} stopError={stopError} actionError={(startError || error) && <p className="text-warning" role="alert">{startError ?? error}{(startError ?? error)?.includes('DIAGNOSIS_MODEL_REQUIRED') && <> <Link href="/modelconfig/registry" className="text-primary hover:underline">{ui('diagnosis.workbench.8f23eec538')}</Link></>}</p>} confirmation={<ConfirmDialog open={confirm} onOpenChange={open => { if (!startPending)
        setConfirm(open); }} title={ui(runId ? 'diagnosis.workbench.confirmRerun' : 'diagnosis.workbench.confirmStart')} description={ui(runId ? 'diagnosis.workbench.rerunHelp' : 'diagnosis.workbench.startHelp')} confirmText={ui(runId ? 'diagnosis.workbench.rerun' : 'diagnosis.workbench.start')} onConfirm={start}/>}/>;
}
