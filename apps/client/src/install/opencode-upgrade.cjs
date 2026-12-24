// Packaged as a self-contained installer asset. The server supplies the selected release.
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { findOpenCode, previousService, versionMajor } = require('./opencode-version');
const { pathToFileURL } = require('node:url');
const home = require('node:os').homedir();
const insight = path.resolve(process.env.AGENT_INSIGHT_HOME || path.join(home, '.agent-insight'));
const globalConfig = path.resolve(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'opencode');
const config = path.resolve(process.env.OPENCODE_CONFIG_DIR || globalConfig);
const plugins = path.join(config, 'plugins');
const hash = data => createHash('sha256').update(data).digest('hex');
const journal = path.join(insight, 'opencode-upgrade.json');
const lock = path.join(insight, 'opencode-upgrade.lock');
const judgeFile = path.join(config, 'agents', 'ras-judge.md');
const files = [path.join(plugins, 'opencode-collector.js'), path.join(insight, 'opencode-uploader.cjs'),
  path.join(insight, '.env'), path.join(insight, 'opencode-release.json'), judgeFile];

// GitCode !802 (77faad041), built at repository root with the locked esbuild version.
// These collectors predate the release manifest. A text marker cannot prove ownership.
const legacyDigests = new Map([
  ['c12291e13971fbb8f970e545e13445164ba9867af1039f45babf1b0e20b40311', '1'],
  ['81699fea5ff35642f4495222993ae5b23cb3aeb2bbc87b99ce152870aee306b9', '2'],
]);

function read(file) {
  try {
    if (!fs.lstatSync(file).isFile()) throw Error('Unsafe installation target');
    return fs.readFileSync(file);
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
}

/** Replace a managed file without exposing partial content or following symlinks. */
function save(file, data) {
  const temp = file + '.install-' + randomUUID();
  try {
    fs.writeFileSync(temp, data, { mode: 0o600, flag: 'wx' });
    fs.renameSync(temp, file);
  } finally { fs.rmSync(temp, { force: true }); }
}

// OpenCode v2 discovers a TUI entry only for a directory with a server entry.
// Keep the executable code in the verified collector. These shims never start a second collector.
const toastDir = path.join(plugins, 'agent-insight-ras-toast');
const entries = {
  'server.js': "export default { id: 'agent-insight.ras-toast', setup() {} };\n",
  'tui.js': "import collector from '../opencode-collector.js'; export default collector.tui;\n",
};

/** Refuse to replace or remove a user-modified directory. */
function hasToast() {
  let stat;
  try { stat = fs.lstatSync(toastDir); }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  if (!stat.isDirectory() || fs.readdirSync(toastDir).length !== Object.keys(entries).length ||
      Object.entries(entries).some(([name, data]) => read(path.join(toastDir, name))?.toString() !== data)) {
    throw Error('Modified OpenCode toast plugin');
  }
  return true;
}

/** Publish or retire the paired entry points together, outside the discovery path while staging. */
function setToast(enabled) {
  if (enabled === hasToast()) return;
  const stage = fs.mkdtempSync(path.join(config, '.insight-toast-'));
  try {
    if (enabled) {
      for (const [name, data] of Object.entries(entries)) save(path.join(stage, name), data);
      fs.renameSync(stage, toastDir);
    } else {
      fs.renameSync(toastDir, path.join(stage, 'retired'));
      for (const name of Object.keys(entries)) fs.unlinkSync(path.join(stage, 'retired', name));
      fs.rmdirSync(path.join(stage, 'retired'));
    }
  } finally {
    if (fs.existsSync(stage)) fs.rmdirSync(stage);
  }
}

/** Never use paths from the journal as write destinations. */
function recover() {
  const raw = read(journal);
  if (!raw) return;
  const { target, before, after, toast } = JSON.parse(raw);
  if (target !== files[0] || ![4, files.length].includes(before.length) || after.length !== before.length) throw Error('Installation scope mismatch');
  for (const [i, file] of files.slice(0, before.length).entries()) {
    const current = read(file);
    if ((current?.toString('base64') ?? null) === before[i]) continue;
    if ((current ? hash(current) : null) !== after[i]) throw Error('Concurrent edit, refusing rollback: ' + file);
    if (before[i] === null) fs.unlinkSync(file);
    else if (!current) fs.writeFileSync(file, Buffer.from(before[i], 'base64'), { flag: 'wx', mode: 0o600 });
    else save(file, Buffer.from(before[i], 'base64'));
  }
  if (typeof toast === 'boolean') setToast(toast);
  fs.unlinkSync(journal);
}

/** Check the bundled default export in a disposable child, outside OpenCode's plugin discovery. */
function probe(bytes, major, scope, live) {
  const stage = path.join(insight, 'opencode-probe.mjs');
  if (read(stage)) throw Error('Unexpected probe file');
  try {
    save(stage, bytes);
    const code = 'import plugin from ' + JSON.stringify(pathToFileURL(stage).href) + ';' +
      'if(typeof plugin' + (major === '1' ? '' : '?.setup') + ' !== "function") throw Error("Invalid OpenCode entry");' +
      'await plugin.insightCheck(' + JSON.stringify({ scope, live }) + ');';
    execFileSync(process.execPath, ['--input-type=module', '-'], { input: code, timeout: 15000,
      stdio: ['pipe', 'inherit', 'inherit'] });
  } finally { fs.rmSync(stage, { force: true }); }
}

function verified(asset) {
  if (!asset) throw Error('Missing compatible OpenCode asset');
  const bytes = Buffer.from(asset.data, 'base64');
  if (!bytes.length || hash(bytes) !== asset.digest) throw Error('OpenCode release checksum mismatch');
  return bytes;
}

/** Generate only the hidden role and permission policy. OpenCode supplies credentials and the runtime model. */
function judgeDefinition(major) {
  const policy = major === '1'
    ? ['temperature: 0.1', 'permission:', '  "*": deny']
    : ['request:', '  body:', '    temperature: 0.1', 'permissions:', '  - action: "*"', '    resource: "*"', '    effect: deny'];
  return Buffer.from(['---', 'description: Agent Insight RAS semantic judge', 'mode: subagent', 'hidden: true',
    'steps: 2', ...policy, '---', ''].join('\n'));
}

function inlineJudge(source, major) {
  // Preserve quoted strings (including URLs) when stripping JSONC comments and trailing commas.
  const json = source.trim().replace(/"(?:\\.|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g,
    token => token.startsWith('"') ? token : ' ');
  try {
    const settings = JSON.parse(json.replace(/"(?:\\.|[^"\\])*"|,(?=\s*[}\]])/g, token => token === ',' ? '' : token));
    const keys = major === '1' ? ['agent'] : ['agent', 'agents'];
    return keys.some(key => {
      const definition = settings?.[key]?.['ras-judge'];
      if (definition === undefined) return false;
      if (definition && typeof definition === 'object' && !Array.isArray(definition)) return true;
      console.warn('Invalid ras-judge definition. Check the OpenCode configuration after restart.');
      return false;
    });
  } catch {
    console.warn('Could not parse OpenCode configuration. Check ras-judge in the host after restart.');
    return false;
  }
}

function hasJudgeInSources(major, roots, sources = new Set()) {
  for (const root of roots) {
    for (const dir of ['agent', 'agents']) {
      const file = path.join(root, dir, 'ras-judge.md');
      if (file === judgeFile || !fs.existsSync(file)) continue;
      if (!fs.statSync(file).isFile()) {
        console.warn('Expected a regular ras-judge.md file. Check the OpenCode agent directory.');
        continue;
      }
      // A custom config root can be a symlink back to the global directory.
      if (!fs.existsSync(judgeFile) || fs.realpathSync(file) !== fs.realpathSync(judgeFile)) return true;
    }
    for (const name of ['opencode.json', 'opencode.jsonc']) sources.add(path.join(root, name));
  }
  for (const file of sources) {
    try {
      if (inlineJudge(fs.readFileSync(file, 'utf8'), major)) return true;
    } catch (error) {
      if (error.code !== 'ENOENT') console.warn('Could not read OpenCode configuration. Check ras-judge in the host after restart.');
    }
  }
  return false;
}

/** Only a global definition can replace a judge shared by all projects. */
function hasCustomJudge(major) {
  const project = path.join(home, '.opencode');
  const roots = new Set([config]);
  const sources = new Set();
  if (major === '1') {
    roots.add(globalConfig);
    roots.add(project);
    sources.add(path.join(globalConfig, 'config.json'));
  }
  if (process.env.OPENCODE_CONFIG) sources.add(process.env.OPENCODE_CONFIG);
  if (process.env.OPENCODE_CONFIG_CONTENT && inlineJudge(process.env.OPENCODE_CONFIG_CONTENT, major)) return true;
  if (hasJudgeInSources(major, roots, sources)) return true;
  // v2 can load ~/.opencode for projects under HOME, but not for unrelated working directories.
  if (!roots.has(project) && hasJudgeInSources(major, [project])) {
    console.warn('Project-specific ras-judge in ~/.opencode. Check the loaded judge in each OpenCode project.');
  }
  return false;
}

function selectVersion(requested, prior, installed, previousBinary) {
  if (requested) {
    if (requested !== '1' && requested !== '2') throw Error('Unsupported OpenCode major version');
    return { major: requested, version: '' };
  }
  const detected = findOpenCode(previousBinary);
  if (detected) {
    const { major, version } = detected;
    if (major !== '1' && major !== '2') throw Error('Unsupported OpenCode version: ' + major);
    return { major, version };
  }
  // Earlier managed releases recorded only the probe output and used v2 for unknown versions.
  const saved = prior ? prior.major ?? versionMajor(prior.version) ?? '2' : installed && legacyDigests.get(hash(installed));
  const major = saved === '2' ? '2' : '1';
  console.warn('Could not detect OpenCode version. ' + (saved ? 'Keeping v' + major : 'Installing v1 by default') +
    '. Use --opencode-major 1 or --opencode-major 2 to select the host version.');
  return { major, version: prior?.version ?? '', unconfirmed: true };
}

/** A successful probe commits the transaction by removing the only rollback snapshot. */
function upgrade(release, scope, previousBinary) {
  const judgeDir = path.dirname(judgeFile);
  if (fs.existsSync(judgeDir) && !fs.lstatSync(judgeDir).isDirectory()) throw Error('Unsafe OpenCode agent directory');
  recover();
  const previous = files.map(read);
  const prior = previous[3] && JSON.parse(previous[3]);
  if (previous[0] && previous[3] && hash(previous[0]) !== prior?.digest) throw Error('Modified OpenCode plugin');
  if (previous[0] && !previous[3] && !legacyDigests.has(hash(previous[0]))) throw Error('Unmanaged OpenCode plugin');
  if (prior && previous[1] && hash(previous[1]) !== prior.uploader) throw Error('Modified uploader');
  const { major, version, unconfirmed } = selectVersion(release.opencodeMajor, prior, previous[0], previousBinary);
  const collector = verified(release[major]);
  const uploader = verified(release.uploader);
  const settings = (previous[2]?.toString() || '').split(/\r?\n/).filter(line =>
    !/^\s*(?:export\s+)?(?:AGENT_INSIGHT_PLATFORM_URL|AGENT_INSIGHT_CAPTURE_TOKEN|AGENT_INSIGHT_API_KEY|AGENT_INSIGHT_OPENCODE_UPLOADER|PROJECT_ID)\s*=/.test(line));
  settings.push('AGENT_INSIGHT_PLATFORM_URL=' + release.origin, 'AGENT_INSIGHT_API_KEY=' + release.key);
  const owned = previous[4] && prior?.judgeDigest === hash(previous[4]);
  const custom = hasCustomJudge(major);
  const manageJudge = !custom && (!previous[4] || owned);
  // A saved version can select a compatible plugin but cannot confirm the host's active configuration.
  const keepManaged = owned && custom && unconfirmed;
  let judge = previous[4];
  if (manageJudge) judge = judgeDefinition(major);
  else if (owned && custom && !unconfirmed) judge = undefined;
  const manifest = { major, version, scope, digest: hash(collector), uploader: hash(uploader),
    ...((manageJudge || keepManaged) && { judgeDigest: hash(judge) }) };
  const data = [collector, uploader, Buffer.from(settings.join('\n').trimStart() + '\n'), Buffer.from(JSON.stringify(manifest)), judge];
  probe(collector, major, scope, false);
  const changed = data.map((bytes, i) => bytes === undefined ? previous[i] !== undefined : !previous[i]?.equals(bytes));
  const toast = hasToast();
  const enableToast = major === '2';
  const installing = changed.some(Boolean) || toast !== enableToast;
  const archives = [];
  try {
    if (installing) {
      // Never copy a user-owned agent into the rollback journal.
      const size = changed[4] ? 5 : 4;
      save(journal, JSON.stringify({ target: files[0], toast,
        before: previous.slice(0, size).map(b => b?.toString('base64') ?? null),
        after: data.slice(0, size).map(bytes => bytes ? hash(bytes) : null) }));
      if (changed[4]) {
        fs.mkdirSync(judgeDir, { recursive: true, mode: 0o700 });
        if (!previous[4]) fs.writeFileSync(judgeFile, judge, { flag: 'wx', mode: 0o600 });
        else if (!read(judgeFile)?.equals(previous[4])) throw Error('OpenCode judge changed during installation');
        else if (judge) save(judgeFile, judge);
        else fs.unlinkSync(judgeFile);
      }
      for (const i of [1, 2, 3, 0]) if (changed[i]) save(files[i], data[i]);
      setToast(enableToast);
    }
    const installed = read(files[0]);
    if (hash(installed) !== manifest.digest || hash(read(files[1])) !== manifest.uploader) throw Error('Installed artifact mismatch');
    probe(installed, major, scope, true);
    if (changed[4] && (judge ? !read(judgeFile)?.equals(judge) : read(judgeFile))) throw Error('OpenCode judge changed during installation');
    for (const dir of new Set(process.env.OPENCODE_CONFIG_DIR ? [plugins] : [plugins, path.join(home, '.opencode', 'plugins')])) {
      const legacy = path.join(dir, 'Witty-Skill-Insight.ts');
      const old = read(legacy);
      if (!old?.includes('opencode_uploader_client.js') ||
        !(old.includes('agent-insight.trace') || old.includes('export default WittySkillInsightOtelPlugin'))) continue;
      const archived = path.join(fs.mkdtempSync(path.join(path.dirname(dir), '.agent-insight-legacy-')), path.basename(legacy));
      fs.renameSync(legacy, archived);
      archives.push([legacy, archived]);
    }
    if (installing) fs.unlinkSync(journal);
  } catch (error) {
    for (const [legacy, archived] of archives) fs.renameSync(archived, legacy);
    recover();
    throw error;
  }
  console.log('Agent Insight collector installed. Restart OpenCode to start reporting.');
  if (keepManaged) console.warn('Kept the managed ras-judge because the OpenCode version is unknown. Check the loaded judge after restart.');
  else if (manageJudge) console.log('Installed the managed ras-judge definition for OpenCode v' + major + '.');
  else if (custom && judge) console.warn('Multiple ras-judge definitions found. Kept the unowned agents/ras-judge.md. Check its precedence in OpenCode.');
  else console.warn('Preserved custom ras-judge configuration. Verify the loaded judge in OpenCode after restart.');
  if (major === '2') console.log('Run "opencode service restart" after active tasks finish.');
}

async function install(release) {
  const scope = hash(release.origin).slice(0, 24);
  const service = release.opencodeMajor ? undefined : await previousService(path.join(insight, 'device-client', scope));
  fs.mkdirSync(insight, { recursive: true, mode: 0o700 });
  fs.mkdirSync(plugins, { recursive: true });
  const owner = read(lock);
  if (owner) {
    if (!/^\d+$/.test(owner.toString())) throw Error('Invalid install lock');
    try { process.kill(Number(owner), 0); throw Error('Installation in progress'); }
    catch (e) { if (e.code !== 'ESRCH') throw e; }
    fs.unlinkSync(lock);
    if (read(path.join(insight, 'opencode-probe.mjs'))) fs.unlinkSync(path.join(insight, 'opencode-probe.mjs'));
  }
  fs.writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 });
  try { upgrade(release, scope, service?.opencodeBinary); } finally { fs.unlinkSync(lock); }
}

// This bundle runs from stdin. Report failure even when Node treats rejected promises as warnings.
module.exports = release => install(release).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
