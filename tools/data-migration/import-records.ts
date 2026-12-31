import { workspaceHistory } from './workspace-history';
import { collaborationHistory } from './collaboration-history';
import { attachHarborFiles, MissingLegacyFile, verifyHarborFiles } from './harbor-files';
import { debugHistory } from './debug-history';
import { inspectMigrationTarget } from './target';
import { directAccounts } from './direct-accounts';
import { directReceipts } from './direct-receipts';
import { scoreHistory } from './score-history';
import { expectedCaseDigest, saveCompletedBenchmark, verifyCaseDigest } from './benchmark-history';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { access, constants, readFile, rename, writeFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { artifactConfig, databaseConfig, loggingConfig, required, storageAdapters } from '../../apps/server/src/bootstrap/config';
import { createLogger } from '../../packages/core/foundation/common/logging/runtime';
import { createErrorReporter } from '../../packages/core/foundation/common/errors/runtime';
import { DEFAULT_PROJECT_ID as projectId } from '../../packages/core/foundation/common/context/deployment-project';
import { createPlatformStorage, migratePlatformStorage } from '../../packages/core/foundation/storage/runtime/platform-runtime';
import { createPostgresAccountSessions } from '../../packages/core/project-auth/adapters/credentials/postgres-account-sessions';
import { createObservation } from '../../packages/core/observation/application/observation';
import { createObservationTransactions } from '../../packages/core/observation/adapters/transactions';
import { createObservationProjection } from '../../packages/core/observation/adapters/clickhouse-projection';
import { createTraceSummaryProjection } from '../../packages/core/observation/adapters/clickhouse-trace-summaries';
import { parseNormalizedSpans, parseOtlp, parseTraceImport, serializeOtlpSpans } from '../../packages/core/observation/application/trace-input';
import type { ObservationSpan } from '../../packages/core/observation/interfaces/trace-service';

import { createDatasetTransactions } from '../../packages/core/evaluation/adapters/dataset-transactions';
import { prepareWittyDataset } from './reliability-history';
import type { DatasetDocument } from '../../packages/core/evaluation/interfaces/dataset-service';
import { benchmarkFingerprint, stableBenchmarkJson } from '../../packages/core/evaluation/application/benchmark';
import { parseBenchmarkManifest } from '../../packages/core/evaluation/application/benchmark-native';
import { createBuiltinFaultModes } from '../../packages/core/evaluation/adapters/fault-modes/builtin-catalog';

import { migrateLegacyHarborExperiment } from '../../packages/core/evaluation/application/legacy-harbor-history';
import { createBenchmarkRecords } from '../../packages/core/evaluation/adapters/benchmark-native-postgresql';

const errorCode = (err: unknown) => (err as { definition?: { code: string } }).definition?.code ?? (err as Error).name;
const output = (data: unknown) => process.stdout.write(JSON.stringify(data) + '\n');

class ReadBackMismatch extends Error {
  constructor(code: 'ACCOUNT_MISSING' | 'ACCOUNT_IDENTITY_MISMATCH' | 'TRACE_SPAN_COUNT_MISMATCH' | 'TRACE_CONTENT_MISMATCH') {
    super(code);
    this.name = code;
  }
}

function datasetContentDigest({ name, description, targetAgent, targetSkill, tags, datasetKind, fields, cases }: DatasetDocument) {
  return benchmarkFingerprint({ name, description, targetAgent, targetSkill, tags, datasetKind, fields, cases });
}

function expectedSpanDigest(spans: readonly ObservationSpan[]) {
  // The indexer decodes the normalized OTLP archive, not the legacy bundle itself.
  const bytes = serializeOtlpSpans(parseNormalizedSpans(spans));
  return benchmarkFingerprint(parseOtlp(JSON.parse(Buffer.from(bytes).toString('utf8'))).map(benchmarkFingerprint).sort());
}

function ownerContext(name: string, principalId = name.length <= 120 ? 'account:' + name :
    'account-id:' + createHash('sha256').update(name).digest('base64url')) {
  return { projectId, workspaceId: projectId, principalId, requestId: randomUUID() };
}

async function main() {
  const direct = process.env.WITTY_DIRECT === '1';
  if (direct) {
    for (const key of ['STORAGE_TRANSACTIONAL_ADAPTER','STORAGE_ANALYTICAL_ADAPTER','STORAGE_ARTIFACT_ADAPTER','STORAGE_CACHE_ADAPTER'])
      if (!process.env[key]) delete process.env[key];
  }
  const artifacts = artifactConfig();
  const dataDirectory = artifacts.artifactDirectory ? dirname(artifacts.artifactDirectory)
    : process.env.PLATFORM_DATA_DIRECTORY || '/data';
  if (direct && process.argv.includes('--prepare-direct')) {
    let current: ReturnType<typeof createPlatformStorage> | undefined;
    try {
      current = createPlatformStorage({ ...databaseConfig(), ...artifacts, adapters: storageAdapters() });
      await current.transactional.check();
      await current.analytical.check();
      return;
    } catch {
      // A new target may have neither schema. The platform migrator validates any existing version history.
    } finally { await current?.close(); }
    await migratePlatformStorage(databaseConfig(), storageAdapters());
    return;
  }
  if (process.env.WITTY_DEPLOYMENT) {
    let target;
    try { target = await inspectMigrationTarget(artifacts.artifactS3); }
    catch { throw Error('Target check failed. Check the database endpoints, schema and read permissions.'); }
    if (process.argv.includes('--show-target')) {
      if (direct && process.argv.includes('--check-import')) {
        try { await access(dataDirectory, constants.W_OK | constants.X_OK); }
        catch { throw Error('迁移容器无法写入平台数据目录，请检查 --target-data-dir 的属主和写权限。'); }
        output(target);
      } else output(target);
      return;
    }
    if (target.confirmation !== process.env.WITTY_EXPECT_TARGET)
      throw Error('Migration target changed. Run --show-target and check both databases and artifact storage again.');
  }
  const storage = createPlatformStorage({ ...databaseConfig(), ...artifacts, adapters: storageAdapters() });
  const runner = storage.transactional.runner;
  const principals = new Map<string, string>();
  const contextFor = (name: string) => ownerContext(name, principals.get(name));
  const projector = storage.analytical.client;
  const logger = createLogger(loggingConfig());
  const instance = randomUUID();
  const datasets = createDatasetTransactions(runner, projectId);
  const benchmarks = createBenchmarkRecords(runner);
  const faults = createBuiltinFaultModes();
  const transactions = createObservationTransactions(runner, projectId, c => c.principalId);
  const receipts = direct ? directReceipts(runner, transactions) : undefined;
  const observation = createObservation(receipts?.store ?? transactions,
    createObservationProjection(projector, projectId), storage.artifacts, createErrorReporter(logger), logger,
    instance, 60000, createTraceSummaryProjection(runner, projector).prepare);
  const collaborations = collaborationHistory(runner, observation);
  const debug = debugHistory(runner, storage.artifacts);
  const workspaces = workspaceHistory(runner, projectId);
  let workspaceRecords = 0;
  const scores = scoreHistory(runner, projectId);
  let scoreExperiments = 0;
  const indexedExecutions = new Map<string, { owner: string; traceId: string; spanId?: string }>();
  let debugReports = 0;
  let executionMatches = 0;
  let executionSkillNames = 0;
  async function readSpanPage(...args: Parameters<typeof observation.getTraceSpanPage>) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await observation.getTraceSpanPage(...args);
      } catch (error) {
        if (attempt >= 2 || !['TRACE_ANALYTICAL_UNAVAILABLE', 'TRACE_STORAGE_UNAVAILABLE'].includes(errorCode(error)))
          throw error;
        await delay(500 * 2 ** attempt);
      }
    }
  }
  async function hasSkillName(owner: string, traceId: string, spanId: string, executionId: string, name: string) {
    const detail = await readSpanPage(contextFor(owner), traceId, { limit: 1, focus: spanId });
    const span = detail.spans.find(s => s.spanId === spanId && s.attributes.executionId === executionId);
    let names: unknown = span?.attributes.skills;
    if (typeof names === 'string') {
      try { names = JSON.parse(names); } catch { return false; }
    }
    return typeof name === 'string' && name.length > 0 && Array.isArray(names) &&
      names.some(value => value === name || value?.name === name);
  }
  const users = new Set<string>();
  const conflicts = new Set<string>();
  const conflictReasons = new Map<string,string>();
  let online = false;
  let systemDatasetOwner: string | undefined;
  let directory: Awaited<ReturnType<typeof directAccounts>> | undefined;
  let source: string | undefined;
  let count = 0;
  let failed = 0;
  let datasetCount = 0;
  let deferredDatasets = 0;
  let harborCount = 0;
  let benchmarkExperiments = 0;
  let collaborationEvents = 0;
  let collaborationBindings = 0;
  let detailed = false;
  let verifyFailed = 0;
  let deferred = 0;
  let ended = false;
  let verifyOnly = false;
  let verified = 0;
  let verifiedFiles = 0;
  let verifiedQuestionSets = 0;
  let verifiedQuestions = 0;
  let deferredHarbor = 0;
  let verifying: string | undefined;
  let provisioning: string | undefined;
  try {
    for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
      const item = JSON.parse(line);
      if (ended) throw Error('Unexpected record after end');
      if (item.kind === 'verify-header' && !source) {
        source = item.source;
        verifyOnly = true;
        detailed = item.detailed === true;
      } else if (verifyOnly && item.kind === 'verify') {
        const record = item.record;
        const sourceKey = ['account', 'root', 'dataset', 'experiment', 'debugReport', 'executionMatch', 'executionSkill', 'workspaceRecord', 'collaborationEvent', 'collaborationBinding'].find(k => k in record)!;
        verifying = record[sourceKey];
        try {
          let context = ownerContext(item.owner);
          if (direct || sourceKey === 'account') {
            directory ??= await directAccounts(runner, projectId);
            const savedPrincipal = sourceKey === 'account' ? record.principal ?? context.principalId :
              record.targetOwnerPrincipalId ?? item.ownerPrincipalId;
            const account = directory.find(item.owner, savedPrincipal ?? context.principalId);
            if (savedPrincipal && !account && !item.identityOnly) throw new ReadBackMismatch('ACCOUNT_MISSING');
            if (savedPrincipal && account && account.principal_id !== savedPrincipal)
              throw new ReadBackMismatch('ACCOUNT_IDENTITY_MISMATCH');
            context = ownerContext(item.owner, savedPrincipal ?? account?.principal_id);
            principals.set(item.owner, context.principalId);
          }
          if (sourceKey === 'account') {
            if (record.account !== item.owner) throw new ReadBackMismatch('ACCOUNT_IDENTITY_MISMATCH');
          } else if (record.workspaceRecord) {
            await workspaces.verify(context, record.workspaceReceipt);
          } else if (record.scoreHistoryDigest) {
            await scores.verify(context, record);
          } else if (record.executionMatch) {
            await debug.verifyMatch(context, record);
          } else if (record.executionSkill) {
            if (!await hasSkillName(item.owner, record.traceId, record.spanId, item.executionId, item.skillName))
              throw Error('Owner execution skill name differs');
          } else if (record.debugReport) {
            await debug.verify(context, record);
          } else if (record.traceId) {
            const receipt = await observation.getReceipt(context, record.receiptId);
            if (receipt.state !== 'indexed') throw Error('Receipt did not index');
            const expected = record.spanDigest ?? expectedSpanDigest(parseTraceImport(item.bundle,
              JSON.stringify(['witty', source, item.owner, record.root])).spans);
            const digests = new Map<string, string>();
            let cursor: string | undefined;
            do {
              const detail = await readSpanPage(context, record.traceId, { limit: 100, cursor });
              if (detail.trace.spanCount !== record.spans) throw new ReadBackMismatch('TRACE_SPAN_COUNT_MISMATCH');
              if (detail.traceId !== record.traceId) throw new ReadBackMismatch('TRACE_CONTENT_MISMATCH');
              for (const span of detail.spans) {
                const digest = benchmarkFingerprint(span);
                if (digests.has(span.spanId) && digests.get(span.spanId) !== digest)
                  throw new ReadBackMismatch('TRACE_CONTENT_MISMATCH');
                digests.set(span.spanId, digest);
              }
              cursor = detail.nextSpanCursor;
            } while (cursor);
            if (digests.size !== record.spans) throw new ReadBackMismatch('TRACE_SPAN_COUNT_MISMATCH');
            if (benchmarkFingerprint([...digests.values()].sort()) !== expected)
              throw new ReadBackMismatch('TRACE_CONTENT_MISMATCH');
          } else if (record.target) {
            const saved = await datasets.get(context, record.target);
            if (!saved || saved.digest !== record.digest || saved.caseCount !== record.cases ||
                (record.contentDigest && datasetContentDigest(saved) !== record.contentDigest))
              throw Error('Owner dataset read-back mismatch');
            if (record.projection === 'owner-visible-benchmark-questions') {
              verifiedQuestionSets++;
              verifiedQuestions += saved.caseCount;
            }
          } else if (record.collaborationEvent || record.collaborationBinding) {
            await collaborations.verify(context, record.collaborationEvent ? 'collaborationEvent' : 'collaborationBinding', record);
          } else {
            const saved = await benchmarks.getExperiment(context, record.experimentId);
            if (!saved.legacyHistoryVersion || saved.deletedAt || saved.manifest.cases.length !== record.cases)
              throw Error('Owner benchmark read-back mismatch');
            if (record.nativeDigest && benchmarkFingerprint([saved.experiment, saved.manifest, saved.runId]) !== record.nativeDigest)
              throw Error('Frozen native experiment configuration differs');
            if (record.caseDigest) await verifyCaseDigest(context, benchmarks, record.experimentId, saved, record.caseDigest, record.nativeCaseDigest);
            await verifyHarborFiles(context, benchmarks, storage.artifacts, record.experimentId, record.files ?? []);
            verifiedFiles += record.files?.length ?? 0;
          }
          verified++;
          if (detailed) output({ state: 'verified', [sourceKey]: verifying });
        } catch (error) {
          if (!detailed) throw error;
          verifyFailed++;
          output({ state: 'verify-failed', [sourceKey]: verifying, error: errorCode(error) });
        }
        verifying = undefined;
      } else if (verifyOnly && item.kind !== 'end') {
        throw Error('Unexpected verification input');
      } else if (item.kind === 'accounts' && !source) {
        if (direct) directory = await directAccounts(runner, projectId);
        const administrator = direct ? directory?.administrator?.username ?? '' : required('PLATFORM_LOCAL_ACCOUNT_ADMIN');
        if (!direct && item.systemDatasetOwner && (!item.online || item.systemDatasetOwner !== administrator))
          throw Error('System Benchmark questions must be assigned to the configured administrator');
        systemDatasetOwner = direct ? (administrator && (!item.systemDatasetOwner || item.systemDatasetOwner === administrator) ? administrator : undefined) : item.systemDatasetOwner || undefined;
        const marker = join(dataDirectory, '.witty-source.json');
        const config = databaseConfig();
        const identity = JSON.stringify({ source: item.source, projectId, administrator,
          target: createHash('sha256').update(JSON.stringify([config.transactional, config.clickhouseUrl, config.clickhouseDatabase])).digest('hex') });
        online = item.online === true;
        for (const user of item.users) {
          if (!/^[a-z0-9][a-z0-9._+@-]{0,127}$/.test(user.username) || users.has(user.username) || (!direct && user.username === administrator)) {
            if (!online) throw Error('Invalid, duplicate or operator-conflicting legacy username');
            conflicts.add(user.username);
          }
          users.add(user.username);
        }
        if (directory) {
          const seen = new Set<string>();
          const collisions = new Set<string>();
          for (const username of item.sourceUsernames ?? item.users.map((user: { username: string }) => user.username)) {
            const name = username.trim().toLowerCase();
            if (seen.has(name)) collisions.add(name);
            seen.add(name);
          }
          for (const user of item.users) {
            const name: string = user.username.trim().toLowerCase();
            provisioning = user.username;
            const valid = /^[a-z0-9][a-z0-9._+@-]{0,127}$/.test(name) && !collisions.has(name);
            const principal = ownerContext(name).principalId;
            const targetName = directory.find(name, principal)?.username;
            const aliasConflict = targetName && targetName !== name && seen.has(targetName);
            const result = valid && !aliasConflict ? await directory.resolve(name, principal, user.disabledAt != null)
              : { state: 'deferred', reason: 'ambiguous-or-invalid-account-name' };
            if (result.principal) {
              conflicts.delete(user.username);
              principals.set(user.username, result.principal);
            } else {
              conflicts.add(user.username);
              conflictReasons.set(user.username, result.reason ?? 'account-ownership-conflict');
            }
            output({ account: user.username, ...result });
          }
          provisioning = undefined;
          source = item.source;
          continue;
        }
        const password = required('PLATFORM_LOCAL_ACCOUNT_PASSWORD');
        const accounts = createPostgresAccountSessions(runner, { projectId, administrator, password });
        const login = await accounts.login(administrator, password);
        const existing = (await accounts.listAccounts(login.session)).accounts;
        if (online) {
          const ledgerPath = join(dataDirectory, '.witty-online-accounts.json');
          let ledger: { identity: string; accounts: Record<string, string> } = { identity, accounts: {} };
          try {
            ledger = JSON.parse(await readFile(ledgerPath, 'utf8'));
            if (ledger.identity !== identity) throw Error('Online account ledger belongs to a different source or target');
          } catch (err) {
            if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
          }
          const current = new Map(existing.map(a => [a.username, a]));
          for (const user of item.users) {
            provisioning = user.username;
            if (conflicts.has(user.username)) {
              output({ account: user.username, state: 'deferred', reason: 'invalid-or-conflicting-legacy-username' });
              continue;
            }
            const prior = current.get(user.username);
            const managed = Object.hasOwn(ledger.accounts, user.username);
            if (prior || managed) {
              if (managed && prior?.createdAt === ledger.accounts[user.username]) {
                output({ account: user.username, state: 'reused' });
                continue;
              }
              conflicts.add(user.username);
            } else {
              const result = await accounts.importAccounts(login.session, [user.username]);
              if (result.created.length === 1) {
                if (user.disabledAt != null) await accounts.disableAccount(login.session, user.username);
                const saved = (await accounts.listAccounts(login.session)).accounts.find(a => a.username === user.username);
                if (!saved || saved.disabled !== (user.disabledAt != null)) throw Error('Account read-back failed');
                ledger.accounts = { ...ledger.accounts, [user.username]: saved.createdAt };
                const pending = ledgerPath + '.' + randomUUID();
                await writeFile(pending, JSON.stringify(ledger), { flag: 'wx', mode: 0o600 });
                await rename(pending, ledgerPath);
                output({ account: user.username, state: 'created' });
                continue;
              }
              conflicts.add(user.username);
            }
            output({ account: user.username, state: 'deferred', reason: 'account-ownership-conflict' });
          }
          provisioning = undefined;
          source = item.source;
          continue;
        }
        try {
          if (await readFile(marker, 'utf8') !== identity) throw Error('Migration target belongs to a different snapshot or configuration');
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
          if (existing.some(a => a.username !== administrator)) throw Error('First import requires an isolated empty account store');
          await writeFile(marker, identity, { flag: 'wx', mode: 0o600 });
        }
        const missing = [...users].filter(name => !existing.some(account => account.username === name));
        const result = await accounts.importAccounts(login.session, missing);
        if (result.skipped.length) throw Error('Could not provision all legacy accounts');
        for (const user of item.users) {
          if (user.disabledAt != null && !existing.find(a => a.username === user.username)?.disabled)
            await accounts.disableAccount(login.session, user.username);
        }
        source = item.source;
        output({ accounts: users.size, created: result.created.length });
      } else if (item.kind === 'deferred' && source) {
        if (item.experiment) {
          deferred++;
          if (!item.adapterKey || item.adapterKey === 'harbor') deferredHarbor++;
        }
        output(item);
      } else if (['execution', 'dataset', 'harbor', 'benchmarkHistory', 'scoreHistory', 'debugReport', 'executionMatch', 'executionSkill', 'workspaceRecord', 'collaborationEvent', 'collaborationBinding'].includes(item.kind) && source) {
        const designatedOwner = item.kind === 'dataset' && item.projection === 'owner-visible-benchmark-questions' &&
          item.owner === '__agent_insight_system__' ? systemDatasetOwner : undefined;
        if (!designatedOwner && (conflicts.has(item.owner) || !users.has(item.owner))) {
          const key = item.kind === 'execution' ? 'root' : ['harbor','benchmarkHistory','scoreHistory'].includes(item.kind) ? 'experiment' : item.kind;
          output({ [key]: item.legacyId ?? item.bundle.rootExecutionId, state: 'deferred', reason: item.owner === '__agent_insight_system__' ? 'system-dataset-no-eligible-owner' : (conflictReasons.get(item.owner) ?? 'missing-or-conflicting-owner'), represented: item.represented, workspaceOmissions: item.workspaceOmissions });
          continue;
        }
        const context = designatedOwner ? ownerContext(designatedOwner, directory?.administrator?.principal_id) : contextFor(item.owner);
        if (item.kind === 'workspaceRecord') {
          const base = { workspaceRecord: item.legacyId, represented: item.represented, workspaceOmissions: item.workspaceOmissions };
          try {
            const saved = await workspaces.apply(context,item);
            if (saved) {
              workspaceRecords++;
              output({ ...base, state:'adapted', projection:'native-owner-workspace-history', workspaceReceipt:saved,
                workspaceDetails:item.workspaceDetails });
            } else output({ ...base, state:'deferred', reason:'workspace-target-dependency-not-verified' });
          } catch (err) {
            failed++;
            output({ ...base, state:'failed', error:errorCode(err) });
          }
          continue;
        } else if (item.kind === 'executionSkill') {
          const link = indexedExecutions.get(item.executionId);
          try {
            if (!link?.spanId || link.owner !== item.owner ||
                !await hasSkillName(item.owner, link.traceId, link.spanId, item.executionId, item.skillName)) {
              output({ executionSkill: item.legacyId, state: 'deferred', reason: 'skill-name-not-found-in-owned-execution' });
            } else {
              executionSkillNames++;
              output({ executionSkill: item.legacyId, state: 'adapted', traceId: link.traceId, spanId: link.spanId,
                projection: 'skill-name-in-existing-span-only' });
            }
          } catch (err) {
            failed++;
            output({ executionSkill: item.legacyId, state: 'failed', error: errorCode(err) });
          }
          continue;
        }
        if (item.kind === 'scoreHistory') {
          try {
            const saved = await scores.apply(context, item, async executionId => {
              const link = indexedExecutions.get(executionId);
              if (!link?.spanId || link.owner !== item.owner) return;
              const detail = await observation.getTraceSpanPage(context,link.traceId,{limit:1,focus:link.spanId});
              if (!detail.spans.some(s => s.spanId === link.spanId && s.attributes.executionId === executionId)) return;
              return {traceId:link.traceId,spanId:link.spanId,revision:detail.revision};
            });
            if (!saved) {
              deferred++;
              output({experiment:item.legacyId,state:'deferred',reason:'no-indexed-evidence-span-for-original-owner'});
            } else {
              scoreExperiments++;
              output({experiment:item.legacyId,...saved,projection:'native-score-only-history',represented:item.represented});
            }
          } catch (err) {
            if (errorCode(err) === 'EXPERIMENT_INVALID_PLAN') {
              deferred++;
              output({experiment:item.legacyId,state:'deferred',reason:'original-score-plan-outside-native-contract'});
            } else {
              failed++;
              output({experiment:item.legacyId,state:'failed',error:errorCode(err),represented:item.represented});
            }
          }
          continue;
        }
        if (item.kind === 'debugReport' || item.kind === 'executionMatch') {
          const trace = indexedExecutions.get(item.subject ?? item.report.executionId);
          if (!trace || trace.owner !== item.owner) {
            output({ [item.kind]: item.legacyId, state: 'deferred', reason: 'no-indexed-execution-for-owner' });
            continue;
          }
          try {
            const receipt = item.kind === 'debugReport' ? await debug.apply(context, item, trace.traceId) :
              await debug.applyMatch(context, item.subject, item.result, trace.traceId);
            if (receipt) {
              output({ [item.kind]: item.legacyId, state: 'adapted', ...receipt });
              if (item.kind === 'debugReport') debugReports++; else executionMatches++;
            } else output({ [item.kind]: item.legacyId, state: 'deferred', reason: 'existing-workflow-analysis' });
          } catch (err) {
            failed++;
            output({ [item.kind]: item.legacyId, state: 'failed', error: errorCode(err) });
          }
          continue;
        }
        if (item.kind === 'collaborationEvent' || item.kind === 'collaborationBinding') {
          try {
            const receipt = await collaborations.apply(context, item.kind, item.body, item.timestamp);
            output({ [item.kind]: item.legacyId, parentId: item.parentId, state: 'adapted', ...receipt });
            if (item.kind === 'collaborationEvent') collaborationEvents++; else collaborationBindings++;
          } catch (err) {
            const error = errorCode(err);
            const skip = ['OBSERVATION_RELATIONSHIP_INGEST_INVALID', 'OBSERVATION_RELATIONSHIP_CONFLICT'].includes(error);
            if (!skip) failed++;
            output({ [item.kind]: item.legacyId, parentId: item.parentId, state: skip ? 'deferred' : 'failed', reason: error });
          }
          continue;
        }
        if (item.kind === 'harbor' || item.kind === 'benchmarkHistory') {
          try {
            const manifest = item.kind === 'benchmarkHistory' ? parseBenchmarkManifest(item.record.genericManifest) : undefined;
            const files = await attachHarborFiles(context, storage.artifacts, item.record, item.files ?? []);
            const snapshots = item.record.cases.map(() => null);
            const records = online ? { ...benchmarks, async changeExperiment(): Promise<never> {
              throw Error('Online import cannot update an existing experiment');
            } } : benchmarks;
            const result = manifest ? await saveCompletedBenchmark(context, benchmarks, item.record, manifest) :
              await migrateLegacyHarborExperiment(context, records, item.record, snapshots);
            const saved = await benchmarks.getExperiment(context, result.experimentId);
            if (!saved.legacyHistoryVersion || saved.experiment.plan.caseIds.length !== result.cases)
              throw Error('Harbor experiment verification failed');
            if (item.kind === 'harbor') harborCount++; else benchmarkExperiments++;
            output({ experiment: item.legacyId, ...result, files, caseDigest: expectedCaseDigest(item.record), represented: item.represented,
              skippedCommentIds: item.skippedCommentIds,
              ...(item.sourceDatasetHash && { sourceDatasetHash: item.sourceDatasetHash,
                projection: 'native-benchmark-from-frozen-runs' }),
              adapterKey: item.record.genericManifest?.adapterKey ?? 'harbor' });
          } catch (err) {
            if (err instanceof MissingLegacyFile || errorCode(err) === 'BENCHMARK_MANIFEST_INVALID') {
              deferred++;
              if (item.kind === 'harbor') deferredHarbor++;
              const oversized = item.record.genericManifest?.cases.some((c: {evaluationPayload: unknown}) =>
                Buffer.byteLength(stableBenchmarkJson(c.evaluationPayload)) > 48 * 1024);
              output({ experiment: item.legacyId, state: 'deferred', reason: err instanceof MissingLegacyFile ?
                err.message : oversized ? 'frozen-evaluation-payload-exceeds-48-KiB' : 'frozen-manifest-outside-native-contract',
                represented: item.represented });
              continue;
            }
            failed++;
            output({ experiment: item.legacyId, state: 'failed', error: errorCode(err), represented: item.represented });
          }
          continue;
        }
        if (item.kind === 'dataset') {
          try {
            const { write, skippedCases } = await prepareWittyDataset(context, item.targetId, item.document, {
              listFaultModes: async c => (await faults.list(c)).items,
            });
            const selection = skippedCases.length ? { sourceCaseCount: item.document.cases.length, skippedCases } : {};
            if (!write) {
              deferredDatasets++;
              output({ dataset: item.legacyId, state: 'deferred', reason: 'DATASET_FAULT_MODE_UNKNOWN', ...selection });
              continue;
            }
            const existing = await datasets.get(context, item.targetId);
            if (existing && (existing.digest !== write.digest || existing.caseCount !== write.document.cases.length)) {
              deferredDatasets++;
              output({ dataset: item.legacyId, state: 'deferred', reason: 'existing-dataset-content-differs', represented: item.represented });
              continue;
            }
            const saved = existing ?? await datasets.create(context, { ...write, timestamp: item.createdAt });
            if (saved.digest !== write.digest || saved.caseCount !== write.document.cases.length) throw Error('Dataset verification failed');
            datasetCount++;
            output({ dataset: item.legacyId, target: saved.id, cases: saved.caseCount, digest: saved.digest, action: existing ? 'reused' : 'created',
              contentDigest: datasetContentDigest(write.document),
              ...selection, projection: skippedCases.length ? 'reliability-compatible-cases' : item.projection,
              represented: item.represented, targetOwner: designatedOwner,
              targetOwnerPrincipalId: designatedOwner ? context.principalId : undefined });
          } catch (err) {
            const error = (err as { definition?: { code: string } }).definition?.code ?? (err as Error).name;
            if (error === 'DATASET_FAULT_MODE_UNKNOWN') {
              deferredDatasets++;
              output({ dataset: item.legacyId, state: 'deferred', reason: error });
            } else {
              failed++;
              output({ dataset: item.legacyId, state: 'failed', error, represented: item.represented });
            }
          }
          continue;
        }
        const root: string = item.bundle.rootExecutionId;
        try {
          const seed = JSON.stringify(['witty', source, item.owner, root]);
          const { spans } = parseTraceImport(item.bundle, seed);
          let receipt = await observation.acceptSpans(context, spans, 'witty');
          const action = receipt.state === 'indexed' ? 'reused' : 'created';
          const deadline = Date.now() + 120000;
          while (receipt.state === 'accepted' && Date.now() < deadline) {
            if (receipts) {
              if (!await receipts.index(receipt.receiptId, () => observation.workOnce(context))) await delay(100);
            } else if (online || !await observation.workOnce(context)) await delay(online ? 250 : 100);
            receipt = await observation.getReceipt(context, receipt.receiptId);
          }
          if (receipt.state !== 'indexed') throw Error('Receipt did not index');
          for (const node of item.bundle.executions) {
            const id = node.execution.id;
            const spanId = createHash('sha256').update(JSON.stringify([seed,id])).digest('hex').slice(0,16);
            indexedExecutions.set(id,{owner:item.owner,traceId:spans[0].traceId,spanId});
          }
          const spanDigest = expectedSpanDigest(spans);
          count++;
          output({ root, action, traceId: spans[0].traceId, receiptId: receipt.receiptId, spans: spans.length, spanDigest, state: receipt.state });
        } catch (err) {
          failed++;
          const code = (err as { definition?: { code: string } }).definition?.code ?? (err as Error).name;
          output({ root, state: 'failed', error: code });
        }
      } else if (item.kind === 'end' && source) {
        ended = true;
      } else throw Error('Unexpected migration record');
    }
    if (!ended) throw Error('Incomplete input stream');
    if (verifyOnly) {
      if (!verified && !detailed) throw Error('No migrated objects found in report');
      output({ verified, verifyFailed, verifiedFiles, verifiedQuestionSets, verifiedQuestions });
      if (verifyFailed) process.exitCode = 1;
      return;
    }
    output({ scope: 'partial-native-history', harbor: harborCount, benchmarkExperiments, scoreExperiments, deferredExperiments: deferred, deferredHarbor, datasets: datasetCount, deferredDatasets, indexed: count, collaborationEvents, collaborationBindings, debugReports, executionMatches, executionSkillNames, workspaceRecords, failed, completeSnapshotImport: false });
    process.exitCode = failed ? 1 : 2; // This importer implements a subset of the legacy business schema.
  } catch (err) {
    if (provisioning) output({ state: 'failed', account: provisioning, error: errorCode(err) });
    if (verifyOnly && verifying) output({ state: 'verify-failed', objectId: verifying, verifiedBeforeFailure: verified,
      error: (err as { definition?: { code: string } }).definition?.code ?? (err as Error).name });
    throw err;
  } finally {
    await storage.close();
  }
}
void main().catch(err => { console.error(err.message); process.exitCode = 1; });
