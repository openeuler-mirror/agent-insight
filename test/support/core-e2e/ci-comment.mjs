import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomGit } from './ci-atomgit.mjs';
import { labels, markdown, phases, prGradingMode, project } from './ci-report.mjs';

const workflow = '.atomgit/workflows/pr-e2e.yml';
const marker = '<!-- agent-insight-actions-result:v1 ';
const terminal = ['COMPLETED', 'FAILED', 'CANCELED', 'IGNORED'];
const jobId = phase => /^00/.test(phase) ? 'case_' + phase : phase;
const validId = id => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id);
const validSha = sha => typeof sha === 'string' && /^[a-f0-9]{40}$/.test(sha);
const positive = n => Number.isSafeInteger(n) && n > 0;
const eligible = pr => ['open', 'opened', 'merged'].includes(pr.state) && pr.base?.ref === 'master' && validSha(pr.head?.sha);

async function list(api, route, key, cutoff) {
  const rows = [];
  for (let page = 1; page <= 20; page++) {
    const data = await api.get(route + (route.includes('?') ? '&' : '?') + 'per_page=100&page=' + page);
    const batch = key ? data[key] : data;
    assert.ok(Array.isArray(batch));
    rows.push(...batch);
    if (batch.length < 100 || (cutoff && batch.every(r => (r.end_time || r.start_time) < cutoff))) return rows;
  }
  throw Error('Pagination limit reached');
}

function belongsTo(run, pr) {
  return run.file_path === workflow && run.event === 'MR' && String(run.pull_request_id) === String(pr.number) &&
    run.head_sha === pr.head.sha && validId(run.workflow_run_id) && validId(run.workflow_id) && positive(run.run_number);
}

async function currentRun(api, pr) {
  const runs = await list(api, '/actions/runs?event=MR&pull_request_id=' + pr.number, 'workflow_runs');
  const latest = runs.filter(run => belongsTo(run, pr)).sort((a, b) => b.run_number - a.run_number)[0];
  if (!latest || !terminal.includes(latest.status)) return;
  const run = await api.get('/actions/runs/' + latest.workflow_run_id);
  if (belongsTo(run, pr) && run.workflow_run_id === latest.workflow_run_id && terminal.includes(run.status)
      && positive(run.attempt) && positive(run.start_time)) return run;
}

// Read a single bounded JSON member. Never extract, import or execute PR files.
function decode(bytes) {
  const script = `import io, sys, zipfile
with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read(8388609))) as archive:
    found = [entry for entry in archive.infolist() if entry.filename == 'report.json']
    if len(found) != 1 or found[0].file_size > 1048576:
        raise ValueError("Invalid report")
    with archive.open(found[0]) as stream:
        sys.stdout.buffer.write(stream.read(1048577))`;
  const result = spawnSync('python3', ['-I', '-c', script], {
    input: bytes, env: { PATH: process.env.PATH }, timeout: 10_000, maxBuffer: 1048576,
  });
  assert.equal(result.status, 0);
  return JSON.parse(result.stdout);
}

async function trustedReport(api, run) {
  const { artifacts } = await api.get('/actions/runs/' + run.workflow_run_id + '/artifacts');
  const matches = artifacts.filter(a => a.name === 'pr-e2e');
  assert.equal(matches.length, 1);
  const [artifact] = matches;
  assert.equal(artifact.workflow_run_id, run.workflow_run_id);
  assert.equal(artifact.workflow_id, run.workflow_id);
  assert.ok(Date.parse(artifact.created_at) >= run.start_time - 1000 && !artifact.expired);
  assert.ok(positive(artifact.size_bytes) && artifact.size_bytes <= 8 * 1024 * 1024);
  const bytes = await api.download(artifact.id);
  assert.equal(artifact.size_bytes, bytes.length);
  assert.equal(artifact.digest, 'sha256:' + createHash('sha256').update(bytes).digest('hex'));
  const report = decode(bytes);
  assert.equal(report.phase, 'collect');
  assert.equal(report.runId, run.workflow_run_id);
  assert.equal(report.attempt, run.attempt);
  assert.ok(validSha(report.revision));
  if (report.revision !== run.head_sha) {
    const commit = await api.get('/commits/' + report.revision);
    assert.equal(commit.sha, report.revision);
    assert.equal(commit.parents?.length, 2);
    assert.equal(commit.parents[1].sha, run.head_sha);
    assert.ok(validSha(commit.parents[0].sha));
  }
  assert.deepEqual(report.rows.map(r => r.id), phases);
  const rows = report.rows.map(r => project(r.id, r, prGradingMode));
  const passed = rows.every(row => row.status === 'PASS' && (row.id === 'ut' || row.digest === rows[0].digest));
  assert.equal(report.status, passed ? 'PASS' : 'FAIL');
  return { revision: report.revision, rows, passed };
}

function render(metadata, jobs, report) {
  const { repository, runId, headSha, run_number, attempt, platformStatus } = metadata;
  const rows = phases.map((id, i) => {
    const status = jobs.get(jobId(id));
    const row = report?.rows[i] ?? { id, status: 'INCOMPLETE' };
    if (status === 'IGNORED') return { id, status: 'NOT_RUN' };
    if (status === 'CANCELED') return { id, status: 'CANCELED' };
    if (status === 'FAILED' && row.status !== 'BLOCKED') return { ...row, status: 'FAIL' };
    return status === 'COMPLETED' || status === 'FAILED' ? row : { id, status: 'INCOMPLETE' };
  });
  const ok = report?.passed && platformStatus === 'COMPLETED' && jobs.get('collect') === 'COMPLETED' &&
    rows.every(row => row.status === 'PASS');
  const status = platformStatus === 'CANCELED' ? 'CANCELED' : ok ? 'PASS' :
    platformStatus === 'FAILED' || jobs.get('collect') === 'FAILED' || report?.passed === false ? 'FAIL' : 'BLOCKED';
  const scope = report?.revision === headSha ? '源提交' : '预合并提交';
  return [marker + JSON.stringify(metadata) + ' -->', '## PR 验证结果 · ' + labels[status], '',
    '源提交 `' + headSha + '`',
    report ? '测试' + scope + ' `' + report.revision + '`' : '**汇总报告缺失或无法校验，不能确认通过。**',
    '', '[流水线 #' + run_number + ' · 第 ' + attempt + ' 次执行](https://atomgit.com/' + repository + '/actions/runs/' + runId + ')',
    '', markdown(rows), '汇总与门禁 · **' + labels[status] + '**。详见流水线制品 `pr-e2e`。', ''].join('\n');
}

async function update(api, repository, number, { runId, writer, publish }) {
  const pr = await api.get('/pulls/' + number);
  if (pr.number !== number || !eligible(pr)) return 'SKIPPED';
  const run = await currentRun(api, pr);
  if (!run || (runId && run.workflow_run_id !== runId)) return 'WAITING_OR_STALE';
  const data = await api.get('/actions/runs/' + run.workflow_run_id + '/jobs');
  const jobs = new Map(data.jobs.map(job => [job.identifier, job.status]));
  assert.equal(jobs.size, data.jobs.length);
  if (jobs.size === 1 && jobs.has('collect')) return 'LEGACY_SINGLE_JOB';
  const route = '/pulls/' + number + '/comments';
  const owned = c => c.user?.login === writer.login && [c.user.id, c.user.object_id].includes(writer.id) &&
    c.body?.startsWith(marker);
  const existing = publish ? (await list(api, route)).filter(owned) : [];
  assert.ok(existing.length <= 1);
  const previous = existing[0];
  const metadata = { repository, pr: number, runId: run.workflow_run_id, workflowId: run.workflow_id,
    run_number: run.run_number, attempt: run.attempt, runStartedAt: run.start_time, headSha: run.head_sha,
    platformStatus: run.status };
  if (previous) {
    const old = JSON.parse(previous.body.split('\n')[0].slice(marker.length, -4));
    assert.ok(old.repository === repository && old.pr === number && old.workflowId === run.workflow_id && previous.id);
    if (old.run_number > run.run_number || (old.runId === metadata.runId && old.attempt > run.attempt)) return 'STALE';
    if (old.reportVerified && Object.keys(metadata).every(k => metadata[k] === old[k])) return 'UNCHANGED';
  }
  let report;
  try { report = await trustedReport(api, run); }
  catch { console.warn('Report unavailable or failed validation for PR !' + number); }
  const body = render({ ...metadata, reportVerified: !!report }, jobs, report);
  if (!publish) return body;
  if (previous?.body === body) return 'UNCHANGED';
  // The PR or attempt may have moved while downloading the report.
  const current = await api.get('/pulls/' + number);
  if (!eligible(current) || current.number !== number || current.head.sha !== pr.head.sha) return 'STALE';
  const latest = await currentRun(api, current);
  if (!latest || ['workflow_run_id', 'attempt', 'start_time', 'status'].some(k => latest[k] !== run[k])) return 'STALE';
  try { await api.save(number, previous?.id, body); }
  catch (error) {
    if (error.status === 405 && current.state === 'merged') return 'MERGED_COMMENTS_DISABLED';
    throw error;
  }
  assert.ok((await list(api, route)).some(c => owned(c) && c.body === body && (!previous || c.id === previous.id)));
  return previous ? 'UPDATED' : 'PUBLISHED';
}

export async function scan(api, repository, options) {
  const repo = await api.get('');
  assert.equal(repo.full_name, repository);
  assert.equal(repo.default_branch, 'master');
  const cutoff = Date.now() - 86400000;
  const numbers = options.number ? [options.number] : [...new Set(
    (await list(api, '/actions/runs?event=MR', 'workflow_runs', cutoff))
      .filter(r => r.file_path === workflow && r.event === 'MR' && r.end_time >= cutoff)
      .map(r => Number(r.pull_request_id)).filter(positive))];
  const results = [];
  for (const number of numbers) {
    try { results.push({ number, result: await update(api, repository, number, options) }); }
    catch (error) { results.push({ number, result: 'ERROR', status: error.status }); }
  }
  return results;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const env = process.env;
  const repository = env.ATOMGIT_REPOSITORY;
  const number = env.PR_COMMENT_PR_NUMBER ? Number(env.PR_COMMENT_PR_NUMBER) : undefined;
  const runId = env.PR_COMMENT_RUN_ID;
  assert.ok(number === undefined || positive(number));
  assert.ok(!runId || (number && validId(runId)));
  assert.ok(['', 'true', 'false'].includes(env.PR_COMMENT_DRY_RUN || ''));
  const publish = process.argv.includes('--publish') && env.PR_COMMENT_DRY_RUN !== 'true';
  const writer = { id: env.PR_COMMENT_WRITER_ID, login: env.PR_COMMENT_WRITER_LOGIN };
  if (publish) assert.ok(writer.id && writer.login && env.ATOMGIT_REF === 'refs/heads/master');
  const results = await scan(atomGit(repository), repository, { number, runId, writer, publish });
  const summary = results.map(r => '### PR !' + r.number + '\n\n' + r.result + (r.status ? ' HTTP ' + r.status : '')).join('\n\n');
  console.log(summary || 'No recent PR runs');
  if (env.ATOMGIT_STEP_SUMMARY) appendFileSync(env.ATOMGIT_STEP_SUMMARY, summary + '\n');
  if (results.some(r => r.result === 'ERROR')) process.exitCode = 1;
}
