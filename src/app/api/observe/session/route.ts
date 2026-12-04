import { isStorageCoreEnabled } from '@/lib/storage-core/mode';
import { handleCompatibleSession } from '@/lib/storage-core/compat';
import {getCoreSessionScope,withCoreSessionRead,readCoreStoredSession,readCoreSessionRelations,revalidateCoreSession} from '@/lib/storage-core/session-source';
import {withCoreReadRetry,isCoreReadTransition} from '@/lib/storage-core/read-retry';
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

import { deriveExecutionTiming } from '@/lib/engine/observability/execution-timing';
import { collaborationTraceProjection } from '@/lib/collaboration/runtime';
import { sessionTraceRelations } from '@/lib/trace/session-relations';
import { resolveTraceReadScope } from '@/lib/auth/admin';
import { resolveUser } from '@/lib/auth/auth';
import { readHarnessBody } from '@/lib/ingest/deepseek-harness-otel/body-store';
/* eslint-disable @typescript-eslint/no-explicit-any */
import { createHash } from 'node:crypto';
import { analyzeSession } from '@/lib/engine/evaluation/judge';
import { db, prismaRaw } from '@/lib/storage/prisma';
import { inferSubagentNamesFromInteractions } from '@/lib/engine/observability/subagent-inference';
import { normalizeClaudeCodeInteractionsForStorage } from '@/lib/shared/interaction-content';
import { NextResponse } from 'next/server';
import type { LangfuseTraceNode } from '@/lib/ingest/otel/adapters/langfuse-trace';
import { findGoalPlusTraceProjectionMembers } from '@/lib/ingest/collaboration/query';
import {
    composeCollaborationTrace,
    type CollaborationTraceMember,
} from '@/lib/ingest/collaboration/trace-projection';
import { toTraceStructureInteractions, withTracePayloadVersions } from '@/lib/trace/session-payload';
import { loadDifyWorkflowProjection } from '@/lib/ingest/otel/dify-workflow-projection';

type ParsedSession = {
    framework?: string | null;
    owner: string | null;
    session: any;
    execution?: {
        status?: string;
        sourceKind?: string;
        sourceExecutionId?: string;
        latency: number | null;
        tokens: number | null;
        cost: number | null;
        timestamp: Date | null;
    };
    executionSummary?: {
        latency: number | null;
        tokens: number | null;
        cost: number | null;
        timestamp: Date | null;
    } | null;
    thread?: TraceThreadDto;
    interactions: any[];
    langfuseTraceNodes: LangfuseTraceNode[];
};

type TraceThreadDto = {
    id: string;
    sourceKind?: string;
    previousExecutionId?: string;
    nextExecutionId?: string;
    events: Array<{
        id: string;
        kind: string;
        status?: string;
        sourceTurnId?: string;
        phaseId?: string;
        startedAt: string;
        completedAt?: string;
        executionId?: string;
        relatedExecutionId?: string;
        payload?: Record<string, unknown>;
    }>;
};

const SESSION_CACHE_TTL_MS = 45_000;
const SESSION_CACHE_MAX_ENTRIES = 8;
const parsedSessionCache = new Map<string, {
    signature: string;
    expiresAt: number;
    value: ParsedSession;
}>();

function sessionSignature(
    session: any,
    framework: unknown,
    execution?: Record<string, unknown>,
    thread?: TraceThreadDto,
): string {
    const raw = [session?.interactions, session?.langfuseTraceNodes]
        .map(value => typeof value === 'string' ? value : '')
        .join('\n');
    const executionSignature = execution
        ? JSON.stringify([
            session?.user,
            execution.user,
            execution.sourceKind,
            execution.sourceExecutionId,
            execution.executionStatus,
            execution.latency,
            execution.tokens,
            execution.cost,
            execution.timestamp instanceof Date ? execution.timestamp.getTime() : execution.timestamp,
        ])
        : '';
    const threadSignature = thread ? JSON.stringify(thread) : '';
    return `${String(framework || '')}:${executionSignature}:${createHash('sha1').update(`${raw}\n${threadSignature}`).digest('base64url')}`;
}

function rememberParsedSession(taskId: string, signature: string, value: ParsedSession): void {
    parsedSessionCache.delete(taskId);
    parsedSessionCache.set(taskId, {
        signature,
        expiresAt: Date.now() + SESSION_CACHE_TTL_MS,
        value,
    });
    while (parsedSessionCache.size > SESSION_CACHE_MAX_ENTRIES) {
        const oldest = parsedSessionCache.keys().next().value;
        if (!oldest) break;
        parsedSessionCache.delete(oldest);
    }
}

function parsePayload(raw: string | null | undefined): Record<string, unknown> | undefined {
    if (!raw) return undefined;
    try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? parsed as Record<string, unknown>
            : undefined;
    } catch {
        return undefined;
    }
}

async function loadTraceThread(traceThreadId: string | null | undefined, user: string, currentExecutionId: string): Promise<TraceThreadDto | undefined> {
    if (!traceThreadId || process.env.DB_HOST) return undefined;
    const thread = await prismaRaw.traceThread.findFirst({
        where: { id: traceThreadId, user },
        include: {
            events: { orderBy: { startedAt: 'asc' } },
            executions: {
                orderBy: { timestamp: 'asc' },
                select: { id: true, taskId: true, sourceExecutionId: true },
            },
        },
    });
    if (!thread) return undefined;
    const taskIdByExecutionId = new Map(thread.executions.map((item) => [item.id, item.taskId || item.id]));
    const currentIndex = thread.executions.findIndex((item) => item.id === currentExecutionId);
    const previous = currentIndex > 0 ? thread.executions[currentIndex - 1] : undefined;
    const next = currentIndex >= 0 && currentIndex < thread.executions.length - 1
        ? thread.executions[currentIndex + 1]
        : undefined;
    return {
        id: thread.id,
        sourceKind: thread.sourceKind || undefined,
        previousExecutionId: previous ? previous.taskId || previous.id : undefined,
        nextExecutionId: next ? next.taskId || next.id : undefined,
        events: thread.events.map((event) => ({
            id: event.id,
            kind: event.kind,
            status: event.status || undefined,
            sourceTurnId: event.sourceTurnId || undefined,
            phaseId: event.phaseId || undefined,
            startedAt: event.startedAt.toISOString(),
            completedAt: event.completedAt?.toISOString(),
            executionId: event.executionId ? taskIdByExecutionId.get(event.executionId) : undefined,
            relatedExecutionId: event.relatedExecutionId ? taskIdByExecutionId.get(event.relatedExecutionId) : undefined,
            payload: parsePayload(event.payloadJson),
        })),
    };
}

async function loadParsedSession(taskId: string, user?: string): Promise<ParsedSession | null> {
    const core=getCoreSessionScope();
    const stored=core?await readCoreStoredSession(taskId):null;
    const session = core?stored?.session:await db.findSessionByTaskId(taskId);
    if (!session) return null;

    const executions = core?(stored?.execution?[stored.execution]:[]):await db.findExecutions({ taskId, ...(session.user ? { user: session.user } : {}) }, { timestamp: 'desc' }, {
        id: true,
        user: true,
        framework: true,
        latency: true,
        tokens: true,
        cost: true,
        timestamp: true,
        traceThreadId: true,
        sourceKind: true,
        sourceExecutionId: true,
        executionStatus: true,
    });
    const executionOwners = new Set<string>(executions.map((execution: { user?: string | null }) => execution.user).filter((owner: string | null | undefined): owner is string => !!owner));
    const owner = session.user || (executionOwners.size === 1 ? [...executionOwners][0] : null);
    if (user !== undefined && owner !== user) return null;
    const executionRow = executions?.[0];
    const framework = executionRow?.framework;
    const thread = core?(stored?.thread as TraceThreadDto|null)??undefined:executionRow && owner
        ? await loadTraceThread(executionRow.traceThreadId, owner, executionRow.id)
        : undefined;
    const sourceVersion=core&&stored?JSON.stringify([stored.source.trace_id,stored.source.identity_hash,stored.source.source_revision,stored.source.annotation_revision]):'';
    const signature = sourceVersion+sessionSignature(session, framework, { ...executionRow, user: owner }, thread);
    const cacheKey=core?[core.actor.workspace,core.actor.principal,taskId].join('\0'):taskId;
    const cached = parsedSessionCache.get(cacheKey);
    if (cached && cached.signature === signature && cached.expiresAt > Date.now()) {
        return cached.value;
    }

    const rawInteractions = session.interactions ? JSON.parse(session.interactions) : [];
    let langfuseTraceNodes: LangfuseTraceNode[] = [];
    try {
        const parsed = session.langfuseTraceNodes ? JSON.parse(session.langfuseTraceNodes) : [];
        if (Array.isArray(parsed)) langfuseTraceNodes = parsed;
    } catch {}
    const sessionInteractions = framework === 'claudecode'
        ? normalizeClaudeCodeInteractionsForStorage(rawInteractions)
        : rawInteractions;
    const interactions = inferSubagentNamesFromInteractions(sessionInteractions);
    const latency = framework === 'opencode'
        ? deriveExecutionTiming(interactions, taskId).activeDurationMs ?? executionRow?.latency ?? null
        : executionRow?.latency ?? null;
    const execution = executionRow ? {
        status: executionRow.executionStatus || undefined,
        sourceKind: executionRow.sourceKind || undefined,
        sourceExecutionId: executionRow.sourceExecutionId || undefined,
        latency,
        tokens: executionRow.tokens ?? null,
        cost: executionRow.cost ?? null,
        timestamp: executionRow.timestamp ?? null,
    } : undefined;
    const executionSummary = executionRow ? {
        latency,
        tokens: executionRow.tokens ?? null,
        cost: executionRow.cost ?? null,
        timestamp: executionRow.timestamp ?? null,
    } : null;
    const value = { session, owner, execution, executionSummary, thread, interactions, langfuseTraceNodes, framework };
    rememberParsedSession(cacheKey, signature, value);
    return value;
}

async function loadCollaborationProjection(taskId: string, parsed: ParsedSession) {
    const user = typeof parsed.session?.user === 'string' ? parsed.session.user : '';
    if (!user) return null;
    const storedQuery = typeof parsed.session?.query === 'string' ? parsed.session.query.trim() : '';
    const interactionQuery = parsed.interactions.find(interaction => (
        interaction?.role === 'user' && typeof interaction?.content === 'string' && interaction.content.trim()
    ))?.content;
    const rootQuery = storedQuery || interactionQuery || null;
    let refs;
    try {
        refs = await findGoalPlusTraceProjectionMembers(user, taskId, rootQuery);
    } catch (error) {
        console.warn(`[Session-API] Goal Plus trace projection unavailable for task=${taskId}:`, error);
        return null;
    }
    if (!refs.members.length) return null;

    const loadedMembers = await Promise.all(refs.members.map(async (ref): Promise<CollaborationTraceMember | null> => {
        const child = await loadParsedSession(ref.taskId, user);
        if (!child || child.session?.user !== user) return null;
        return {
            ...ref,
            interactions: child.interactions,
            query: child.session?.query,
        };
    }));
    const members = loadedMembers.filter((member): member is CollaborationTraceMember => member !== null);
    const missingMembers = refs.members.length - members.length;
    const projection = composeCollaborationTrace(parsed.interactions, members);
    if (!projection.includedMembers) return null;
    return {
        ...projection,
        truncated: projection.truncated || refs.truncated || missingMembers > 0,
        availableMembers: refs.members.length,
        sourceType: 'goal-plus-semantic',
        rootResolution: refs.rootResolution,
    };
}

export async function GET(request: Request) {

  if(new URL(request.url).searchParams.get('paged')==='1')return handleCompatibleSession(request);
  try{return await withCoreReadRetry(request,()=>withCoreSessionRead(request,async()=>{
    const taskId=new URL(request.url).searchParams.get('taskId');
    if(taskId&&!await readCoreStoredSession(taskId))return handleCompatibleSession(request);
    const response=await sessionRequest(request);
    if(taskId&&response.ok)await revalidateCoreSession(taskId);
    return response;
  }));}catch(error){const status=Number((error as {status?:number}).status)||503;return NextResponse.json({error:status===409?'Session changed; retry the request':'Session storage unavailable'},{status:[400,401,403,404,409,413,503].includes(status)?status:503,headers:{'Cache-Control':'no-store'}});}
}
async function sessionRequest(request:Request){
    const { searchParams } = new URL(request.url);
    const taskId = searchParams.get('taskId');
    const view = searchParams.get('view') || 'full';

    if (!taskId) {
        return NextResponse.json({ error: 'Missing taskId' }, { status: 400 });
    }

    try {
        const core=getCoreSessionScope();
        const scope = core?{username:core.actor.username,canViewAllTraces:true}:await resolveTraceReadScope(request);
        if (!scope.username) return NextResponse.json({ error: 'Missing user identity' }, { status: 401 });
        const parsed = await loadParsedSession(taskId);
        if (!parsed) {
            return NextResponse.json({ error: 'Session not found' }, { status: 404 });
        }
        const { session, execution, thread, interactions, langfuseTraceNodes, executionSummary } = parsed;
        if (!scope.canViewAllTraces && scope.username !== parsed.owner) return NextResponse.json({ error: 'Forbidden' }, { status: 403, headers: { 'Cache-Control': 'no-store' } });
        const username = scope.canViewAllTraces ? parsed.owner : scope.username;
        if (view === 'context-body') {
            const attempt = searchParams.get('contextRequestId') || '';
            const source = searchParams.get('sourceSessionId') || '';
            const belongs = interactions.some((interaction: any) => interaction.harnessRequests?.some((reference: any) =>
                  reference.sourceSessionId === source && (reference.membership?.bodyRef === attempt || reference.dshContext?.details?.bodyRef === attempt
                    || reference.contextEvents?.some((event:any)=>event.sourceSessionId===source
                      && event.body?.contextBody?.sourceSessionId===source && event.body.contextBody.sourceEventSeq===event.eventSequence
                      && event.body.contextBody.bodyRef===attempt))));
            if (!belongs || !username) return NextResponse.json({ error: 'Context request not found' }, { status: 404, headers: { 'Cache-Control': 'no-store' } });
            const body = readHarnessBody(username, source, attempt);
            return NextResponse.json(body || { error: 'Context body unavailable or expired' }, {
                status: body ? 200 : 410, headers: { 'Cache-Control': 'no-store' },
            });
        }
        const rawInteraction = searchParams.get('source') === 'raw';
        const difyProjection = !rawInteraction && parsed.framework === 'dify' && username && username === session.user
            ? await loadDifyWorkflowProjection(username, taskId, langfuseTraceNodes) : null;
        const displayTraceNodes = difyProjection?.nodes || langfuseTraceNodes;
        const displayExecution = difyProjection?.linkedTraces && executionSummary ? {
            ...executionSummary,
            tokens: displayTraceNodes.filter(node => node.kind === 'llm').reduce((sum, node) => sum + (node.usage?.totalTokens || 0), 0),
        } : executionSummary;
        const difyProjectionSummary = difyProjection ? {
            linkedTraces: difyProjection.linkedTraces, truncated: difyProjection.truncated,
        } : undefined;
        const relationPlan = !rawInteraction && username && username === session.user
            ? await collaborationTraceProjection.plan(username) : null;
        const reportedInteractions = relationPlan && username
            ? await collaborationTraceProjection.interactions(username, taskId, (id: string) => loadParsedSession(id, username || undefined), relationPlan) : null;
        const collaborationProjection = reportedInteractions || rawInteraction ? null : await loadCollaborationProjection(taskId, parsed);
        const displayInteractions = withTracePayloadVersions(reportedInteractions || collaborationProjection?.interactions || interactions);

        if (view === 'interaction') {
            const index = Number.parseInt(String(searchParams.get('index') || ''), 10);
            if (!Number.isInteger(index) || index < 0 || index >= displayInteractions.length) {
                return NextResponse.json({ error: 'Interaction index out of range' }, { status: 400 });
            }
            return NextResponse.json({
                taskId: session.taskId,
                index,
                interaction: displayInteractions[index],
                ...(execution ? { execution } : {}),
                ...(thread ? { thread } : {}),
            });
        }

        const traceRelations = relationPlan && username && (view === 'structure' || view === 'full')
            ? await (core?readCoreSessionRelations([...new Set<string>([taskId,...displayInteractions.flatMap(item=>item._collaboration?.taskId?[item._collaboration.taskId]:[])])],relationPlan):sessionTraceRelations(db, username, [...new Set<string>([taskId, ...displayInteractions.flatMap(item =>
                item._collaboration?.taskId ? [item._collaboration.taskId] : [])])], relationPlan)) : undefined;
        const parentAgent = traceRelations?.[taskId]?.parent ?? null;

        if (view === 'structure') {
            return NextResponse.json({
                taskId: session.taskId,
                label: session.label,
                query: session.query,
                user: session.user,
                startTime: session.startTime.getTime(),
                interactionCount: displayInteractions.length,
                interactions: toTraceStructureInteractions(displayInteractions),
                execution: displayExecution
                    ? { ...displayExecution, ...(execution || {}), tokens: displayExecution.tokens }
                    : execution,
                ...(difyProjectionSummary ? { difyProjection: difyProjectionSummary } : {}),
                ...(thread ? { thread } : {}),
                parentAgent,
                traceRelations,
                ...(collaborationProjection ? {
                    collaborationProjection: {
                        sourceType: collaborationProjection.sourceType,
                        rootResolution: collaborationProjection.rootResolution,
                        includedMembers: collaborationProjection.includedMembers,
                        availableMembers: collaborationProjection.availableMembers,
                        truncated: collaborationProjection.truncated,
                    },
                } : {}),
                ...(displayTraceNodes.length && !reportedInteractions ? { langfuseTraceNodes: displayTraceNodes } : {}),
            });
        }

        if (view === 'interactions') {
            return NextResponse.json({
                taskId: session.taskId,
                interactions: displayInteractions,
                ...(collaborationProjection ? {
                    collaborationProjection: {
                        sourceType: collaborationProjection.sourceType,
                        rootResolution: collaborationProjection.rootResolution,
                        includedMembers: collaborationProjection.includedMembers,
                        availableMembers: collaborationProjection.availableMembers,
                        truncated: collaborationProjection.truncated,
                    },
                } : {}),
                ...(execution ? { execution } : {}),
                ...(thread ? { thread } : {}),
            });
        }

        let query = session.query;
        if (!query && interactions.length > 0 && (!core||core.values.get(taskId)?.can_execute)) {
            try {
                const analysis = core?await (async()=>{const {runCoreSessionModel,patchCoreCollectorSession}=await import('@/lib/storage-core/collector-entry');return runCoreSessionModel(core.request,taskId,async()=>{const result=await analyzeSession(interactions,session.user);if(result.query)await patchCoreCollectorSession(core.request,taskId,{query:result.query});return result;});})():await analyzeSession(interactions, session.user);
                if (analysis.query) {
                    query = analysis.query;
                    if(core)await readCoreStoredSession(taskId,true);
                    else db.updateSession(taskId, { query }).catch(console.error);
                }
            } catch (e) {
                if(core&&(isCoreReadTransition(e)||(e as {code?:string})?.code==='TRACE_READ_INVALIDATED'))throw e;
                console.warn('Failed to extract query on the fly', e);
            }
        }

        return NextResponse.json({
            taskId: session.taskId,
            label: session.label,
            query,
            user: session.user,
            startTime: session.startTime.getTime(),
            interactions: displayInteractions,
            parentAgent,
            traceRelations,
            ...(collaborationProjection ? {
                collaborationProjection: {
                    sourceType: collaborationProjection.sourceType,
                    rootResolution: collaborationProjection.rootResolution,
                    includedMembers: collaborationProjection.includedMembers,
                    availableMembers: collaborationProjection.availableMembers,
                    truncated: collaborationProjection.truncated,
                },
            } : {}),
            ...(displayTraceNodes.length && !reportedInteractions ? { langfuseTraceNodes: displayTraceNodes } : {}),
            ...(difyProjectionSummary ? { difyProjection: difyProjectionSummary } : {}),
            ...(execution ? { execution } : {}),
            ...(thread ? { thread } : {}),
        });
    } catch (e) {
        if(getCoreSessionScope())throw e;
        console.error('Error reading session from DB:', e);
        return NextResponse.json({ error: 'Failed to read session' }, { status: 500 });
    }
}
