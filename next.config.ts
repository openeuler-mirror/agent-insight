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

import type { NextConfig } from "next";
import { config } from "dotenv";
import path from "path";
import { assertSupportedHomeEnv, getAgentInsightHome } from './scripts/agent-insight-home.cjs';

const agentInsightHome = getAgentInsightHome();

const managedEnv = config({ path: path.join(agentInsightHome, ".env") });
assertSupportedHomeEnv(managedEnv.parsed || {});
const projectEnv = config();
assertSupportedHomeEnv(projectEnv.parsed || {});
assertSupportedHomeEnv();
process.env.AGENT_INSIGHT_HOME = agentInsightHome;

if (process.env.NODE_ENV !== 'production' || process.argv.some(arg => arg === 'build')) {
  require('./scripts/build-trace-dataset-worker.cjs').buildTraceDatasetWorker();
}

function previewDevOrigins(): string[] {
  const origins = new Set<string>();
  for (const value of [
    process.env.NIGHTSHIFT_PREVIEW_PUBLIC_HOSTNAME,
    process.env.NIGHTSHIFT_PREVIEW_PUBLIC_ORIGIN,
  ]) {
    const raw = (value || '').trim();
    if (!raw) continue;
    origins.add(raw);
    try {
      const parsed = new URL(raw.includes('://') ? raw : `https://${raw}`);
      origins.add(parsed.host);
      origins.add(parsed.hostname);
    } catch {
      // 非法值由 Next 自行忽略，不阻断启动。
    }
  }
  return [...origins];
}

const nextConfig: NextConfig = {
  basePath: process.env.NEXT_PUBLIC_URL_PREFIX || '',
  // 开发服务器默认拦截跨站访问 /_next/* 与 HMR：经隧道访问时浏览器拿不到客户端 chunk，
  // 页面会停在首屏静态内容（例如「加载中…」）。隧道地址由预览进程注入，按实际主机放行。
  allowedDevOrigins: previewDevOrigins(),
  output: 'standalone',
  // Worktrees must not inherit a home-directory lockfile as the tracing root.
  outputFileTracingRoot: process.cwd(),
  typescript: {
    tsconfigPath: 'tsconfig.next.json',
  },
  serverExternalPackages: ["node-fetch", "pg"],
  // Keep local/temp & non-runtime dirs out of the standalone bundle, otherwise
  // next build sweeps them in (e.g. the gitignored ./exclude scratch dir can be
  // 1GB+ of local logs, bloating the npm package non-deterministically per machine).
  outputFileTracingExcludes: {
    '*': [
      'config/**/*.local.yaml',
      '**/config/storage.local.json',
      'config/storage.local.json',
      '**/config/deployment/storage.ini',
      '.git/**',
      'tmp/**',
      '*.tar',
      '*.tar.*',
      '*.tgz',
      '*.zip',
      'exclude/**',
      'tests/**',
      'test/**',
      'skillbench/**',
      'features/**',
      'tools/**',
      'docs/**',
      'design/**',
      'data/**',
    ],
  },
  // Next 16.1.4's webpack tracer misses several relative Next runtime
  // dependencies, leaving an otherwise successful standalone build unable to boot.
  outputFileTracingIncludes: {
    '/api/ingest/setup/mcts-xgovernor{,/**}': [
      'scripts/agent-trace-collectors/mcts-xgovernor-proxy/*.cjs',
      'scripts/agent-trace-collectors/shared/collaboration-transport.cjs',
      'scripts/agent-trace-collectors/shared/trace-transport.cjs',
      'services/executor/src/mcts-config.cjs',
      'services/executor/src/mcts-failure.cjs',
    ],
    '*': [
      'generated/trace-datasets/worker.cjs',
      'packages/project-config/**',
      'packages/agent-runtime/**',
      'services/executor/runtimes/**',
      'config/benchmark/platform.yaml',
      'config/benchmark/evaluator.yaml',
      'config/benchmark/executor.yaml',
      'node_modules/next/dist/server/mcp/**/*',
      'node_modules/next/dist/next-devtools/**/*',
      'node_modules/next/dist/lib/metadata/**/*',
      'node_modules/next/dist/pages/**/*',
    ],
  },
  // git worktree 场景：cwd 在 <main>/.claude/worktrees/<id>，依赖装在主仓库 node_modules，
  // worktree 本地 node_modules 不完整——root 必须指向主仓库根，turbopack 才解析得到 next。
  // 非 worktree 场景：不显式设置 root。Windows 上把 root 设为绝对路径会触发 Turbopack
  // 的 "Invalid distDirRoot" panic（distDir .next 被判为逃出 projectPath），默认值反而安全。
  turbopack: (() => {
    const cwd = path.resolve('.');
    const m = cwd.match(/^(.*)[/\\]\.claude[/\\]worktrees[/\\][^/\\]+$/);
    return m ? { root: m[1] } : {};
  })(),
  experimental: {
      serverActions: {
          allowedOrigins: ["*"] //
      }
  },
  async rewrites() {
    const urlPrefix = process.env.NEXT_PUBLIC_URL_PREFIX || '';

    // OTel ingestion at root (so OTel collectors can post to /v1/traces directly)
    const baseRewrites: { source: string; destination: string }[] = [
      { source: '/v1/traces',  destination: '/api/ingest/otel/v1/traces' },
      { source: '/v1/logs',    destination: '/api/ingest/otel/v1/logs' },
      { source: '/v1/metrics', destination: '/api/ingest/otel/v1/metrics' },
    ];

    // Backward-compat aliases: after the layered restructure, legacy flat
    // /api/* URLs continue to resolve to the new ingest/observe/eval/* paths.
    // External clients (uploaders, watchers, OpenCode plugins, OTel collectors)
    // and any cached frontend code may still hit the old paths.
    const legacyAliases: { source: string; destination: string }[] = [
      // ingest layer
      { source: '/api/otel/v1/:path*',         destination: '/api/ingest/otel/v1/:path*' },
      { source: '/api/proxy/:taskId/:path*',   destination: '/api/ingest/proxy/:taskId/:path*' },
      { source: '/api/proxy/:taskId',          destination: '/api/ingest/proxy/:taskId' },
      { source: '/api/upload',                 destination: '/api/ingest/upload' },
      { source: '/api/parse-document',         destination: '/api/ingest/parse-document' },
      { source: '/api/setup',                  destination: '/api/ingest/setup' },
      { source: '/api/setup/:path*',           destination: '/api/ingest/setup/:path*' },
      { source: '/api/sync/:path*',            destination: '/api/ingest/sync/:path*' },
      { source: '/api/v1/:path*',              destination: '/api/ingest/v1/:path*' },

      // observe layer
      { source: '/api/data',                   destination: '/api/observe/data' },
      { source: '/api/session',                destination: '/api/observe/session' },
      { source: '/api/executions/:path*',      destination: '/api/observe/executions/:path*' },
      { source: '/api/task-stats',             destination: '/api/observe/task-stats' },

      // eval layer
      { source: '/api/settings',               destination: '/api/eval/settings' },
      { source: '/api/settings/test',          destination: '/api/eval/settings/test' },
      { source: '/api/rejudge',                destination: '/api/eval/rejudge' },
      { source: '/api/evaluation',             destination: '/api/eval/evaluation' },
      { source: '/api/config',                 destination: '/api/eval/config' },
      { source: '/api/config/:path*',          destination: '/api/eval/config/:path*' },
    ];

    const rewrites = [...baseRewrites, ...legacyAliases];

    if (urlPrefix) {
      rewrites.push({
        source: `${urlPrefix}/api/:path*`,
        destination: '/api/:path*',
      });
    }

    return rewrites;
  },
};

// Docker source builds share /app/node_modules through an absolute symlink.
// Tracing that alias into standalone can copy files back into the image dependencies.
if (process.env.AGENT_INSIGHT_SOURCE_DIR && path.resolve('.') === '/app/source') {
  nextConfig.turbopack = { ...nextConfig.turbopack, root: '/app' };
  const excludes = nextConfig.outputFileTracingExcludes || {};
  nextConfig.outputFileTracingExcludes = {
    ...excludes,
    '*': [...(excludes['*'] || []), 'node_modules', 'node_modules/**'],
  };
}

export default nextConfig;
