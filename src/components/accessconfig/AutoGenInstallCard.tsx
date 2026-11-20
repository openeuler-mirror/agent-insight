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
        </> : <p role="status" className="text-xs text-foreground-muted">{current ? (zh ? '安装包尚未就绪，请联系维护者构建并部署 AutoGen wheel。' : 'Packages unavailable. Ask the maintainer to build and deploy the AutoGen wheel.') : (zh ? '正在读取安装包信息…' : 'Loading package information…')}</p>}
        <details className="text-xs text-foreground-muted">
            <summary className="cursor-pointer">{zh ? '配置与代码接入' : 'Configuration and application code'}</summary>
            <div className="mt-3 space-y-3">
                <p>{zh ? '2. 添加到 MAS 自己的 .env，保留其他配置' : '2. Add to the MAS .env, preserving other settings'}</p>
                <pre className={block}>{env}</pre>{copy(apiKey && baseUrl ? env : '', 'autogen-env')}
                <p>{zh ? '3. 修改两处代码，保留原有 Agent 创建语句、工具和 Team 编排。' : '3. Update two places, keeping existing Agent constructors, tools and Team orchestration.'}</p>
                <p className="font-semibold">{zh ? '① 找到创建 Agent 的文件，替换导入' : '① Replace the import in files that create Agents'}</p>
                <p>{zh ? '修改前' : 'Before'}</p><pre className={block}>{snippet.imports.before}</pre>
                <p>{zh ? '修改后' : 'After'}</p><pre className={block}>{snippet.imports.after}</pre>{copy(snippet.imports.after, 'autogen-import')}
                <p className="font-semibold">{zh ? '② 找到原来的任务执行位置，替换调用' : '② Replace the call at the existing task entry'}</p>
                <p>{zh ? '修改前' : 'Before'}</p><pre className={block}>{snippet.run.before}</pre>
                <p>{zh ? '修改后' : 'After'}</p><pre className={block}>{snippet.run.after}</pre>{copy(snippet.run.after, 'autogen-run')}
                <p>{zh ? '示例位于原有 async 函数中，team、task 和其他运行参数沿用原程序。Agent 分散在多个文件时，每个创建 Agent 的相关文件替换一次导入。长驻服务在应用启动时进入一次采集器上下文，等待所有任务结束后退出；流式执行使用 insight.run_stream()，清理方式见接入指南。' : 'Use the existing async function, team, task and other run arguments. Update the import in each file that creates Agents. Long-running services enter one collector context at startup and exit after all tasks finish. For streaming use insight.run_stream(); see the guide for cleanup.'}</p>
                <p>{zh ? 'AssistantAgent 是函数工厂。需要继承、isinstance 或自定义 Agent 时，保留官方类并通过 insight.agent() 创建。采集器退出时自动清理，模型客户端仍由 MAS 关闭。' : 'AssistantAgent is a factory. For subclassing, isinstance or custom Agents, keep the official class and use insight.agent(). The collector cleans up on exit; the MAS still owns model client cleanup.'}</p>
                {refresh && <><p>{zh ? '已安装同版本？只更新 SDK，不重装其他依赖：' : 'Already installed? Refresh only the SDK, preserving dependencies:'}</p><pre className={block}>{refresh}</pre>{copy(refresh, 'autogen-refresh')}</>}
                <p>{zh ? '已验证 AutoGen 0.4.9、0.5.7、0.6.2、0.7.5。完整轨迹在任务结束后查看。' : 'Verified AutoGen 0.4.9, 0.5.7, 0.6.2, 0.7.5. View the complete trace after the task finishes.'}</p>
            </div>
        </details>
    </section>;
}
