import { createHash, createHmac, randomUUID } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

function save(file, value, mode) {
  const staged = join(dirname(file), '.' + randomUUID());
  try {
    writeFileSync(staged, value, { flag: 'wx', mode });
    chmodSync(staged, mode);
    renameSync(staged, file);
  } finally {
    rmSync(staged, { force: true });
  }
}

function existingFile(file, allowLink = false) {
  let metadata;
  try { metadata = lstatSync(file); }
  catch (error) {
    if (error.code === 'ENOENT') return { file };
    throw error;
  }
  if (allowLink && metadata.isSymbolicLink()) return existingFile(realpathSync(file));
  if (!metadata.isFile()) throw new Error('Expected a regular JiuwenSwarm configuration file: ' + file);
  return { file, content: readFileSync(file), mode: metadata.mode & 0o777 };
}

function updateFiles(updates) {
  const written = [];
  try {
    for (const [previous, value, mode] of updates) {
      if (previous.mode === mode && previous.content?.equals(Buffer.from(value))) continue;
      save(previous.file, value, mode);
      written.push(previous);
    }
  } catch (error) {
    const failed = [];
    for (const previous of written.reverse()) {
      try {
        if (previous.content) save(previous.file, previous.content, previous.mode);
        else rmSync(previous.file);
      } catch { failed.push(previous.file); }
    }
    if (failed.length) throw new Error('JiuwenSwarm setup failed and could not restore: ' + failed.join(', '));
    throw error;
  }
}

function envValue(raw) {
  const value = raw.trim();
  const double = value.match(/^("(?:[^"\\]|\\.)*")\s*(?:#.*)?$/);
  if (double) {
    // dotenv may contain legacy single-backslash Windows paths.
    return double[1].slice(1, -1).replace(/\\(["\\])/g, '$1');
  }
  const single = value.match(/^'([^']*)'\s*(?:#.*)?$/);
  if (single) return single[1];
  if (value.startsWith('"') || value.startsWith("'")) throw new Error('Invalid EXTENSION_DIRS setting.');
  return value.replace(/\s+#.*$/, '').trim();
}

function updateDiscovery(existing, pluginParent) {
  const newline = existing.includes('\r\n') ? '\r\n' : '\n';
  const assignments = /^\s*(?:export\s+)?(OTEL_ENABLED|EXTENSION_DIRS)\s*=(.*)$/;
  let directories = '';
  const kept = existing.split(/\r?\n/).filter(line => {
    const match = assignments.exec(line);
    if (match?.[1] === 'EXTENSION_DIRS') directories = envValue(match[2]);
    return !match;
  });
  const registered = (directories || 'jiuwenswarm/extensions').split(';').filter(Boolean);
  if (!registered.includes(pluginParent)) registered.push(pluginParent);
  if (kept.at(-1) === '') kept.pop();
  return [...kept, 'OTEL_ENABLED=true', 'EXTENSION_DIRS=' + JSON.stringify(registered.join(';')), ''].join(newline);
}

export function configureJiuwen(source, manifest) {
  const routing = process.env.AGENT_INSIGHT_JIUWEN_TRACE_ROUTING;
  if (routing && !['0', '1'].includes(routing)) throw new Error('Invalid Jiuwen Trace routing mode.');
  const input = process.env.AGENT_INSIGHT_OTLP_TRACES_URL;
  const trace = input && URL.canParse(input) ? new URL(input) : undefined;
  const origin = process.env.AGENT_INSIGHT_PLATFORM_URL;
  const token = process.env.AGENT_INSIGHT_CAPTURE_TOKEN;
  if (!trace || !['http:', 'https:'].includes(trace.protocol) ||
      !/^\/v1\/projects\/[A-Za-z0-9_-]+\/observation\/otlp\/v1\/traces$/.test(trace.pathname) ||
      trace.username || trace.password || trace.search || trace.hash ||
      (origin && (!URL.canParse(origin) || trace.origin !== new URL(origin).origin)) ||
      !/^[A-Za-z0-9._~+/-]+=*$/.test(token || '')) {
    throw new Error('Get a valid personal OTLP installer from the Agent Insight client installation page.');
  }

  const home = resolve(process.env.JIUWENSWARM_DATA_DIR || join(homedir(), '.jiuwenswarm'));
  const parent = join(home, 'extensions');
  if (/[;\r\n]/.test(parent)) throw new Error('Use a JiuwenSwarm data directory without semicolons or line breaks.');
  const configFile = join(home, 'config', '.env');
  const config = existingFile(configFile, true);
  const discovery = updateDiscovery(config.content?.toString('utf8') ?? '', parent);
  const directory = join(parent, 'agent-insight-observability');
  const active = join(home, 'application_plugins', 'agent-insight-observability');
  const targets = [directory];
  // Enterprise AgentServer can load a previously installed copy ahead of EXTENSION_DIRS.
  for (const dir of [parent, directory, dirname(active), active]) {
    try {
      if (!lstatSync(dir).isDirectory()) throw new Error('Expected a JiuwenSwarm plugin directory: ' + dir);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  if (existingFile(join(active, 'extension.py')).content || existingFile(join(active, 'extension.yaml')).content) {
    targets.push(active);
  }
  const updates = targets.flatMap(target => [
    [existingFile(join(target, 'extension.yaml')), Buffer.from(manifest, 'base64'), 0o644],
    [existingFile(join(target, 'extension.py')), Buffer.from(source, 'base64'), 0o644],
  ]);
  if (routing === '1') {
    // The shared Worker keeps its existing default, discovery settings and other platform registrations.
    const state = join(home, 'insight-harbor-rail');
    if (!lstatSync(state).isDirectory() || !lstatSync(join(state, 'sessions')).isDirectory() ||
        targets.some(target => !existingFile(join(target, 'capture.json')).content)) {
      throw new Error('Install the enterprise bridge and default collector before registering Trace routes.');
    }
    const project = trace.href.slice(0, -'/observation/otlp/v1/traces'.length);
    const capability = createHmac('sha256', token).update('jiuwen-trace-v1\n' + project).digest('hex');
    const id = createHash('sha256').update(capability).digest('hex');
    const prior = existingFile(join(state, 'trace-target-' + id + '.json'));
    const worker = process.env.AGENT_INSIGHT_JIUWEN_WORKER_ORIGIN;
    const endpoint = worker ? new URL(trace.pathname, worker).href : prior.content ? JSON.parse(prior.content).endpoint : trace.href;
    const url = new URL(endpoint);
    if ((worker && url.origin !== worker) || !['http:', 'https:'].includes(url.protocol) ||
        url.pathname !== trace.pathname || url.username || url.password || url.search || url.hash) {
      throw new Error('Invalid Jiuwen Worker OTLP origin.');
    }
    updates.push([prior, JSON.stringify({ project, endpoint, token }) + '\n', 0o600]);
    updateFiles(updates);
    console.log('Registered the Jiuwen experiment target. Load the updated extension on all Workers before running experiments.');
    return;
  }
  updates.push([config, discovery, config.mode ?? 0o600]);
  // Publish each complete pair only after all plugin and discovery files are ready.
  for (const target of targets) {
    updates.push([existingFile(join(target, 'capture.json')), JSON.stringify({ endpoint: trace.href, token }) + '\n', 0o600]);
  }
  mkdirSync(directory, { mode: 0o700, recursive: true });
  mkdirSync(dirname(configFile), { mode: 0o700, recursive: true });
  updateFiles(updates);
  console.log('JiuwenSwarm capture settings saved. Running hot-reload collectors use them for new sessions. ' +
    'First install or legacy collector: load the new extension in AgentServer once.');
}
