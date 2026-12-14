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

import assert from 'node:assert/strict';
import test from 'node:test';
import { aggregateJiuwenOtlpFromSpans, type JiuwenSpan } from '@/lib/ingest/otel/jiuwen/aggregate';
import { buildAgentCallTree, walkTree, type AgentNode } from '@/lib/engine/observability/agent-trace';
import { prepareSubagentExecutions } from '@/lib/storage/data-service';
import { toTraceStructureInteractions } from '@/lib/trace/session-payload';

const experts = ['expert-a', 'expert-b'];
const ordinaryTools = ['claim_task', 'read_file', 'write_file', 'bash', 'todo_modify', 'send_message'];

function cluster() {
    const spans: JiuwenSpan[] = [];
    function add(id: string, parent: string, kind: string, actor: string, attrs: Record<string, unknown> = {}) {
        const browser = actor.endsWith('/browser');
        const label = browser ? 'browser_agent' : actor;
        const subjectKind = browser ? 'subagent' : actor === 'team-leader' ? 'team_leader' : 'team_member';
        const tick = 1700000000000 + spans.length;
        spans.push({ spanId: id, parentSpanId: parent, traceId: 'team-trace', name: id,
            startNs: tick * 1e6, endNs: (tick + 1) * 1e6, attrs: {
                'openjiuwen.trajectory.record.kind': kind, 'openjiuwen.execution.subject.id': actor,
                'openjiuwen.execution.subject.kind': subjectKind, 'gen_ai.agent.name': label,
                'openjiuwen.execution.subject.session_id': 'shared-session', 'gen_ai.conversation.id': 'shared-session',
                ...attrs,
            } });
    }
    function turn(actor: string, parent: string, marker: string, tools: string[]) {
        const calls = tools.map(name => ({ type: 'tool_call', id: marker + '/' + name, name }));
        add(marker, parent, 'inference', actor, { 'gen_ai.operation.name': 'chat', 'gen_ai.usage.output_tokens': 5,
            'gen_ai.output.messages': [{ role: 'assistant', parts: [{ type: 'text', content: marker }, ...calls] }] });
        for (const call of calls) add(call.id, parent, 'tool', actor, {
            'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': call.name,
            'gen_ai.tool.call.id': call.id, 'gen_ai.tool.call.result': { success: true },
            'gen_ai.tool.call.arguments': call.name === 'skill_tool' ? { skill_name: 'sample' } : {},
        });
    }
    for (const expert of experts) {
        add(expert, 'missing-team-root', 'agent', expert);
        add(expert + '/step', expert, 'step', expert);
        turn(expert, expert + '/step', expert + '/plain', []);
        turn(expert, expert + '/step', expert + '/work', [...ordinaryTools, 'skill_tool']);
        turn(expert, expert + '/step', expert + '/dispatch', ['task_tool']);
        const browser = expert + '/browser';
        add(browser, expert + '/dispatch/task_tool', 'agent', browser);
        turn(browser, browser, browser + '/work', ['browser_navigate']);
    }
    turn('team-leader', 'missing-team-root', 'leader/own', ['send_message']);
    return spans;
}

function verifyTree(root: AgentNode) {
    assert.equal(root.agentName, 'team-leader');
    assert.deepEqual(root.children.map(node => node.agentName).sort(), experts);
    const own = (node: AgentNode) => node.events.filter(event => event.kind !== 'user');
    assert.deepEqual(own(root).map(event => event.kind), ['llm', 'tool']);
    const sessionIds = new Set<string>();
    let eventCount = 0;
    walkTree(root, node => { eventCount += own(node).length; sessionIds.add(node.sessionId); });
    assert.equal(eventCount, 28);
    assert.equal(sessionIds.size, 5);
    for (const expert of root.children) {
        const label = expert.agentName;
        assert.equal(own(expert).length, 11);
        assert.deepEqual(own(expert).flatMap(e => e.toolCallId ? [e.toolCallId] : []),
            [...ordinaryTools, 'skill_tool'].map(name => label + '/work/' + name).concat(label + '/dispatch/task_tool'));
        assert.equal(expert.stats.skillCalls, 1);
        assert.equal(expert.stats.llmCalls, 3);
        assert.equal(expert.stats.totalTokens, 15);
        assert.equal(expert.children.length, 1);
        const child = expert.children[0];
        assert.equal(child.agentName, 'browser_agent');
        assert.equal(own(expert).find(e => e.kind === 'task')?.spawnedChildId, child.id);
        assert.deepEqual(own(child).map(e => e.toolCallId || e.interaction.content),
            [label + '/browser/work', label + '/browser/work/browser_navigate']);
    }
}

test('Jiuwen team membership owns whole turns, standalone child traces and same-name nested browsers', () => {
    const rows = cluster();
    const record = aggregateJiuwenOtlpFromSpans(rows)!;
    assert.equal(record.agentName, 'team-leader');
    assert.equal(record.subagentCount, 4);
    assert.equal(record.tokens, 45);
    assert.equal(record.tool_call_count, 19);
    assert.deepEqual(aggregateJiuwenOtlpFromSpans([...rows].reverse().concat(rows))!.interactions, record.interactions);
    verifyTree(buildAgentCallTree(record.interactions, record.task_id)!);
    verifyTree(buildAgentCallTree(toTraceStructureInteractions(record.interactions), record.task_id)!);
    const { children } = prepareSubagentExecutions({ parentExecutionId: 'root', parentTaskId: record.task_id!,
        parentUser: 'demo', parentFramework: 'jiuwenswarm', interactions: record.interactions }, new Date(0).toISOString());
    assert.equal(children.length, 4);
    for (const expert of experts) {
        const member = children.find(c => c.execution.agentName === expert)!;
        assert.equal(member.execution.parentExecutionId, 'root');
        const browser = children.find(c => c.execution.parentExecutionId === member.execution.id)!;
        assert.equal(browser.execution.agentName, 'browser_agent');
        assert.equal(browser.execution.rootExecutionId, 'root');
        const detail = buildAgentCallTree(member.session.interactions, member.execution.taskId)!;
        assert.equal(detail.agentName, expert);
        assert.deepEqual(detail.children.map(n => n.sessionId), [browser.execution.taskId]);
    }
});

test('a member tool with no matching model call stays with that member and adds no model turn', () => {
    const rows = cluster();
    const claim = rows.find(s => s.spanId === 'expert-b/work/claim_task')!;
    claim.parentSpanId = 'leader/own';
    delete claim.attrs['gen_ai.agent.name'];
    claim.attrs['gen_ai.tool.call.id'] = 'detached';
    const record = aggregateJiuwenOtlpFromSpans(rows)!;
    const tree = buildAgentCallTree(record.interactions)!;
    const expert = tree.children.find(node => node.agentName === 'expert-b')!;
    const event = expert.events.find(e => e.toolCallId === 'detached')!;
    assert.equal(event.interaction.trace_synthetic, true);
    assert.equal(expert.stats.llmCalls, 3);
    assert.equal(tree.stats.llmCalls, 1);
    assert.ok(!tree.events.some(e => e.toolCallId === 'detached'));
});

test('a real leader dispatch links the declared member even if member events arrived first', () => {
    const rows = cluster();
    const dispatch = rows.find(s => s.spanId === 'leader/own/send_message')!;
    dispatch.attrs['gen_ai.tool.name'] = 'spawn_teammate';
    rows.find(s => s.spanId === 'expert-a')!.parentSpanId = dispatch.spanId;
    const record = aggregateJiuwenOtlpFromSpans(rows)!;
    const root = buildAgentCallTree(record.interactions)!;
    const member = root.children.find(node => node.agentName === 'expert-a')!;
    assert.equal(root.children.length, 2);
    assert.equal(root.stats.taskCalls, 1);
    assert.equal(root.events.find(e => e.kind === 'task')?.spawnedChildId, member.id);
});

test('a tool-only member keeps the failed call without acquiring a model turn', () => {
    const rows = cluster().filter(s => s.spanId === 'expert-a/work/read_file' || s.spanId === 'leader/own');
    rows[0].status = { code: 2, message: 'file not found' };
    const record = aggregateJiuwenOtlpFromSpans(rows)!;
    const root = buildAgentCallTree(record.interactions)!;
    assert.deepEqual(root.children.map(node => node.agentName), ['expert-a']);
    const member = root.children[0];
    assert.deepEqual(member.events.map(event => [event.kind, event.toolStatus]), [['tool', 'error']]);
    assert.equal(member.stats.llmCalls, 0);
    assert.equal(root.stats.toolCalls, 0);
    assert.equal(record.tool_call_error_count, 1);
});

test('the same display name keeps separate team members and the team marker requires a declared leader', () => {
    const rows = cluster();
    for (const s of rows) {
        if (s.attrs['openjiuwen.execution.subject.kind'] === 'team_member') s.attrs['gen_ai.agent.name'] = 'tester';
    }
    const record = aggregateJiuwenOtlpFromSpans(rows)!;
    const members = buildAgentCallTree(record.interactions)!.children;
    assert.deepEqual(members.map(m => m.agentName), ['tester', 'tester']);
    assert.equal(new Set(members.map(m => m.sessionId)).size, 2);
    for (const member of members) assert.equal(member.stats.llmCalls, 3);
    for (const s of rows) delete s.attrs['openjiuwen.execution.subject.kind'];
    const unmarked = aggregateJiuwenOtlpFromSpans(rows)!;
    assert.ok(unmarked.interactions.every((turn: Record<string, unknown>) => !turn.jiuwen_team_members));
    assert.equal(unmarked.agentName, 'tester');
});

test('member spans resolve through runtime identity or parent steps when the common team container is present', () => {
    const rows = cluster();
    rows.push({ spanId: 'missing-team-root', name: 'team.test', traceId: 'team-trace',
        startNs: rows[0].startNs - 1e6, endNs: rows[rows.length - 1].endNs,
        attrs: { 'agentteam.session.id': 'shared-session', 'gen_ai.agent.name': 'team-container' } });
    for (const row of rows.filter(s => s.attrs['openjiuwen.execution.subject.kind'] === 'team_member')) {
        row.attrs['gen_ai.agent.id'] = 'runtime/' + row.attrs['openjiuwen.execution.subject.id'];
        if (row.attrs['openjiuwen.trajectory.record.kind'] === 'inference') delete row.attrs['openjiuwen.execution.subject.id'];
        if (row.attrs['openjiuwen.trajectory.record.kind'] === 'tool') {
            delete row.attrs['gen_ai.agent.id'];
            delete row.attrs['gen_ai.agent.name'];
            delete row.attrs['openjiuwen.execution.subject.id'];
        }
    }
    const record = aggregateJiuwenOtlpFromSpans(rows)!;
    assert.equal(record.task_id, 'shared-session');
    verifyTree(buildAgentCallTree(record.interactions, record.task_id)!);
});

test('an existing dedicated member session remains navigable and generated member sessions are owner-scoped', () => {
    const rows = cluster();
    for (const row of rows.filter(s => s.attrs['openjiuwen.execution.subject.id'] === 'expert-a')) {
        row.attrs['openjiuwen.execution.subject.session_id'] = 'native-expert-a-session';
    }
    const rootFor = (user: string) => buildAgentCallTree(aggregateJiuwenOtlpFromSpans(rows, { user })!.interactions)!;
    const first = rootFor('first-owner').children;
    const second = rootFor('second-owner').children;
    assert.equal(first.find(node => node.agentName === 'expert-a')!.sessionId, 'native-expert-a-session');
    assert.notEqual(first.find(node => node.agentName === 'expert-b')!.sessionId,
        second.find(node => node.agentName === 'expert-b')!.sessionId);
});

test('replaying one team trace uses the durable collector owner across username changes', () => {
    const rows = cluster();
    function sessions(user: string, workspace: string, principal: string) {
        const record = aggregateJiuwenOtlpFromSpans(rows, { user, owner: { workspace, principal } })!;
        assert.equal(record.user, user);
        return buildAgentCallTree(record.interactions)!.children.map(node => node.sessionId);
    }
    const original = sessions('user', 'workspace-a', 'principal-a');
    assert.deepEqual(sessions('renamed', 'workspace-a', 'principal-a'), original);
    assert.notDeepEqual(sessions('user', 'workspace-b', 'principal-a'), original);
    assert.notDeepEqual(sessions('user', 'workspace-a', 'principal-b'), original);
});

test('an explicit parent container without a dispatch preserves all member events in both trace views', () => {
    const rows = cluster();
    rows.push({ spanId: 'missing-team-root', name: 'team.run', traceId: 'team-trace',
        startNs: rows[0].startNs - 1e6, endNs: rows[rows.length - 1].endNs,
        attrs: { 'gen_ai.agent.name': 'team-container', 'openjiuwen.execution.subject.id': 'container-id' } });
    for (const row of rows.filter(s => s.attrs['openjiuwen.execution.subject.kind'] === 'team_member')) {
        row.attrs['openjiuwen.execution.subject.parent_id'] = 'container-id';
    }
    const record = aggregateJiuwenOtlpFromSpans(rows)!;
    verifyTree(buildAgentCallTree(record.interactions, record.task_id)!);
    verifyTree(buildAgentCallTree(toTraceStructureInteractions(record.interactions), record.task_id)!);
});

test('a later real dispatch binds an explicitly nested member and its existing children to the caller', () => {
    const rows = cluster();
    for (const row of rows.filter(s => s.attrs['openjiuwen.execution.subject.id'] === 'expert-a')) {
        row.attrs['openjiuwen.execution.subject.parent_id'] = 'expert-b';
    }
    const dispatch = rows.find(s => s.spanId === 'expert-b/work/send_message')!;
    dispatch.attrs['gen_ai.tool.name'] = 'spawn_teammate';
    dispatch.attrs['gen_ai.tool.call.result'] = { data: { subagent_id: 'expert-a' } };
    const record = aggregateJiuwenOtlpFromSpans(rows)!;
    const root = buildAgentCallTree(record.interactions, record.task_id)!;
    assert.deepEqual(root.children.map(node => node.agentName), ['expert-b']);
    const caller = root.children[0];
    const expert = caller.children.find(node => node.agentName === 'expert-a')!;
    assert.equal(caller.events.find(event => event.toolCallId === dispatch.spanId)?.spawnedChildId, expert.id);
    assert.equal(expert.stats.llmCalls, 3);
    assert.equal(expert.stats.skillCalls, 1);
    assert.equal(expert.depth, 2);
    assert.equal(expert.children[0].depth, 3);
    assert.equal(root.stats.llmCalls, 1);
    const { children } = prepareSubagentExecutions({ parentExecutionId: 'root', parentTaskId: record.task_id!,
        parentFramework: 'jiuwenswarm', interactions: record.interactions }, new Date(0).toISOString());
    const storedCaller = children.find(row => row.execution.agentName === 'expert-b')!;
    assert.equal(children.find(row => row.execution.agentName === 'expert-a')?.execution.parentExecutionId, storedCaller.execution.id);
    const detail = buildAgentCallTree(storedCaller.session.interactions, storedCaller.execution.taskId)!;
    assert.equal(detail.agentName, 'expert-b');
    assert.equal(detail.stats.llmCalls, caller.stats.llmCalls);
    assert.equal(detail.children.find(child => child.sessionId === expert.sessionId)?.stats.llmCalls, expert.stats.llmCalls);
});
