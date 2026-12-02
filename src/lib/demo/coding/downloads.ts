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

import fs from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';

import { ReliabilityError } from '@/lib/reliability/client-registry';
import { getDemoSkillComparison } from './service';
import { readDemoSkillImprovedSource, readDemoSkillSource } from './skill-asset';

export type DemoSkillDownloadKind = 'initial' | 'optimized';
export type DemoExampleDownloadKind = 'initial' | 'fixed';

function exampleRootCandidates(): string[] {
  return [
    path.join(process.cwd(), 'examples', 'coding-demo'),
    path.join(process.cwd(), '..', 'examples', 'coding-demo'),
  ];
}

function resolveExampleRoot(): string {
  for (const candidate of exampleRootCandidates()) {
    if (fs.existsSync(path.join(candidate, 'README.md'))) return candidate;
  }
  throw new ReliabilityError('DEMO_ASSETS_MISSING', '示例工程资产不存在，请检查安装包是否完整', 500);
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'fixtures']);
const SKIP_FILES = new Set([path.join('test', 'acceptance.result.json')]);

function buildExampleZip(kind: DemoExampleDownloadKind): Buffer {
  const root = resolveExampleRoot();
  const referenceSrc = path.join(root, 'fixtures', 'reference', 'src');
  const zip = new AdmZip();

  const walk = (directory: string): void => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (entry.isDirectory() && SKIP_DIRS.has(entry.name)) continue;
      const absolute = path.join(directory, entry.name);
      const relative = path.relative(root, absolute);
      if (entry.isDirectory()) {
        walk(absolute);
        continue;
      }
      if (SKIP_FILES.has(relative)) continue;
      let content = fs.readFileSync(absolute);
      if (kind === 'fixed' && relative.startsWith(`src${path.sep}`)) {
        const referenceFile = path.join(referenceSrc, entry.name);
        if (fs.existsSync(referenceFile)) content = fs.readFileSync(referenceFile);
      }
      zip.addFile(path.posix.join('coding-demo', relative.split(path.sep).join('/')), content);
    }
  };

  walk(root);
  return zip.toBuffer();
}

export function readDemoExampleDownload(kind: DemoExampleDownloadKind): { body: Uint8Array; filename: string } {
  return {
    body: new Uint8Array(buildExampleZip(kind)),
    filename: kind === 'fixed' ? 'coding-demo-optimized.zip' : 'coding-demo-original.zip',
  };
}

export async function readDemoSkillDownload(
  user: string,
  sessionId: string | null,
  kind: DemoSkillDownloadKind,
): Promise<{ body: Uint8Array; filename: string }> {
  if (kind === 'initial') {
    return {
      body: new Uint8Array(Buffer.from(readDemoSkillSource(), 'utf8')),
      filename: 'patchCodingAgent-v1.md',
    };
  }
  if (!sessionId) {
    throw new ReliabilityError('DEMO_SESSION_REQUIRED', '下载优化后的 Skill 需要指定示例会话', 400);
  }
  const comparison = await getDemoSkillComparison(user, sessionId);
  const current = comparison.versions.find(version => version.version === comparison.currentVersion)
    || comparison.versions.find(version => version.version === comparison.initialVersion);
  const version = current?.version ?? comparison.currentVersion ?? 2;
  const content = current?.content || readDemoSkillImprovedSource();
  return {
    body: new Uint8Array(Buffer.from(content, 'utf8')),
    filename: `patchCodingAgent-v${version}.md`,
  };
}

export function parseDemoSkillDownloadKind(value: string | null): DemoSkillDownloadKind {
  return value === 'optimized' ? 'optimized' : 'initial';
}

export function parseDemoExampleDownloadKind(value: string | null): DemoExampleDownloadKind {
  return value === 'fixed' ? 'fixed' : 'initial';
}
