import path from 'node:path';
import type { NextConfig } from 'next';

const apiUrl = process.env.AGENT_INSIGHT_API_URL ?? 'http://127.0.0.1:4310';
const workspaceRoot = path.resolve(__dirname, '../..');
const config: NextConfig = {
  poweredByHeader: false,
  experimental: {
    // A dataset draft includes a JSON envelope around the document.
    proxyClientMaxBodySize: 65 * 1024 ** 2,
    // Two 120-second static review attempts plus time to persist and return the result.
    proxyTimeout: 250_000,
  },
  turbopack: { root: workspaceRoot },
  ...(process.env.AGENT_INSIGHT_WEB_STANDALONE === '1' && {
    output: 'standalone',
    outputFileTracingRoot: workspaceRoot,
  }),
  async rewrites() {
    const backend = apiUrl.replace(/\/$/, '');
    return [
      { source: '/install', destination: backend + '/install' },
      { source: '/v1/:path*', destination: backend + '/v1/:path*' },
    ];
  },
};
export default config;
