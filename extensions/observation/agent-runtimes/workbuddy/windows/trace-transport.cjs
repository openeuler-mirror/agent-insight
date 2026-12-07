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

/* eslint-disable @typescript-eslint/no-require-imports */
"use strict";

const crypto = require("node:crypto");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const DEFAULT_MAX_CONTENT_CHARS = null;
const DEFAULT_MAX_DIAGNOSTIC_CHARS = 2000;
const DEFAULT_BATCH_EVENTS = 100;
const DEFAULT_BATCH_BYTES = 512 * 1024;
const DEFAULT_RETENTION_DAYS = 7;
const DEFAULT_PROCESS_LOCK_INVALID_GRACE_MS = 1000;
const RETRYABLE_STATUS = new Set([409, 429, 500, 501, 502, 503, 504]);

const SENSITIVE_KEY_PATTERN =
  /(?:^|[-_.])(api[-_]?key|authorization|auth|token|secret|password|passwd|private[-_]?key|cookie|email|account[-_]?id|user[-_]?id)(?:$|[-_.])/i;
const TOKEN_USAGE_KEY_PATTERN =
  /(?:^|[-_.])(input|output|cached|cache[-_]?read|cache[-_]?write|reasoning|tool|total)[-_.]?tokens?(?:[-_.]?count)?(?:$|[-_.])/i;
const STRING_PATTERNS = [
  /\bBearer\s+[A-Za-z0-9._~+/=-]+\b/gi,
  /\b(?:sk|pk|api)[-_][A-Za-z0-9_-]{12,}\b/g,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g,
];
const INLINE_SECRET_ASSIGNMENT = /\b((?:api[-_]?key|token|secret|password|passwd)|[A-Za-z][A-Za-z0-9_-]*?(?:api[-_]?key|token|secret|password|passwd))\b\s*([=:])\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;]+)/gi;
const LOCAL_PATH_PATTERNS = [
  /\b[A-Za-z]:[\\/][^\s"'`<>|*?]+/g,
  /\\\\[^\s"'`<>|*?]+(?:\\[^\s"'`<>|*?]+)+/g,
  /\/(?:Users|home)\/[^\s/"'`]+(?:\/[^\s/"'`]+)*/g,
];

function sha256(value) {
  return crypto.createHash("sha256").update(String(value), "utf8").digest("hex");
}

function stableHex(parts, length) {
  const input = Array.isArray(parts) ? parts.map((part) => String(part ?? "")).join("\u001f") : String(parts);
  return sha256(input).slice(0, length);
}

function stableTraceId(...parts) {
  return stableHex(parts, 32);
}

function stableSpanId(...parts) {
  return stableHex(parts, 16);
}

function stableEventId(...parts) {
  return stableHex(parts, 32);
}

function apiKeyHash(apiKey) {
  if (!apiKey || !String(apiKey).trim()) {
    throw new Error("Agent Insight API key is required");
  }
  return sha256(String(apiKey)).slice(0, 12);
}

function capturePair(input, token, origin) {
  const endpoint = input && URL.canParse(input) ? new URL(input) : undefined;
  const loopback = endpoint && ['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname);
  if (!endpoint || !/^\/v1\/projects\/[A-Za-z0-9_-]+\/observation\/otlp\/v1\/traces$/.test(endpoint.pathname) ||
      endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
      (endpoint.protocol !== 'https:' && !(endpoint.protocol === 'http:' && loopback)) ||
      (origin && (!URL.canParse(origin) || endpoint.origin !== new URL(origin).origin))) {
    throw new Error('Provide the full project OTLP Trace endpoint supplied by the Agent Insight installer.');
  }
  if (typeof token !== 'string' || !/^[A-Za-z0-9._~+/-]+=*$/.test(token)) {
    throw new Error('The Agent Insight capture credential is missing or invalid.');
  }
  return { endpoint: endpoint.href, apiKey: token };
}

function captureStateDir(configPath, { endpoint, apiKey }) {
  return path.join(path.dirname(configPath), sha256(JSON.stringify([endpoint, apiKey])));
}

function collectorStateDir(framework, apiKey, homeDir = os.homedir()) {
  const safeFramework = String(framework || "").trim();
  if (!/^[a-z0-9][a-z0-9-]*$/.test(safeFramework)) {
    throw new Error(`Invalid collector framework: ${framework}`);
  }
  const suppliedHome = String(homeDir || "");
  if (!path.isAbsolute(suppliedHome)) {
    throw new Error(`Collector home directory must be absolute: ${homeDir}`);
  }
  const namespaceRoot = path.resolve(
    getAgentInsightHome(suppliedHome),
    "otel_data",
    safeFramework,
  );
  const keyNamespace = apiKeyHash(apiKey);
  if (!/^[a-f0-9]{12}$/.test(keyNamespace)) {
    throw new Error("Invalid API-key spool namespace");
  }
  const stateDir = path.resolve(namespaceRoot, keyNamespace);
  if (path.dirname(stateDir) !== namespaceRoot) {
    throw new Error(`Refusing to use unexpected collector state directory: ${stateDir}`);
  }
  return stateDir;
}

function truncateCodePoints(value, maxChars = DEFAULT_MAX_DIAGNOSTIC_CHARS) {
  const text = String(value ?? "");
  if (!Number.isSafeInteger(maxChars) || maxChars <= 0) return text;
  const chars = Array.from(text);
  if (chars.length <= maxChars) return text;
  return `${chars.slice(0, maxChars).join("")}...[TRUNCATED original_chars=${chars.length}]`;
}

function redactString(value, options = {}) {
  let result = String(value);
  result = result.replace(INLINE_SECRET_ASSIGNMENT, (_match, key, separator) => `${key}${separator}[REDACTED]`);
  for (const pattern of STRING_PATTERNS) {
    result = result.replace(pattern, "[REDACTED]");
  }
  // 本地路径脱敏默认开启（保持既有契约）。编码类 Agent（如 WorkBuddy）的文件路径是
  // 观测核心信号、且属自托管自查场景，可通过 redactLocalPaths:false 关闭（密钥/token 等仍脱敏）。
  if (options.redactLocalPaths !== false) {
    for (const pattern of LOCAL_PATH_PATTERNS) {
      result = result.replace(pattern, "[LOCAL_PATH]");
    }
  }
  return result;
}

function isSensitiveKey(value) {
  const normalized = String(value).replace(/([a-z0-9])([A-Z])/g, "$1_$2");
  return SENSITIVE_KEY_PATTERN.test(normalized) && !TOKEN_USAGE_KEY_PATTERN.test(normalized);
}

function redactValue(value, seen = new WeakSet(), options = {}) {
  if (typeof value === "string") return redactString(value, options);
  if (value === null || value === undefined || typeof value !== "object") return value;
  if (seen.has(value)) return "[CIRCULAR]";
  seen.add(value);

  if (Array.isArray(value)) {
    const result = value.map((item) => redactValue(item, seen, options));
    seen.delete(value);
    return result;
  }

  const sensitivePair =
    typeof value.key === "string" &&
    Object.prototype.hasOwnProperty.call(value, "value") &&
    isSensitiveKey(value.key);
  const result = {};
  for (const [key, item] of Object.entries(value)) {
    if (isSensitiveKey(key)) {
      result[key] = "[REDACTED]";
    } else if (sensitivePair && key === "value") {
      result[key] = item && typeof item === "object"
        ? { stringValue: "[REDACTED]" }
        : "[REDACTED]";
    } else {
      result[key] = redactValue(item, seen, options);
    }
  }
  seen.delete(value);
  return result;
}

function safeContent(value, maxChars = DEFAULT_MAX_CONTENT_CHARS, options = {}) {
  if (value === undefined || value === null) return undefined;
  const redacted = redactValue(value, new WeakSet(), options);
  const serialized = typeof redacted === "string" ? redacted : JSON.stringify(redacted);
  return Number.isSafeInteger(maxChars) && maxChars > 0
    ? truncateCodePoints(serialized, maxChars)
    : serialized;
}

function utcDateName(timestamp = Date.now()) {
  return new Date(timestamp).toISOString().slice(0, 10);
}

function spoolFileFor(stateDir, timestamp = Date.now()) {
  return path.join(stateDir, utcDateName(timestamp), "events.jsonl");
}

async function appendJsonl(filePath, value) {
  await fsp.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const line = `${JSON.stringify(value)}\n`;
  await fsp.appendFile(filePath, line, { encoding: "utf8", mode: 0o600 });
  return Buffer.byteLength(line);
}

async function readJsonlBatch(filePath, offset = 0, options = {}) {
  const maxEvents = options.maxEvents || DEFAULT_BATCH_EVENTS;
  const maxBytes = options.maxBytes || DEFAULT_BATCH_BYTES;
  const handle = await fsp.open(filePath, "r");
  try {
    const stat = await handle.stat();
    if (offset >= stat.size) {
      return { events: [], nextOffset: offset, fileSize: stat.size, tornTailBytes: 0 };
    }

    const events = [];
    let nextOffset = offset;
    let readOffset = offset;
    let pending = Buffer.alloc(0);
    const chunkBytes = Math.max(64 * 1024, Math.min(maxBytes, 1024 * 1024));

    while (events.length < maxEvents) {
      let newline = pending.indexOf(0x0a);
      while (newline < 0 && readOffset < stat.size) {
        const chunk = Buffer.alloc(Math.min(chunkBytes, stat.size - readOffset));
        const { bytesRead } = await handle.read(chunk, 0, chunk.length, readOffset);
        if (bytesRead === 0) break;
        readOffset += bytesRead;
        pending = pending.length
          ? Buffer.concat([pending, chunk.subarray(0, bytesRead)])
          : chunk.subarray(0, bytesRead);
        newline = pending.indexOf(0x0a);
      }
      if (newline < 0) break;

      const lineBuffer = pending.subarray(0, newline);
      const consumed = newline + 1;
      if (events.length > 0 && nextOffset - offset + consumed > maxBytes) break;
      const text = lineBuffer.toString("utf8").trim();
      if (text) {
        try {
          events.push(JSON.parse(text));
        } catch (error) {
          throw new Error(`Invalid JSONL record at byte ${nextOffset}: ${error.message}`);
        }
      }
      pending = pending.subarray(consumed);
      nextOffset += consumed;
    }

    const reachedPhysicalEnd = readOffset >= stat.size;
    const tornTailBytes = reachedPhysicalEnd && pending.length > 0 && pending.indexOf(0x0a) < 0
      ? pending.length
      : 0;
    return { events, nextOffset, fileSize: stat.size, tornTailBytes };
  } finally {
    await handle.close();
  }
}

async function atomicWriteJson(filePath, value) {
  await fsp.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const tempPath = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  let handle;
  try {
    handle = await fsp.open(tempPath, "wx", 0o600);
    await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`, "utf8");
    await handle.sync();
    await handle.close();
    handle = undefined;
    await fsp.rename(tempPath, filePath);
  } catch (error) {
    if (handle) await handle.close().catch(() => undefined);
    await fsp.unlink(tempPath).catch(() => undefined);
    throw error;
  }
}

async function readCheckpoint(filePath) {
  try {
    const parsed = JSON.parse(await fsp.readFile(filePath, "utf8"));
    if (parsed?.version === 1 && parsed.files && typeof parsed.files === "object") return parsed;
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  return { version: 1, files: {} };
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

async function publishProcessLock(filePath, owner) {
  const candidate = `${filePath}.${process.pid}.${owner.token}.candidate`;
  let handle;
  try {
    handle = await fsp.open(candidate, "wx", 0o600);
    await handle.writeFile(`${JSON.stringify(owner)}\n`, "utf8");
    await handle.sync();
    await handle.close();
    handle = undefined;
    try {
      await fsp.link(candidate, filePath);
      return true;
    } catch (error) {
      if (error?.code === "EEXIST") return false;
      throw error;
    }
  } finally {
    await handle?.close().catch(() => undefined);
    await fsp.unlink(candidate).catch((error) => {
      if (error?.code !== "ENOENT") throw error;
    });
  }
}

function validProcessLockOwner(value) {
  return Number.isInteger(value?.pid) && value.pid > 0
    && typeof value.host === "string" && Boolean(value.host)
    && typeof value.token === "string" && Boolean(value.token);
}

async function inspectProcessLock(lockPath) {
  const recoveryPath = `${lockPath}.recovery`;
  let recoveryPresent = false;
  try {
    await fsp.lstat(recoveryPath);
    recoveryPresent = true;
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }

  let stat;
  try {
    stat = await fsp.lstat(lockPath);
  } catch (error) {
    if (error?.code === "ENOENT") {
      return recoveryPresent
        ? { state: "recovery-blocked", recoverable: false, reason: "recovery-claim-present" }
        : { state: "free", recoverable: false };
    }
    throw error;
  }

  const identity = {
    dev: Number(stat.dev),
    ino: Number(stat.ino),
    size: stat.size,
    mtimeMs: stat.mtimeMs,
  };
  if (!stat.isFile()) {
    return { state: "invalid", recoverable: false, reason: "not-a-regular-file", identity, recoveryPresent };
  }

  let owner;
  try {
    owner = JSON.parse(await fsp.readFile(lockPath, "utf8"));
  } catch {
    return {
      state: recoveryPresent ? "recovery-blocked" : "invalid",
      recoverable: !recoveryPresent,
      reason: stat.size === 0 ? "empty-lock" : "malformed-lock",
      ageMs: Math.max(0, Date.now() - stat.mtimeMs),
      identity,
      recoveryPresent,
    };
  }
  if (!validProcessLockOwner(owner)) {
    return {
      state: recoveryPresent ? "recovery-blocked" : "invalid",
      recoverable: !recoveryPresent,
      reason: "invalid-owner",
      ageMs: Math.max(0, Date.now() - stat.mtimeMs),
      identity,
      recoveryPresent,
    };
  }

  const local = owner.host === os.hostname();
  const alive = local && isPidAlive(owner.pid);
  return {
    state: recoveryPresent
      ? "recovery-blocked"
      : local
        ? alive ? "held-local" : "orphaned"
        : "held-foreign",
    recoverable: !recoveryPresent && local && !alive,
    reason: recoveryPresent ? "recovery-claim-present" : undefined,
    ageMs: Math.max(0, Date.now() - stat.mtimeMs),
    owner: { pid: owner.pid, host: owner.host, startedAt: owner.startedAt },
    ownerToken: owner.token,
    identity,
    recoveryPresent,
  };
}

function sameProcessLockIdentity(left, right) {
  return Boolean(left && right)
    && left.dev === right.dev
    && left.ino === right.ino
    && left.size === right.size
    && left.mtimeMs === right.mtimeMs;
}

function processLockStatusSummary(status) {
  return {
    state: status.state,
    recoverable: status.recoverable,
    ...(status.reason ? { reason: status.reason } : {}),
    ...(Number.isFinite(status.ageMs) ? { ageMs: status.ageMs } : {}),
    ...(status.owner ? { owner: status.owner } : {}),
  };
}

async function releaseOwnedProcessLock(filePath, token) {
  let owner;
  try {
    owner = JSON.parse(await fsp.readFile(filePath, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT" || error instanceof SyntaxError) return false;
    throw error;
  }
  if (owner?.token !== token) return false;
  try {
    await fsp.unlink(filePath);
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

async function recoverProcessLock(lockPath, observed, owner) {
  const recoveryPath = `${lockPath}.recovery`;
  const claim = {
    ...owner,
    expected: observed.identity,
    expectedOwnerToken: observed.ownerToken,
  };
  if (!await publishProcessLock(recoveryPath, claim)) return false;
  try {
    const confirmed = await inspectProcessLock(lockPath);
    if (!sameProcessLockIdentity(observed.identity, confirmed.identity)) return false;
    if (confirmed.owner?.host !== undefined && confirmed.owner.host !== os.hostname()) return false;
    if (confirmed.owner?.host === os.hostname() && isPidAlive(confirmed.owner.pid)) return false;
    const retired = `${lockPath}.retired-${owner.token}`;
    try {
      await fsp.rename(lockPath, retired);
    } catch (error) {
      if (error?.code === "ENOENT") return false;
      throw error;
    }
    await fsp.unlink(retired).catch((error) => {
      if (error?.code !== "ENOENT") throw error;
    });
    // Publish the replacement before releasing the recovery claim. A late stale
    // contender must not make a successful recovery abandon the lock.
    return await publishProcessLock(lockPath, owner);
  } finally {
    await releaseOwnedProcessLock(recoveryPath, owner.token);
  }
}

async function acquireProcessLock(lockPath, options = {}) {
  await fsp.mkdir(path.dirname(lockPath), { recursive: true, mode: 0o700 });
  const owner = {
    version: 1,
    pid: process.pid,
    host: os.hostname(),
    startedAt: new Date().toISOString(),
    token: crypto.randomBytes(16).toString("hex"),
  };

  const before = await inspectProcessLock(lockPath);
  if (before.state === "recovery-blocked") return null;
  if (await publishProcessLock(lockPath, owner)) return { lockPath, token: owner.token };
  const observed = await inspectProcessLock(lockPath);
  const graceMs = Number.isFinite(Number(options.invalidLockGraceMs))
    ? Math.max(0, Number(options.invalidLockGraceMs))
    : DEFAULT_PROCESS_LOCK_INVALID_GRACE_MS;
  const recoverableInvalid = observed.state === "invalid"
    && observed.recoverable
    && Number(observed.ageMs) >= graceMs;
  if (!(observed.state === "orphaned" && observed.recoverable) && !recoverableInvalid) return null;
  if (await recoverProcessLock(lockPath, observed, owner)) return { lockPath, token: owner.token };
  return null;
}

async function releaseProcessLock(lock) {
  if (!lock) return false;
  return releaseOwnedProcessLock(lock.lockPath, lock.token);
}

function computeBackoffMs(attempt, options = {}) {
  const baseMs = options.baseMs || 1000;
  const maxMs = options.maxMs || 60_000;
  const jitter = options.jitter === undefined ? 0.2 : options.jitter;
  const random = options.random || Math.random;
  const raw = Math.min(maxMs, baseMs * (2 ** Math.max(0, attempt)));
  const delta = raw * jitter * ((random() * 2) - 1);
  return Math.max(0, Math.round(raw + delta));
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function otlpAnyValue(value) {
  if (typeof value === "boolean") return { boolValue: value };
  if (typeof value === "number") {
    if (Number.isInteger(value)) return { intValue: String(value) };
    return { doubleValue: value };
  }
  if (typeof value === "bigint") return { intValue: String(value) };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(otlpAnyValue) } };
  if (value && typeof value === "object") {
    return {
      kvlistValue: {
        values: Object.entries(value).map(([key, item]) => ({ key, value: otlpAnyValue(item) })),
      },
    };
  }
  return { stringValue: String(value ?? "") };
}

function otlpAttributes(attributes) {
  return Object.entries(attributes)
    .filter(([, value]) => value !== undefined && value !== null)
    .map(([key, value]) => ({ key, value: otlpAnyValue(value) }));
}

function toUnixNano(timestampMs) {
  return String(BigInt(Math.max(0, Math.round(Number(timestampMs) || Date.now()))) * 1_000_000n);
}

function canonicalSpanAttributes(event, options = {}) {
  const kind = String(event.kind || "span");
  const spanKind = kind === "llm"
    ? "LLM"
    : kind === "tool" || kind === "mcp"
      ? "TOOL"
      : kind === "skill"
        ? "CHAIN"
        : "AGENT";
  const attrs = {
    "agent.insight.framework": event.framework || "unknown",
    "agent.insight.kind": kind,
    "agent.insight.event_id": event.eventId,
    "openinference.span.kind": spanKind,
    "session.id": event.sessionId,
    "input.value": safeContent(event.input, DEFAULT_MAX_CONTENT_CHARS, options),
    "output.value": safeContent(event.output, DEFAULT_MAX_CONTENT_CHARS, options),
    "llm.model_name": event.model,
    "llm.provider": event.provider,
    "llm.token_count.prompt": event.usage?.input,
    "llm.token_count.completion": event.usage?.output,
    "llm.token_count.reasoning": event.usage?.reasoning,
    "llm.token_count.total": event.usage?.total,
    "tool.name": event.tool?.name,
    "tool.type": event.tool?.type,
    "tool.arguments": safeContent(event.tool?.arguments, DEFAULT_MAX_CONTENT_CHARS, options),
    "tool.result": safeContent(event.tool?.result, DEFAULT_MAX_CONTENT_CHARS, options),
    "tool.outcome": event.status,
    "skill.name": event.skill?.name,
    "skill.version": event.skill?.version,
    "skill.trigger_mode": event.skill?.triggerMode,
    "skill.origin_ref": event.skill?.originRef,
    "skill.display_path": event.skill?.displayPath,
    "skill.target_mode": event.skill?.targetMode,
    "mcp.server.name": event.mcp?.serverName,
    "mcp.tool.name": event.mcp?.toolName,
    ...(event.attributes || {}),
  };
  return attrs;
}

function validOtlpId(value, length) {
  return typeof value === "string" && value.length === length && /^[0-9a-f]+$/i.test(value) && !/^0+$/.test(value)
    ? value.toLowerCase() : undefined;
}

function canonicalEventsToOtlp(events, options = {}) {
  const framework = options.framework || events[0]?.framework || "unknown";
  const scopeName = options.scopeName || `agent-insight-${framework}`;
  const scopeVersion = options.scopeVersion || "0.1.0";
  const redactOptions = { redactLocalPaths: options.redactLocalPaths };
  const grouped = new Map();

  for (const rawEvent of events) {
    const event = redactValue(rawEvent, new WeakSet(), redactOptions);
    if (!event?.sessionId) throw new Error("Canonical event is missing sessionId");
    const list = grouped.get(event.sessionId) || [];
    list.push(event);
    grouped.set(event.sessionId, list);
  }

  return {
    resourceSpans: [...grouped.entries()].map(([sessionId, sessionEvents]) => ({
      resource: {
        attributes: otlpAttributes({
          "service.name": framework,
          "service.version": scopeVersion,
          "session.id": sessionId,
        }),
      },
      scopeSpans: [{
        scope: { name: scopeName, version: scopeVersion },
        spans: sessionEvents.map((event) => {
          const startedAt = Number(event.startTimeMs) || Date.now();
          const endedAt = Math.max(startedAt, Number(event.endTimeMs) || startedAt);
          const statusCode = event.status === "error" || event.status === "failed" ? 2 : 1;
          const traceId = validOtlpId(event.traceId, 32) ?? stableTraceId(framework, event.traceId || event.sessionId);
          const spanId = (id) => validOtlpId(id, 16) ?? stableSpanId(traceId, id);
          return {
            traceId,
            spanId: event.spanId ? spanId(event.spanId) : stableSpanId(event.eventId || JSON.stringify(event)),
            ...(event.parentSpanId ? { parentSpanId: spanId(event.parentSpanId) } : {}),
            name: event.name || `${event.kind || "span"}.${framework}`,
            kind: 1,
            startTimeUnixNano: toUnixNano(startedAt),
            endTimeUnixNano: toUnixNano(endedAt),
            attributes: otlpAttributes(canonicalSpanAttributes({ ...event, framework }, redactOptions)),
            status: {
              code: statusCode,
              ...(event.error ? { message: truncateCodePoints(redactString(event.error, redactOptions)) } : {}),
            },
          };
        }),
      }],
    })),
  };
}

async function listSpoolFiles(stateDir) {
  const entries = await fsp.readdir(stateDir, { withFileTypes: true }).catch((error) => {
    if (error?.code === "ENOENT") return [];
    throw error;
  });
  const files = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^\d{4}-\d{2}-\d{2}$/.test(entry.name)) continue;
    const candidate = path.join(stateDir, entry.name, "events.jsonl");
    try {
      const stat = await fsp.stat(candidate);
      if (stat.isFile()) files.push(candidate);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }
  return files.sort();
}

async function cleanupRetention(stateDir, options = {}) {
  const retentionDays = options.retentionDays || DEFAULT_RETENTION_DAYS;
  const now = options.now || Date.now();
  const cutoff = now - retentionDays * 24 * 60 * 60 * 1000;
  const removed = [];
  for (const filePath of await listSpoolFiles(stateDir)) {
    const datePart = path.basename(path.dirname(filePath));
    const timestamp = Date.parse(`${datePart}T00:00:00.000Z`);
    if (!Number.isFinite(timestamp) || timestamp >= cutoff) continue;
    await fsp.unlink(filePath).catch((error) => {
      if (error?.code !== "ENOENT") throw error;
    });
    await fsp.rmdir(path.dirname(filePath)).catch((error) => {
      if (!["ENOENT", "ENOTEMPTY"].includes(error?.code)) throw error;
    });
    removed.push(filePath);
  }
  return removed;
}

class DurableTraceWriter {
  constructor(options) {
    this.framework = options.framework;
    this.apiKey = options.apiKey;
    this.stateDir = options.stateDir || collectorStateDir(options.framework, options.apiKey, options.homeDir);
    this.maxContentChars = Number.isSafeInteger(options.maxContentChars) && options.maxContentChars > 0
      ? options.maxContentChars
      : DEFAULT_MAX_CONTENT_CHARS;
    // 是否脱敏本地文件路径（默认开启，保持既有行为）。
    this.redactLocalPaths = options.redactLocalPaths;
    this.pending = Promise.resolve();
  }

  append(event) {
    const timestamp = Number(event.startTimeMs) || Date.now();
    const redactOptions = { redactLocalPaths: this.redactLocalPaths };
    const normalized = redactValue({
      ...event,
      framework: this.framework,
      eventId: event.eventId || stableEventId(
        this.framework,
        event.sessionId,
        event.spanId,
        event.kind,
        event.name,
      ),
      input: safeContent(event.input, this.maxContentChars, redactOptions),
      output: safeContent(event.output, this.maxContentChars, redactOptions),
      tool: event.tool ? {
        ...event.tool,
        arguments: safeContent(event.tool.arguments, this.maxContentChars, redactOptions),
        result: safeContent(event.tool.result, this.maxContentChars, redactOptions),
      } : undefined,
    }, new WeakSet(), redactOptions);
    const filePath = spoolFileFor(this.stateDir, timestamp);
    this.pending = this.pending.then(() => appendJsonl(filePath, normalized));
    return this.pending.then(() => normalized);
  }

  flush() {
    return this.pending;
  }
}

class DurableTraceUploader {
  constructor(options) {
    this.framework = options.framework;
    this.apiKey = options.apiKey;
    this.endpoint = options.endpoint;
    this.stateDir = options.stateDir || collectorStateDir(options.framework, options.apiKey, options.homeDir);
    this.fetch = options.fetch || globalThis.fetch;
    this.maxEvents = options.maxEvents || DEFAULT_BATCH_EVENTS;
    this.maxBytes = options.maxBytes || DEFAULT_BATCH_BYTES;
    this.maxRetries = options.maxRetries === undefined ? 4 : options.maxRetries;
    this.retry = options.retry || {};
    this.sleep = options.sleep || delay;
    this.redactLocalPaths = options.redactLocalPaths;
    this.fileOrder = options.fileOrder === "newest-first" ? "newest-first" : "oldest-first";
    this.maxBatchesPerFlush = Number.isSafeInteger(options.maxBatchesPerFlush) && options.maxBatchesPerFlush > 0
      ? options.maxBatchesPerFlush
      : Number.POSITIVE_INFINITY;
    this.timer = null;
    this.cleanupRetention = options.cleanupRetention !== false;
    if (typeof this.fetch !== "function") throw new Error("A fetch implementation is required");
    if (!this.endpoint) throw new Error("Agent Insight OTLP endpoint is required");
  }

  async post(events) {
    const payload = canonicalEventsToOtlp(events, { framework: this.framework, redactLocalPaths: this.redactLocalPaths });
    let lastError;
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      try {
        const response = await this.fetch(this.endpoint, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "authorization": `Bearer ${this.apiKey}`,
          },
          redirect: "error",
          signal: AbortSignal.timeout(10000),
          body: JSON.stringify(payload),
        });
        if (response.status >= 200 && response.status < 300) return response;
        await response.body?.cancel().catch(() => {});
        const error = new Error(`OTLP upload failed with HTTP ${response.status}`);
        error.status = response.status;
        error.retryable = RETRYABLE_STATUS.has(response.status);
        if (!error.retryable) throw error;
        lastError = error;
      } catch (error) {
        if (error?.retryable === false) throw error;
        lastError = error;
      }
      if (attempt < this.maxRetries) {
        await this.sleep(computeBackoffMs(attempt, this.retry));
      }
    }
    throw lastError || new Error("OTLP upload failed");
  }

  async flushOnce() {
    await fsp.mkdir(this.stateDir, { recursive: true, mode: 0o700 });
    const lockPath = path.join(this.stateDir, "uploader.lock");
    const checkpointPath = path.join(this.stateDir, "uploader-checkpoint.json");
    const lock = await acquireProcessLock(lockPath);
    if (!lock) {
      const lockStatus = await inspectProcessLock(lockPath);
      return {
        acquired: false,
        uploadedEvents: 0,
        uploadedBatches: 0,
        lockStatus: processLockStatusSummary(lockStatus),
      };
    }

    let uploadedEvents = 0;
    let uploadedBatches = 0;
    let deferred = false;
    try {
      const checkpoint = await readCheckpoint(checkpointPath);
      const files = await listSpoolFiles(this.stateDir);
      if (this.fileOrder === "newest-first") files.reverse();
      outer: for (const filePath of files) {
        const relativePath = path.relative(this.stateDir, filePath).replaceAll(path.sep, "/");
        let cursor = Number(checkpoint.files[relativePath]?.bytes) || 0;
        while (true) {
          if (uploadedBatches >= this.maxBatchesPerFlush) {
            deferred = true;
            break outer;
          }
          const batch = await readJsonlBatch(filePath, cursor, {
            maxEvents: this.maxEvents,
            maxBytes: this.maxBytes,
          });
          if (batch.events.length === 0) break;
          await this.post(batch.events);
          cursor = batch.nextOffset;
          const lastEvent = batch.events[batch.events.length - 1];
          checkpoint.files[relativePath] = {
            bytes: cursor,
            lastEventId: lastEvent.eventId,
          };
          await atomicWriteJson(checkpointPath, checkpoint);
          uploadedEvents += batch.events.length;
          uploadedBatches += 1;
        }
      }
      if (this.cleanupRetention) await cleanupRetention(this.stateDir);
      return { acquired: true, uploadedEvents, uploadedBatches, deferred };
    } finally {
      await releaseProcessLock(lock);
    }
  }

  start(intervalMs = 5 * 60 * 1000) {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.flushOnce().catch(() => {});
    }, intervalMs);
    this.timer.unref?.();
  }

  stop() {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }
}


function getAgentInsightHome(homeDir = os.homedir()) {
  if (process.env.AGENT_INSIGHT_DATA_DIR) throw new Error('AGENT_INSIGHT_DATA_DIR is no longer supported; use AGENT_INSIGHT_HOME.');
  const root = process.env.AGENT_INSIGHT_HOME || path.join(homeDir, '.agent-insight');
  return path.resolve(root.replace(/^(?:~|\$HOME|\$\{HOME\})(?=[/\\]|$)/, () => homeDir));
}

module.exports = {
  getAgentInsightHome,
  capturePair,
  captureStateDir,
  DEFAULT_BATCH_BYTES,
  DEFAULT_BATCH_EVENTS,
  DEFAULT_MAX_CONTENT_CHARS,
  DEFAULT_RETENTION_DAYS,
  DurableTraceUploader,
  DurableTraceWriter,
  acquireProcessLock,
  apiKeyHash,
  appendJsonl,
  atomicWriteJson,
  canonicalEventsToOtlp,
  cleanupRetention,
  collectorStateDir,
  computeBackoffMs,
  isPidAlive,
  listSpoolFiles,
  inspectProcessLock,
  readCheckpoint,
  readJsonlBatch,
  redactString,
  redactValue,
  releaseProcessLock,
  safeContent,
  sha256,
  spoolFileFor,
  stableEventId,
  stableSpanId,
  stableTraceId,
  truncateCodePoints,
  utcDateName,
};
