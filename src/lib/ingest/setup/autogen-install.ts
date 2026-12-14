export interface AutoGenPackageManifest {
    schema: 1;
    version: string;
    artifacts: { distribution: 'agent-insight-autogen'; version: string; filename: string; sha256: string }[];
}

export function parseAutoGenManifest(value: unknown): AutoGenPackageManifest {
    if (!value || typeof value !== 'object') throw new Error('Invalid AutoGen manifest');
    const m = value as Record<string, unknown>;
    if (m.schema !== 1 || typeof m.version !== 'string' || !/^[0-9][a-zA-Z0-9._-]*$/.test(m.version) ||
        !Array.isArray(m.artifacts) || m.artifacts.length !== 1) throw new Error('Invalid AutoGen manifest');
    const a = m.artifacts[0];
    if (!a || typeof a !== 'object' || a.distribution !== 'agent-insight-autogen' || a.version !== m.version ||
        a.filename !== `agent_insight_autogen-${m.version}-py3-none-any.whl` ||
        typeof a.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(a.sha256)) throw new Error('Invalid AutoGen artifact');
    return { schema: 1, version: m.version, artifacts: [{ distribution: a.distribution, version: a.version, filename: a.filename, sha256: a.sha256 }] };
}

export function autoGenInstallCommand(baseUrl: string, manifest: AutoGenPackageManifest, reinstall = false): string {
    const url = new URL(baseUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash ||
        /[\s"'`$\\]/.test(baseUrl)) throw new Error('Invalid platform URL');
    const m = parseAutoGenManifest(manifest);
    const root = baseUrl.replace(/\/$/, '') + '/autogen/packages/' + m.version + '/';
    const flags = reinstall ? ' --force-reinstall --no-deps --no-cache-dir' : '';
    return `python -m pip install${flags} "${root}${m.artifacts[0].filename}"`;
}

export function autoGenIntegrationCode() {
    return {
        imports: {
            before: 'from autogen_agentchat.agents import AssistantAgent',
            after: 'from agent_insight_autogen import AssistantAgent',
        },
        run: {
            before: 'result = await team.run(task=task)',
            after: `from agent_insight_autogen import AutoGenTrace

async with AutoGenTrace.from_env() as insight:
    result = await insight.run(team, task=task)`,
        },
        stream: `from contextlib import aclosing
from agent_insight_autogen import AutoGenTrace

async with AutoGenTrace.from_env() as insight:
    async with aclosing(insight.run_stream(team, task=task)) as stream:
        async for message in stream:
            print(message)`,
        otherAgent: `from autogen_agentchat.agents import CodeExecutorAgent

def get_executor_agent(executor, insight):
    return insight.agent(
        CodeExecutorAgent, name="executor", code_executor=executor
    )`,
    };
}
