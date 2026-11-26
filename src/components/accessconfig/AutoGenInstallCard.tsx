'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { autoGenInstallCommand, autoGenIntegrationCode, parseAutoGenManifest, type AutoGenPackageManifest } from '@/lib/ingest/setup/autogen-install';

export function AutoGenInstallCard({ baseUrl, apiKey, locale, copied, onCopy }: {
    baseUrl: string; apiKey?: string | null; locale: string; copied: string | null;
    onCopy: (text: string, key: string) => void;
}) {
    const zh = locale === 'zh';
    const [packages, setPackages] = useState<{ baseUrl: string; manifest: AutoGenPackageManifest | null } | null>(null);
    useEffect(() => {
        if (!baseUrl) return;
        const controller = new AbortController();
        fetch(baseUrl + '/autogen/packages/manifest.json', { cache: 'no-store', signal: controller.signal })
            .then(response => { if (!response.ok) throw new Error('Packages unavailable'); return response.json(); })
            .then(value => { if (!controller.signal.aborted) setPackages({ baseUrl, manifest: parseAutoGenManifest(value) }); })
            .catch(() => { if (!controller.signal.aborted) setPackages({ baseUrl, manifest: null }); });
        return () => controller.abort();
    }, [baseUrl]);
    const current = packages?.baseUrl === baseUrl ? packages : null;
    const command = current?.manifest ? autoGenInstallCommand(baseUrl, current.manifest) : '';
    const refresh = current?.manifest ? autoGenInstallCommand(baseUrl, current.manifest, true) + '\npython -m pip check' : '';
    const env = `AGENT_INSIGHT_URL=${baseUrl}\nAGENT_INSIGHT_API_KEY=${apiKey || '<API_KEY>'}`;
    const snippet = autoGenIntegrationCode();
    const block = 'overflow-x-auto rounded-md bg-background-secondary p-3 text-xs whitespace-pre-wrap break-words';
    const copy = (text: string, key: string) => <Button size="sm" variant="outline" disabled={!text} onClick={() => onCopy(text, key)}>{copied === key ? (zh ? '已复制' : 'Copied') : (zh ? '复制' : 'Copy')}</Button>;
    return <section className="rounded-lg border border-border bg-card p-4 space-y-3" aria-label="AutoGen Trace">
        <h3 className="text-sm font-semibold text-foreground">AutoGen Trace</h3>
        <p className="text-xs text-foreground-muted">{zh ? '在 MAS 的 Python 环境安装 SDK，配置平台地址与 Key，再调整 Agent 导入和任务入口。保留原有工具与 Team 编排。' : 'Install in the MAS Python environment, configure the platform URL and key, then update the Agent import and task entry. Keep existing tools and Team orchestration.'}</p>
        {command ? <>
            <p className="text-xs text-foreground-muted">{zh ? '1. 安装 SDK' : '1. Install SDK'} · v{current?.manifest?.version}</p>
            <pre className={block}>{command}</pre>{copy(command, 'autogen-install')}
        </> : <p role="status" className="text-xs text-foreground-muted">{current ? (zh ? 'AutoGen 安装包未部署，不影响平台其他功能。请维护者运行 node scripts/build-autogen-packages.cjs 并部署产物。' : 'Packages unavailable; other platform features remain available. Ask the maintainer to run node scripts/build-autogen-packages.cjs and deploy the artifacts.') : (zh ? '正在读取安装包信息…' : 'Loading package information…')}</p>}
        <details className="text-xs text-foreground-muted">
            <summary className="cursor-pointer">{zh ? '配置与代码接入' : 'Configuration and application code'}</summary>
            <div className="mt-3 space-y-3">
                <p>{zh ? '2. 添加到 MAS 启动目录的 .env，保留其他配置' : '2. Add to .env in the MAS working directory, preserving other settings'}</p>
                <pre className={block}>{env}</pre>{copy(apiKey && baseUrl ? env : '', 'autogen-env')}
                <p>{zh ? '3. 常规 AssistantAgent 项目修改两处，保留创建语句、工具和 Team 编排。' : '3. For standard AssistantAgent projects, update two places; keep constructors, tools and Team orchestration.'}</p>
                <p className="font-semibold">{zh ? '① 找到创建 AssistantAgent 的文件，替换导入' : '① Replace the import in files that create AssistantAgent'}</p>
                <p>{zh ? '修改前' : 'Before'}</p><pre className={block}>{snippet.imports.before}</pre>
                <p>{zh ? '修改后' : 'After'}</p><pre className={block}>{snippet.imports.after}</pre>{copy(snippet.imports.after, 'autogen-import')}
                <p className="font-semibold">{zh ? '② 找到原来的任务执行位置，替换调用' : '② Replace the call at the existing task entry'}</p>
                <p>{zh ? '修改前' : 'Before'}</p><pre className={block}>{snippet.run.before}</pre>
                <p>{zh ? '修改后' : 'After'}</p><pre className={block}>{snippet.run.after}</pre>{copy(snippet.run.after, 'autogen-run')}
                <p>{zh ? '以上片段放在原有 async 函数中，沿用 team、task 和其他运行参数。Agent 分散在多个文件时，分别替换对应文件的导入；任务入口文件也需导入 AutoGenTrace。' : 'Use these snippets inside the existing async function, preserving team, task and other run arguments. Update each file that creates Agents; also import AutoGenTrace at the task entry.'}</p>
                <p className="font-semibold">{zh ? '流式执行：用下面这段替换任务入口（二选一）' : 'Streaming: use this task entry instead (choose one)'}</p>
                <pre className={block}>{snippet.stream}</pre>{copy(snippet.stream, 'autogen-stream')}
                <p>{zh ? 'print(message) 可换成原有消息处理，aclosing 保证提前停止读取时关闭流。' : 'Keep your existing message handling in place of print(message). aclosing closes the stream if reading stops early.'}</p>
                <p className="font-semibold">{zh ? '其他官方或自定义 Agent：保留官方类，通过 insight.agent() 创建' : 'Other official or custom Agents: keep the original class and create via insight.agent()'}</p>
                <pre className={block}>{snippet.otherAgent}</pre>{copy(snippet.otherAgent, 'autogen-other-agent')}
                <p>{zh ? '在采集器上下文内创建这类 Agent 和 Team；跨文件或函数时，将同一个 insight 逐层传入创建函数，如 get_executor_agent(executor, insight)。' : 'Create these Agents and their Team inside the collector context. Pass the same insight through factory functions, e.g. get_executor_agent(executor, insight).'}</p>
                <p>{zh ? 'AssistantAgent 导入别名是函数工厂；需要继承或 isinstance 时，保留官方类并使用 insight.agent()。长驻服务初始化一次采集器，所有任务结束后退出；模型客户端由 MAS 关闭。' : 'The AssistantAgent alias is a factory. For subclassing or isinstance, retain the official class and use insight.agent(). Long-running services keep one collector until all tasks finish; the MAS closes model clients.'}</p>
                <p>{zh ? 'MAS 在其他机器运行时，安装命令和 .env 中的平台地址都应换成该机器可访问的地址，不能使用 localhost。' : 'For a remote MAS, replace the platform URL in both the install command and .env with an address reachable from that machine; do not use localhost.'}</p>
                {refresh && <><p>{zh ? '已安装同版本？只更新 SDK，不重装其他依赖：' : 'Already installed? Refresh only the SDK, preserving dependencies:'}</p><pre className={block}>{refresh}</pre>{copy(refresh, 'autogen-refresh')}</>}
                <p>{zh ? '已验证 AutoGen 0.4.9、0.5.7、0.6.2、0.7.5。完整轨迹在任务结束后查看。' : 'Verified AutoGen 0.4.9, 0.5.7, 0.6.2, 0.7.5. View the complete trace after the task finishes.'}</p>
            </div>
        </details>
    </section>;
}
