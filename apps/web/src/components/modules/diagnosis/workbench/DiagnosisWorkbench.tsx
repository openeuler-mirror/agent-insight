'use client';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/shared/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/shared/ui/dialog';
import { useDiagnosisText } from '@/lib/modules/diagnosis/locale';
import type { WorkbenchActivity, WorkbenchSnapshot, WorkbenchStage } from '@/lib/modules/diagnosis/workbench-model';
import { TracePortrait } from './TracePortrait';
import { CandidateAnalysis } from './CandidateAnalysis';
import { DiagnosisFindingReport } from './DiagnosisFindingReport';
import activityStyles from './Activity.module.css';
const detailCard='rounded-[9px] border border-card-border bg-card p-5';
const field='rounded-md border border-card-border bg-card px-3 py-2';
const statuses={queued:'排队中',running:'诊断中',stopping:'正在终止',cancelled:'已终止',failed:'诊断失败',completed:'已完成'};

function LiveActivity({stage,onOpen}:{stage:WorkbenchStage;onOpen(event:React.MouseEvent<HTMLButtonElement>):void}) {
  const ui=useDiagnosisText();const [now,setNow]=useState(()=>Date.now());
  const active=stage.state==='running'||stage.state==='stopping';
  useEffect(()=>{if(!active)return;const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer);},[active]);
  const elapsed=stage.startedAt===undefined?undefined:Math.max(0,Math.floor(((stage.finishedAt??now)-stage.startedAt)/1000));
  const message=stage.message??ui('diagnosis.workbench.88586d0898');
  return <button type="button" aria-haspopup="dialog" onClick={onOpen} title={ui.label(message)} className="mx-auto mt-1 flex max-w-full min-w-0 items-center justify-center gap-1 rounded-sm text-xs text-foreground-secondary hover:text-primary focus-visible:outline-2 focus-visible:outline-primary">
    {active&&<span aria-hidden="true" className="size-2.5 shrink-0 rounded-full border-2 border-primary border-r-transparent motion-safe:animate-spin"/>}
    <span aria-live="polite" className="min-w-0 truncate"><span key={message} className={activityStyles.activityChange}><span className={active?activityStyles.activityWave:undefined}>{ui.label(message)}</span></span></span>
    {elapsed!==undefined&&<span className="shrink-0 font-mono tabular-nums"> ({ui.label(elapsed)}s)</span>}
  </button>;
}
function ActivityLog({stages,events,initialStage,failure}:{stages:WorkbenchStage[];events:WorkbenchActivity[];initialStage:string;failure?:WorkbenchSnapshot['failure']}) {
  const ui=useDiagnosisText();const [stage,setStage]=useState(initialStage);
  useEffect(()=>setStage(initialStage),[initialStage]);
  const visible=events.filter(event=>stage==='all'||event.stageId===stage);
  const stageFailure=failure&&(stage==='all'||stage===failure.stageId)?failure.message:undefined;
  return <><select aria-label={ui('diagnosis.workbench.fdddc4859f')} className={field+' w-fit max-w-full'} value={stage} onChange={event=>setStage(event.target.value)}><option value="all">{ui('diagnosis.workbench.7be5dfee1a')}</option>{stages.map(item=><option value={item.id} key={item.id}>{item.title}</option>)}</select>
    {stageFailure&&<p role="alert" className="whitespace-pre-wrap text-sm text-warning">{ui.label(stageFailure)}</p>}
    {visible.length?<ol className="max-h-[60vh] space-y-2 overflow-y-auto">{visible.map(event=><li key={event.id} className="rounded-lg bg-background-secondary p-3"><span className="font-mono text-xs text-foreground-secondary">{new Date(event.at).toLocaleTimeString()} · {stages.find(item=>item.id===event.stageId)?.title??event.stageId}</span><p className="mt-1 text-sm [overflow-wrap:anywhere]">{ui.label(event.message)}</p></li>)}</ol>:<p className="text-sm text-foreground-secondary">{ui('diagnosis.workbench.6c69ea7837')}</p>}
  </>;
}
export function DiagnosisWorkbench({snapshot,actions,confirmation,actionError,stopError,placeholder}:{snapshot:WorkbenchSnapshot;actions?:ReactNode;confirmation?:ReactNode;actionError?:ReactNode;stopError?:string;placeholder?:{label:string}}) {
  const ui=useDiagnosisText();
  const [selectedPanel,setSelectedPanel]=useState(snapshot.panels[0]?.id);
  const [selectedStage,setSelectedStage]=useState('all');
  const [reportFinding,setReportFinding]=useState<number>();
  const [portraitStep,setPortraitStep]=useState<number>();
  const [historyStage,setHistoryStage]=useState<string>();
  const [target,setTarget]=useState<{id:string}>();
  const historyTrigger=useRef<HTMLButtonElement|null>(null);
  const panel=snapshot.panels.find(item=>item.id===selectedPanel)??snapshot.panels[0];
  const tab=Math.max(0,snapshot.panels.findIndex(item=>item.id===panel?.id));
  useEffect(()=>{if(target)document.getElementById(target.id)?.scrollIntoView({block:'center'});},[target]);
  function changePanel(id:string){setPortraitStep(undefined);setSelectedPanel(id);}
  function showStep(step:number){const trace=snapshot.panels.find(item=>item.kind==='trace');if(trace){setSelectedPanel(trace.id);setPortraitStep(step);}}
  function showFinding(index:number){const report=snapshot.panels.find(item=>item.kind==='findings');if(report){changePanel(report.id);setReportFinding(index);setTarget({id:'finding-'+index});}}
  return <div className="min-w-0 space-y-4">
    <section aria-labelledby="diagnosis-stages" className="rounded-[9px] border border-card-border bg-card">
      <header className="flex min-h-11 items-center justify-between gap-2 border-b border-border px-3 py-1.5 sm:px-5"><h2 id="diagnosis-stages" className="text-sm font-medium">{ui('diagnosis.workbench.1f6136ca29')}</h2>{actions}</header>
      <nav aria-label={ui('diagnosis.workbench.27b7df7e89')} className="px-3 py-4 sm:px-5">
        <ol className={'mx-auto grid max-w-4xl'+(snapshot.stages.length===3?' grid-cols-3':'')} style={snapshot.stages.length===3?undefined:{gridTemplateColumns:`repeat(${Math.max(1,snapshot.stages.length)},minmax(0,1fr))`}}>{snapshot.stages.map((stage,index)=>{
          const done=stage.state==='completed',skipped=stage.state==='skipped',current=stage.state==='running'||stage.state==='stopping',stopped=stage.state==='cancelled',failed=stage.state==='failed',queued=stage.state==='queued';
          const label=skipped?ui('diagnosis.workbench.9f38afd41e'):done?ui('diagnosis.workbench.e99b48a29b'):stage.state==='pending'?ui('diagnosis.workbench.6cf0af7450'):ui.label(statuses[stage.state as keyof typeof statuses]);
          const sharedPanel=snapshot.stages.filter(item=>item.panelId===stage.panelId).length>1;
          const defaultStage=snapshot.stages.find(item=>item.state==='running'||item.state==='stopping')??snapshot.stages[0];
          const selected=panel?.id===stage.panelId&&(!sharedPanel||stage.id===(selectedStage==='all'?defaultStage?.id:selectedStage));
          const marker=done?'border-success bg-success-subtle text-success':failed||stopped?'border-warning bg-warning-subtle text-warning':current?'border-primary bg-primary-subtle text-primary':'border-card-border bg-card text-foreground-secondary';
          const statusClass='mt-1 inline-block rounded-full px-2 py-0.5 text-[11px] leading-4 ring-1 ring-inset '+(done?'bg-success-subtle text-[var(--tag-green-fg)] ring-success-border':current?'bg-primary-subtle text-primary ring-primary-border':failed||stopped?'bg-warning-subtle text-[var(--tag-amber-fg)] ring-warning-border':'bg-background-secondary text-foreground-secondary ring-border');
          function openHistory(event:React.MouseEvent<HTMLButtonElement>){historyTrigger.current=event.currentTarget;setHistoryStage(stage.id);}
          return <li key={stage.id} className="relative min-w-0 px-0.5 sm:px-2">
            {index<snapshot.stages.length-1&&<span aria-hidden="true" className="absolute left-1/2 top-3.5 h-px w-full bg-border"/>}
            <button type="button" aria-current={current?'step':undefined} aria-pressed={selected} disabled={skipped} onClick={()=>{setSelectedStage(stage.id);changePanel(stage.panelId);}} className="relative flex w-full flex-col items-center rounded-md pb-1 text-center focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-default">
              <span aria-hidden="true" className={'grid size-7 place-items-center rounded-full border text-xs font-semibold '+marker}>{skipped?'–':done?'✓':index+1}</span><span className={'mt-2 text-xs font-medium sm:text-sm '+(selected?'text-primary':'text-foreground')}>{stage.title}</span>
            </button>
            <div className="text-center">{done||failed||queued||current||stopped?<button type="button" aria-haspopup="dialog" className={statusClass+' hover:underline'} onClick={openHistory}>{label}</button>:<span className={statusClass}>{label}</span>}</div>
            {(current||stopped)&&<LiveActivity stage={stage} onOpen={openHistory}/>}
          </li>;
        })}</ol>
        {historyStage!==undefined&&<Dialog open onOpenChange={open=>{if(!open)setHistoryStage(undefined);}}><DialogContent className="max-w-2xl" onCloseAutoFocus={event=>{event.preventDefault();historyTrigger.current?.focus();}}><DialogHeader><DialogTitle>{ui('diagnosis.workbench.4b51aaf03c')}</DialogTitle><DialogDescription>{ui('diagnosis.workbench.47ad53c557')}</DialogDescription></DialogHeader><ActivityLog stages={snapshot.stages} events={snapshot.activities} initialStage={historyStage} failure={snapshot.failure}/></DialogContent></Dialog>}
      </nav>
      {confirmation}
      {stopError&&<p role="alert" className="border-t border-border px-3 py-3 text-warning sm:px-5">{ui.label(stopError)}</p>}
      {actionError&&<div className="border-t border-border px-3 py-3 sm:px-5">{actionError}</div>}
    </section>
    <section className="min-w-0 space-y-4"><div className={detailCard}>
      <div role="tablist" aria-label={ui('diagnosis.workbench.156f6c8a3e')} className="mb-5 flex flex-wrap gap-2 border-b border-border pb-3" onKeyDown={event=>{
        let next:number;
        switch(event.key){case 'ArrowRight':next=(tab+1)%snapshot.panels.length;break;case 'ArrowLeft':next=(tab-1+snapshot.panels.length)%snapshot.panels.length;break;case 'Home':next=0;break;case 'End':next=snapshot.panels.length-1;break;default:return;}
        event.preventDefault();changePanel(snapshot.panels[next].id);document.getElementById('diagnosis-detail-tab-'+next)?.focus();
      }}>{snapshot.panels.map((item,index)=><Button type="button" size="sm" variant="ghost" className={tab===index?'ai-tab on rounded-none':'ai-tab rounded-none'} style={tab===index?undefined:{color:'var(--foreground-secondary)'}} key={item.id} id={'diagnosis-detail-tab-'+index} role="tab" aria-selected={tab===index} aria-controls="diagnosis-detail-panel" tabIndex={tab===index?0:-1} onClick={()=>changePanel(item.id)}>{item.title}</Button>)}</div>
      <div id="diagnosis-detail-panel" role="tabpanel" aria-labelledby={'diagnosis-detail-tab-'+tab} tabIndex={0}>
        {placeholder?<div className="space-y-2"><p className="break-all font-medium">{ui.label(placeholder.label)}</p><p className="text-foreground-secondary">{ui('diagnosis.workbench.2170956f1c')}{panel?.title}。</p></div>:<>
          {panel?.kind==='trace'&&<TracePortrait key={panel.url} url={panel.url} events={panel.events} focusStep={portraitStep} trajectoryReady={panel.trajectoryReady} profileReady={panel.profileReady}/>}
          {panel?.kind==='candidates'&&<CandidateAnalysis data={panel.data} status={panel.status} progress={panel.progress} findings={panel.findings} names={panel.names} onStep={showStep} onFinding={showFinding}/>}
          {panel?.kind==='findings'&&<DiagnosisFindingReport report={panel.report} selected={reportFinding} onSelect={setReportFinding} onStep={showStep}/>}
          {panel?.kind==='activity'&&<div className="space-y-3"><ActivityLog stages={snapshot.stages} events={snapshot.activities} initialStage={selectedStage} failure={snapshot.failure}/></div>}
          {panel?.kind==='message'&&<p role="status" className="rounded-lg border border-card-border p-4 text-foreground-secondary">{panel.message}</p>}
        </>}
      </div>
    </div></section>
  </div>;
}
