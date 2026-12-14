import { randomUUID } from 'node:crypto';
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
    [existingFile(join(target, 'capture.json')), JSON.stringify({ endpoint: trace.href, token }) + '\n', 0o600],
    [existingFile(join(target, 'extension.py')), Buffer.from(source, 'base64'), 0o644],
  ]);
  updates.push([config, discovery, config.mode ?? 0o600]);
  mkdirSync(directory, { mode: 0o700, recursive: true });
  mkdirSync(dirname(configFile), { mode: 0o700, recursive: true });
  updateFiles(updates);
  console.log('JiuwenSwarm observability installed. Restart the AgentServer to start reporting.');
}
