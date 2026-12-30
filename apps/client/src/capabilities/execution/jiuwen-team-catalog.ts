import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
import {
  currentTeamDirectory, isTeamAsset, isTeamQuota, type TeamAsset, type TeamCatalogSync, type TeamQuota,
} from '../../../../../packages/core/foundation/device-protocol/evaluation-execution';

type Kind = TeamAsset['kind'];
type Destination = { url: string | URL; headers?: Record<string, string> };
type Catalog = { teamSync: TeamCatalogSync; teamAssets: TeamAsset[]; teamQuota?: TeamQuota };
const methods = { swarm_skill: 'skills.list', agent_group: 'agent_groups.list', quota: 'team.quota.get' } as const;

function readAssets(kind: Kind, items: unknown[]) {
  const group = kind === 'agent_group';
  const assets: TeamAsset[] = [];
  const enabled = items.filter((item): item is Record<string, unknown> =>
    !!item && typeof item === 'object' && !('enabled' in item && item.enabled === false) &&
      !('installed' in item && item.installed === false));
  const names = new Set(enabled.map(item => item.name));
  for (const item of enabled) {
    if (group ? item.installed !== true : item.skill_type !== 'swarm_skill') continue;
    const declarations = group ? item.members : item.roles;
    const roles = Array.isArray(declarations) ? declarations.map(r => ({
      id: r?.id, skills: group ? [] : r?.skills ?? [],
    })) : [];
    if (!group && roles.some(r => !Array.isArray(r.skills) || r.skills.some((s: unknown) => !names.has(s)))) continue;
    const asset = { ...(roles.length && { roles }), kind, name: group ? item.id ?? item.name : item.name,
      ...(item.version ? { version: item.version } : {}) };
    if (isTeamAsset(asset)) assets.push(asset);
  }
  const seen = new Set<string>(), duplicates = new Set<string>();
  for (const { name } of assets) {
    if (seen.has(name)) duplicates.add(name);
    seen.add(name);
  }
  return assets.filter(a => !duplicates.has(a.name));
}

export function unavailableTeamCatalog(): Catalog {
  return { teamSync: { swarm_skill: { state: 'failed' }, agent_group: { state: 'failed' } }, teamAssets: [] };
}

// Only the discovery path supplies a previous inventory, scoped to the same authorized enterprise ID.
// Execution queries just the selected directory and the live quota. It never consumes cached data.
export async function teamCatalog(destination: Destination, signal: AbortSignal, options: {
  previous?: { teamSync?: TeamCatalogSync; teamAssets?: TeamAsset[] }; required?: Kind;
} = {}): Promise<Catalog> {
  signal.throwIfAborted();
  return new Promise(resolve => {
    const started = Date.now();
    const socket = new WebSocket(destination.url, { headers: destination.headers, maxPayload: 2 ** 21, handshakeTimeout: 15_000 });
    const kinds: Kind[] = options.required ? [options.required] : ['swarm_skill', 'agent_group'];
    const pending = new Map<string, keyof typeof methods>();
    for (const kind of kinds) pending.set(randomUUID(), kind);
    pending.set(randomUUID(), 'quota');
    const result = unavailableTeamCatalog();
    const outcomes: string[] = [];
    const record = (kind: keyof typeof methods, status: string) =>
      outcomes.push(methods[kind] + '=' + status + '/' + (Date.now() - started) + 'ms');
    let done = false;
    function finish(reason: string) {
      if (done) return;
      done = true;
      signal.removeEventListener('abort', abort);
      for (const kind of pending.values()) record(kind, reason);
      socket.close();
      // Never log gateway payloads, URLs, headers, catalog names or account identifiers.
      process.stderr.write('JIUWEN_TEAM_CATALOG ' + outcomes.join(' ') + '\n');
      if (reason === 'denied') return resolve(unavailableTeamCatalog());
      for (const kind of kinds) {
        const previous = options.previous?.teamSync?.[kind];
        if (!options.required && result.teamSync[kind].state === 'failed' && previous && previous.state !== 'failed' &&
            currentTeamDirectory(previous)) {
          result.teamSync[kind] = { ...previous, state: 'cached' };
          result.teamAssets.push(...(options.previous?.teamAssets ?? []).filter(a => a.kind === kind));
        }
      }
      // Reserve half the inventory for each directory, then lend unused slots to the other.
      // A live execution lookup must also find assets outside the published inventory.
      if (!options.required) {
        const assets = result.teamAssets;
        result.teamAssets = kinds.flatMap(kind => {
          const rows = assets.filter(a => a.kind === kind).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
          const limit = Math.max(32, 64 - (assets.length - rows.length));
          const status = result.teamSync[kind];
          if (status.state !== 'failed' && rows.length > limit) {
            result.teamSync[kind] = { ...status, total: status.total ?? rows.length };
          }
          return rows.slice(0, limit);
        });
      }
      resolve(result);
    }
    const abort = () => finish(signal.reason?.name === 'TimeoutError' ? 'timeout' : 'cancelled');
    signal.addEventListener('abort', abort, { once: true });
    socket.on('error', () => finish('transport'));
    socket.on('unexpected-response', (_, response) => {
      response.resume();
      finish([401, 403].includes(response.statusCode ?? 0) ? 'denied' : 'http');
    });
    socket.on('close', code => finish([1008, 4401, 4403].includes(code) ? 'denied' : 'closed'));
    socket.once('open', () => {
      for (const [id, kind] of pending) socket.send(JSON.stringify({ id, method: methods[kind], type: 'req',
        params: kind === 'swarm_skill' ? { with_installed: true } : {} }));
    });
    socket.on('message', raw => {
      if (done) return;
      try {
        const frame = JSON.parse(raw.toString());
        const kind = pending.get(frame?.id);
        if (frame?.type !== 'res' || !kind) return;
        if (!frame.ok && [frame.code, frame.error?.code, frame.error, frame.payload?.code, frame.payload?.error?.code, frame.payload?.error]
          .some(code => /401|403|AUTH|FORBIDDEN|ACCESS_DENIED|PERMISSION_DENIED|TOKEN_EXPIRED/i.test(String(code)))) return finish('denied');
        pending.delete(frame.id);
        const observedAt = Date.now();
        if (kind === 'quota') {
          const teams = frame.payload?.teams;
          const quota = { used: teams?.used, limit: teams?.limit, observedAt };
          if (frame.ok === true && isTeamQuota(quota)) result.teamQuota = quota;
          record(kind, result.teamQuota ? 'ok' : 'unavailable');
        } else {
          const items = kind === 'agent_group' ? frame.payload?.agentGroups : frame.payload?.skills;
          if (frame.ok === true && Array.isArray(items)) {
            result.teamAssets.push(...readAssets(kind, items));
            result.teamSync[kind] = { state: 'ready', observedAt };
          }
          record(kind, result.teamSync[kind].state);
        }
        if (!pending.size) finish('complete');
      } catch { finish('invalid'); }
    });
  });
}
