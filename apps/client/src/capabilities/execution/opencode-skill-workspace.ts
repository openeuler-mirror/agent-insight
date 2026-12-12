import { createHash } from 'node:crypto';
import { copyFile, mkdir, realpath, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { ApplicationError } from '../../../../../packages/core/foundation/common/errors/runtime';
import type { DeviceSkillExecution } from '../../../../../packages/core/foundation/device-protocol/evaluation-execution';
import type { OpenCodeRun } from '../../../../../extensions/observation/agent-runtimes/opencode/otlp';
import { readOpenCodeSkillEvidence, type NativeSkillMetadata } from '../../../../../extensions/observation/agent-runtimes/opencode/skill-evidence';
import { checkOpenCodeSkillIsolation, readOpenCodeSkillProfile } from './device-platforms';

const unavailable = () => new ApplicationError({ code: 'DEVICE_SKILL_ISOLATION_UNAVAILABLE', category: 'unavailable',
  safeMessage: '无法在设备上隔离 Skill 版本。请检查 OpenCode 的本机配置及采集器。', retryable: false });
const unverified = () => new ApplicationError({ code: 'DEVICE_SKILL_NOT_VERIFIED', category: 'invalid-content',
  safeMessage: '未能验证 OpenCode 加载了本次任务指定的 Skill 文件。', retryable: false });

export async function prepareOpenCodeSkillWorkspace(binary: string, temporary: string, agent: string,
  execution: DeviceSkillExecution, sourceEnv: NodeJS.ProcessEnv, signal?: AbortSignal) {
  const profile = await readOpenCodeSkillProfile(binary, agent, signal);
  if (!profile) throw unavailable();
  const root = await realpath(temporary);
  const cwd = join(root, 'workspace');
  const skills = join(cwd, '.opencode', 'skills');
  const configRoot = join(root, 'config', 'opencode');
  const home = join(root, 'home');
  const collector = join(configRoot, 'plugins', 'opencode-collector.js');
  await Promise.all([mkdir(skills, { recursive: true }), mkdir(dirname(collector), { recursive: true }), mkdir(home)]);
  await copyFile(profile.collector, collector);
  const snapshot = execution.skill;
  const directory = snapshot ? join(skills, snapshot.name) : undefined;
  if (snapshot && directory) {
    for (const [path, content] of Object.entries(snapshot.files)) {
      const file = join(directory, path);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, content, { flag: 'wx', mode: path.startsWith('scripts/') ? 0o700 : 0o600 });
    }
  }
  const allow = (action: string, resource = '*') => ({ action, resource, effect: 'allow' });
  const permissions = [{ action: '*', resource: '*', effect: 'deny' },
    ...['read', 'glob', 'grep', 'list', 'shell', 'webfetch', 'external_directory'].map(action => allow(action)),
    allow('edit', cwd.replaceAll('\\', '/') + '/*'),
    ...(snapshot ? [allow('skill', snapshot.name)] : []),
  ];
  const policies = [{ action: 'integration.use', resource: 'skill:*', effect: 'deny' },
    ...(snapshot ? [allow('integration.use', 'skill:' + snapshot.name)] : [])];
  const instruction = snapshot
    ? `You must load the "${snapshot.name}" Skill via the skill tool before attempting the user's task. Use only the Skill loaded from this workspace.`
    : 'This is the control group. Do not load or read any Skill. Use only the model and ordinary tools.';
  const system = [profile.agent?.system, instruction, 'Run without asking the user for confirmation.'].filter(Boolean).join('\n');
  const config = { providers: profile.providers, model: profile.model,
    agents: { [agent]: { ...profile.agent, system, permissions } }, permissions, policies, skills: [skills] };
  const configPath = join(configRoot, 'opencode.json');
  await writeFile(configPath, JSON.stringify(config), { mode: 0o600 });
  const originalHome = sourceEnv.HOME || sourceEnv.USERPROFILE;
  const env = { ...sourceEnv, PWD: cwd, HOME: home, USERPROFILE: home, OPENCODE_TEST_HOME: home,
    XDG_CONFIG_HOME: dirname(configRoot), XDG_STATE_HOME: join(root, 'state'), OPENCODE_CONFIG: configPath,
    OPENCODE_CONFIG_DIR: configRoot, OPENCODE_CONFIG_CONTENT: undefined, OPENCODE_PERMISSION: undefined,
    OPENCODE_CONFIG_PROJECT_DISABLE: 'true', OPENCODE_DISABLE_PROJECT_CONFIG: 'true', OPENCODE_DISABLE_CLAUDE_CODE: 'true',
    XDG_DATA_HOME: sourceEnv.XDG_DATA_HOME || (originalHome && join(originalHome, '.local', 'share')),
    XDG_CACHE_HOME: sourceEnv.XDG_CACHE_HOME || (originalHome && join(originalHome, '.cache')),
  };
  if (!await checkOpenCodeSkillIsolation(binary, root, cwd, env, signal)) throw unavailable();
  const pinned = snapshot && directory ? { name: snapshot.name, version: snapshot.version, directory,
    contentSha256: createHash('sha256').update(snapshot.files['SKILL.md']).digest('hex') } : undefined;
  return {
    cwd, env,
    async verify(run: OpenCodeRun) {
      let loaded = false;
      for (const message of run.interactions) {
        for (const part of message.parts ?? []) {
          const state = part.state;
          if (part.tool !== 'skill' || state?.status !== 'completed') continue;
          const metadata = state.metadata as (NativeSkillMetadata & { metadata?: NativeSkillMetadata }) | undefined;
          const requested = (state.input as { id?: unknown } | undefined)?.id;
          const evidence = pinned && typeof state.output === 'string' &&
            await readOpenCodeSkillEvidence(requested, state.output, metadata?.metadata ?? metadata, pinned);
          if (!evidence) throw unverified();
          state.skillEvidence = evidence;
          loaded = true;
        }
      }
      if (pinned && !loaded) throw unverified();
    },
  };
}
