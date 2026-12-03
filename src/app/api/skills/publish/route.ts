import {withCoreControlRoute} from '@/lib/storage-core/control-route';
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

import { isPlatformAdmin, resolveUser } from '@/lib/auth/auth';
import { recordUsageEvent } from '@/lib/usage-analytics/collector';
import { parseSkillFlow } from '@/lib/engine/observability/flow-parser';
import { getSkillVersionAssetPath, getSkillVersionStorageDir } from '@/lib/env';
import { findSkillMd, fileContentToString } from '@/lib/skill-generator/skill-files';
import { db } from '@/lib/storage/prisma';
import { prismaRaw } from '@/lib/storage/prisma';
import fs from 'fs';
import { NextRequest, NextResponse } from 'next/server';
import path from 'path';

function ensureDir(dirPath: string) {
    if (!fs.existsSync(dirPath)) {
        fs.mkdirSync(dirPath, { recursive: true });
    }
}

/**
 * POST /api/skills/publish
 *
 * Publish the current skill-generator session as a skill (or new version of an existing skill).
 *
 * Body: { sessionId: string, user?: string }
 *
 * Rules:
 * - If skill name doesn't exist for the user → create new skill at version 0.
 * - If skill exists → auto-increment version (no error for existing skill).
 * - If the latest saved version has identical SKILL.md content → reject with 409
 *   ("already saved" — nothing changed).
 */
export async function POST(request: NextRequest) {
  return withCoreControlRoute(request,async()=>{
    try {
        const body = await request.json();
        const { sessionId } = body;

        if (!sessionId) {
            return NextResponse.json({ error: 'sessionId is required' }, { status: 400 });
        }

        const authResult = await resolveUser(request, body.user || undefined);
        const user = authResult.username;
        if (!user) {
            return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
        }

        // Load session files from DB
        const session = await (prismaRaw as any).skillGeneratorSession.findUnique({
            where: { id: sessionId },
        });
        if (!session) {
            return NextResponse.json({ error: 'Session not found' }, { status: 404 });
        }
        if (session.user ? session.user !== user : !isPlatformAdmin(user)) {
            return NextResponse.json({ error: 'Unauthorized session' }, { status: 403 });
        }

        let files: Record<string, any> = {};
        try {
            const raw = session.files;
            files = typeof raw === 'string' ? JSON.parse(raw) : (raw || {});
        } catch {
            files = {};
        }

        const entries = Object.entries(files);
        if (entries.length === 0) {
            return NextResponse.json({ error: 'Session has no files' }, { status: 400 });
        }

        // 走共享工具找 SKILL.md：兼容 /workspace/SKILL.md 和 /workspace/<skill>/SKILL.md 两种布局。
        const skillMd = findSkillMd(files);
        if (!skillMd) {
            return NextResponse.json({ error: 'SKILL.md not found in session' }, { status: 400 });
        }
        const skillContent = skillMd.content;
        const extractedName = skillMd.name || 'untitled-skill';
        const extractedDesc = skillMd.description || 'Published from Playground';

        // Look up existing skill
        let skill = await db.findSkill(extractedName, user || null);

        if (skill) {
            // Check for duplicate: compare SKILL.md content with latest version
            const latestVersion = await db.findLatestSkillVersion(skill.id);
            if (latestVersion && latestVersion.content === skillContent) {
                return NextResponse.json(
                    { error: `Skill "${extractedName}" 当前版本内容未发生变化，无需重复保存。` },
                    { status: 409 }
                );
            }
        } else {
            // Create new skill
            skill = await db.createSkill({
                name: extractedName,
                description: extractedDesc,
                visibility: 'private',
                activeVersion: 0,
                user: user || null,
            });
        }

        // Determine next version number
        const lastVersion = await db.findLatestSkillVersion(skill.id);
        const nextVersionNum = lastVersion ? lastVersion.version + 1 : 0;

        const storageBase = getSkillVersionStorageDir(skill.id, nextVersionNum);
        ensureDir(storageBase);

        const savedFilesList: string[] = [];

        // 落盘要扁平化：deployer 期望 assetPath/SKILL.md、assetPath/scripts/...，
        // 不要再嵌一层 skill 文件夹。所以同时剥 /workspace/ 和 skillMd.folder。
        // skill 文件夹之外的散文件不算 skill 的一部分，跳过——避免污染发布产物。
        const skillFolderPrefix = skillMd.folder ? `/workspace/${skillMd.folder}/` : '/workspace/';
        for (const [filePath, fileData] of entries) {
            if (!filePath.startsWith(skillFolderPrefix)) continue;
            const relPath = filePath.slice(skillFolderPrefix.length);
            if (!relPath) continue;

            const content = fileContentToString(fileData);
            const fullPath = path.join(storageBase, relPath);
            ensureDir(path.dirname(fullPath));
            fs.writeFileSync(fullPath, content, 'utf-8');
            savedFilesList.push(relPath);
        }

        const skillVersion = await db.createSkillVersion({
            skillId: skill.id,
            version: nextVersionNum,
            content: skillContent,
            assetPath: getSkillVersionAssetPath(skill.id, nextVersionNum),
            files: JSON.stringify(savedFilesList),
            changeLog: `Published from Playground (v${nextVersionNum})`,
        });

        await db.updateSkill(skill.id, { activeVersion: nextVersionNum });

        parseSkillFlow(skillContent, skill.id, nextVersionNum, user || null)
            .then(result => {
                if (!result.success) {
                    console.warn(`[Publish] Flow parse failed for ${skill.name} v${nextVersionNum}: ${result.error}`);
                }
            })
            .catch(e => console.warn(`[Publish] Flow parse error:`, e));

        recordUsageEvent({
            user: authResult.username,
            featureKey: 'skill',
            eventKey: 'skill.publish',
            route: request.nextUrl.pathname,
        });

        return NextResponse.json({
            success: true,
            skill,
            version: skillVersion,
            isNewSkill: lastVersion === null,
        });

    } catch (error: any) {
        if (error?.status === 401 || error?.status === 403) throw error;
        console.error('[Publish] Error:', error);
        return NextResponse.json({ error: error.message }, { status: 500 });
    }

  },["write","execute"]);
}
