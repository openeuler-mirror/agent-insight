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
import { createHash } from 'node:crypto';

import { prisma } from '@/lib/storage/prisma';
import { getSkillVersionStorageDir } from '@/lib/env';
import { ReliabilityError } from '@/lib/reliability/client-registry';
import { DEMO_SKILL_NAME } from './types';

const SKILL_ASSET_CANDIDATES = [
  path.join(process.cwd(), 'examples', 'coding-demo', 'skills', DEMO_SKILL_NAME, 'v1', 'SKILL.md'),
  path.join(process.cwd(), '..', 'examples', 'coding-demo', 'skills', DEMO_SKILL_NAME, 'v1', 'SKILL.md'),
];

export function readDemoSkillSource(): string {
  for (const candidate of SKILL_ASSET_CANDIDATES) {
    if (fs.existsSync(candidate)) return fs.readFileSync(candidate, 'utf8');
  }
  throw new ReliabilityError('DEMO_SKILL_ASSET_MISSING', '示例 Skill 资产不存在，请检查安装包是否完整', 500);
}

/**
 * 首次创建 demo session 时按需准备用户私有的 patchCodingAgent。
 * 已存在同名 Skill 时不覆盖用户内容，只在没有任何版本时补 v1。
 */
export async function ensureDemoSkill(user: string): Promise<{ skillId: string; activeVersion: number; created: boolean }> {
  const existing = await prisma.skill.findFirst({ where: { user, name: DEMO_SKILL_NAME } });
  if (existing) {
    const latest = await prisma.skillVersion.findFirst({
      where: { skillId: existing.id },
      orderBy: { version: 'desc' },
    });
    if (latest) {
      return { skillId: existing.id, activeVersion: existing.activeVersion ?? latest.version, created: false };
    }
    const version = 1;
    const storage = getSkillVersionStorageDir(existing.id, version);
    fs.mkdirSync(storage, { recursive: true });
    const content = readDemoSkillSource();
    fs.writeFileSync(path.join(storage, 'SKILL.md'), content, 'utf8');
    await prisma.skillVersion.create({
      data: {
        skillId: existing.id,
        version,
        content,
        assetPath: `data/storage/skills/${existing.id}/v${version}`,
        files: JSON.stringify(['SKILL.md']),
        changeLog: '端到端 Coding 示例初始版本',
      },
    });
    await prisma.skill.update({ where: { id: existing.id }, data: { activeVersion: version } });
    return { skillId: existing.id, activeVersion: version, created: true };
  }

  const skill = await prisma.skill.create({
    data: {
      name: DEMO_SKILL_NAME,
      description: '端到端 Coding 示例使用的修复 Skill',
      visibility: 'private',
      user,
      author: user,
      activeVersion: 0,
    },
  });
  const version = 1;
  const storage = getSkillVersionStorageDir(skill.id, version);
  fs.mkdirSync(storage, { recursive: true });
  const content = readDemoSkillSource();
  fs.writeFileSync(path.join(storage, 'SKILL.md'), content, 'utf8');
  await prisma.skillVersion.create({
    data: {
      skillId: skill.id,
      version,
      content,
      assetPath: `data/storage/skills/${skill.id}/v${version}`,
      files: JSON.stringify(['SKILL.md']),
      changeLog: '端到端 Coding 示例初始版本',
    },
  });
  await prisma.skill.update({ where: { id: skill.id }, data: { activeVersion: version } });
  return { skillId: skill.id, activeVersion: version, created: true };
}

export interface DemoArtifactFile {
  path: string;
  content: string;
  sha256: string;
}

export async function loadDemoSkillArtifact(user: string, name: string, version: number): Promise<{
  skillName: string;
  version: number;
  files: DemoArtifactFile[];
}> {
  if (name !== DEMO_SKILL_NAME) {
    throw new ReliabilityError('DEMO_SKILL_NOT_FOUND', '示例只支持 patchCodingAgent', 404);
  }
  if (!Number.isInteger(version) || version < 0) {
    throw new ReliabilityError('DEMO_SKILL_VERSION_INVALID', 'Skill 版本不合法', 400);
  }
  const skill = await prisma.skill.findFirst({ where: { user, name } });
  if (!skill) throw new ReliabilityError('DEMO_SKILL_NOT_FOUND', '示例 Skill 不存在', 404);
  const row = await prisma.skillVersion.findFirst({ where: { skillId: skill.id, version } });
  if (!row) throw new ReliabilityError('DEMO_SKILL_VERSION_NOT_FOUND', 'Skill 版本不存在', 404);

  const listed = (() => {
    try {
      const parsed = JSON.parse(row.files || '[]');
      return Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
      return [];
    }
  })();
  const relativePaths = listed.length ? listed : ['SKILL.md'];
  const storage = getSkillVersionStorageDir(skill.id, version);
  const files: DemoArtifactFile[] = [];
  for (const relative of relativePaths) {
    const clean = relative.replace(/^\/+/, '');
    if (!clean || clean.includes('..')) {
      throw new ReliabilityError('DEMO_SKILL_ASSET_INVALID', `Skill 文件路径不合法: ${relative}`, 500);
    }
    const full = path.join(storage, clean);
    let content: Buffer;
    if (fs.existsSync(full)) {
      content = fs.readFileSync(full);
    } else if (clean === 'SKILL.md') {
      content = Buffer.from(row.content || '', 'utf8');
    } else {
      continue;
    }
    files.push({
      path: clean,
      content: content.toString('utf8'),
      sha256: createHash('sha256').update(content).digest('hex'),
    });
  }
  if (!files.length) throw new ReliabilityError('DEMO_SKILL_ASSET_INVALID', 'Skill 版本没有可下发文件', 500);
  return { skillName: name, version, files };
}
