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

const fsp = require("node:fs/promises");
const path = require("node:path");
const {
  acquireProcessLock,
  atomicWriteJson,
  collectorStateDir,
  computeBackoffMs,
  releaseProcessLock,
  sha256,
  truncateCodePoints,
} = require("./trace-transport.cjs");

const KINDS = new Set(["session", "event"]);
const acceptedHeader = "x-agent-insight-observation-events-accepted";

function stableJson(value) {
  if (value === undefined) return "null";
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function relationKey(kind, body) {
  if (!KINDS.has(kind)) throw new Error(`Unsupported collaboration record kind: ${kind}`);
  const logicalId = kind === "session"
    ? `${body.collaborationId}\0${body.sessionId}`
    : `${body.collaborationId}\0${body.eventId}`;
  return `${kind}-${sha256(logicalId).slice(0, 40)}.json`;
}

function logValue(value) {
  if (value === null) return {};
  // The relationship body is JSON. OTLP JSON intValue would come back as a decimal string.
  if (typeof value === "number") return { doubleValue: value };
  if (typeof value === "boolean") return { boolValue: value };
  if (typeof value === "string") return { stringValue: value };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(logValue) } };
  return { kvlistValue: { values: Object.entries(value)
    .filter(([, item]) => item !== undefined)
    .map(([key, item]) => ({ key, value: logValue(item) })) } };
}

function collaborationOtlp(framework, record) {
  if (!KINDS.has(record.kind)) throw new Error(`Unsupported collaboration record kind: ${record.kind}`);
  const time = [record.body.observedAt, record.createdAt].map(value => Date.parse(value)).find(ms => Number.isFinite(ms) && ms >= 0);
  return {
    resourceLogs: [{
      resource: { attributes: [
        { key: "service.name", value: { stringValue: framework } },
        { key: "agent_insight.framework", value: { stringValue: framework } },
      ] },
      scopeLogs: [{
        scope: { name: `agent-insight.${framework}` },
        logRecords: [{
          eventName: `agent_insight.collaboration.${record.kind}`,
          ...(time !== undefined && { timeUnixNano: String(BigInt(time) * 1_000_000n) }),
          body: logValue(record.body),
        }],
      }],
    }],
  };
}

function relationshipStateDir(framework, apiKey, homeDir) {
  return path.join(collectorStateDir(framework, apiKey, homeDir), "relationships");
}

async function readRecord(filePath) {
  try {
    return JSON.parse(await fsp.readFile(filePath, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return undefined;
    throw error;
  }
}

async function countJson(directory) {
  return (await fsp.readdir(directory).catch((error) => {
    if (error?.code === "ENOENT") return [];
    throw error;
  })).filter((name) => name.endsWith(".json")).length;
}

class DurableCollaborationOutbox {
  constructor(options) {
    this.framework = options.framework;
    this.apiKey = options.apiKey;
    this.endpoint = options.endpoint;
    this.stateDir = options.stateDir || relationshipStateDir(
      options.framework,
      options.apiKey,
      options.homeDir,
    );
    this.fetch = options.fetch || globalThis.fetch;
    this.now = options.now || Date.now;
    this.retry = options.retry || {};
    this.maxPerFlush = Number.isSafeInteger(options.maxPerFlush) && options.maxPerFlush > 0
      ? options.maxPerFlush
      : 20;
    if (typeof this.fetch !== "function") throw new Error("A fetch implementation is required");
  }

  async enqueue(kind, body) {
    const name = relationKey(kind, body);
    const bodyJson = stableJson(body);
    for (const bucket of ["delivered", "rejected", "pending"]) {
      const existingPath = path.join(this.stateDir, bucket, name);
      const existing = await readRecord(existingPath);
      if (!existing) continue;
      if (stableJson(existing.body) === bodyJson) return { queued: bucket === "pending", state: bucket };
      const rejectedPath = path.join(this.stateDir, "rejected", `${name.slice(0, -5)}-conflict.json`);
      await atomicWriteJson(rejectedPath, {
        version: 1,
        kind,
        body,
        rejectedAt: new Date(this.now()).toISOString(),
        error: "local immutable collaboration record conflict",
      });
      return { queued: false, state: "rejected", conflict: true };
    }
    await atomicWriteJson(path.join(this.stateDir, "pending", name), {
      version: 1,
      kind,
      body,
      attempts: 0,
      nextAttemptAt: 0,
      createdAt: new Date(this.now()).toISOString(),
    });
    return { queued: true, state: "pending" };
  }

  enqueueSession(body) {
    return this.enqueue("session", body);
  }

  enqueueEvent(body) {
    return this.enqueue("event", body);
  }

  async enqueueRelationships(relationships) {
    let queued = 0;
    let rejected = 0;
    for (const relationship of relationships || []) {
      for (const [kind, body] of [["session", relationship.binding], ["event", relationship.event]]) {
        const result = await this.enqueue(kind, body);
        if (result.queued) queued += 1;
        if (result.state === "rejected") rejected += 1;
      }
    }
    return { queued, rejected };
  }

  async post(record) {
    if (!this.endpoint) throw new Error("Agent Insight OTLP Logs endpoint is required");
    const response = await this.fetch(this.endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${this.apiKey}`,
      },
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      body: JSON.stringify(collaborationOtlp(this.framework, record)),
    });
    await response.body?.cancel().catch(() => {});
    const acknowledged = response.ok && response.headers.get(acceptedHeader) === "1";
    return { status: response.status, acknowledged, unconfirmed: response.ok && !acknowledged };
  }

  async flushOnce() {
    await fsp.mkdir(path.join(this.stateDir, "pending"), { recursive: true, mode: 0o700 });
    const lock = await acquireProcessLock(path.join(this.stateDir, "uploader.lock"));
    if (!lock) return { acquired: false, uploaded: 0, retried: 0, rejected: 0, deferred: 0 };
    let uploaded = 0;
    let retried = 0;
    let rejected = 0;
    let deferred = 0;
    try {
      const names = (await fsp.readdir(path.join(this.stateDir, "pending")))
        .filter((name) => name.endsWith(".json"))
        .sort();
      let attempted = 0;
      for (const name of names) {
        if (attempted >= this.maxPerFlush) {
          deferred += 1;
          continue;
        }
        const pendingPath = path.join(this.stateDir, "pending", name);
        const record = await readRecord(pendingPath);
        if (!record) continue;
        const delivered = await readRecord(path.join(this.stateDir, "delivered", name));
        if (delivered && stableJson(delivered.body) === stableJson(record.body)) {
          await fsp.unlink(pendingPath).catch(() => undefined);
          continue;
        }
        if (Number(record.nextAttemptAt || 0) > this.now()) {
          deferred += 1;
          continue;
        }
        attempted += 1;
        let response;
        let networkError;
        try {
          response = await this.post(record);
        } catch (error) {
          networkError = error;
        }
        if (response?.acknowledged) {
          await fsp.mkdir(path.join(this.stateDir, "delivered"), { recursive: true, mode: 0o700 });
          await atomicWriteJson(path.join(this.stateDir, "delivered", name), {
            ...record,
            deliveredAt: new Date(this.now()).toISOString(),
          });
          await fsp.unlink(pendingPath).catch(() => undefined);
          uploaded += 1;
          continue;
        }
        const retryable = networkError || response?.unconfirmed || [408, 429].includes(response?.status) || Number(response?.status) >= 500;
        if (retryable) {
          const attempts = Number(record.attempts || 0) + 1;
          await atomicWriteJson(pendingPath, {
            ...record,
            attempts,
            nextAttemptAt: this.now() + computeBackoffMs(attempts - 1, this.retry),
            lastError: truncateCodePoints(networkError?.message || (response?.unconfirmed
              ? "OTLP receiver did not confirm durable observation events"
              : `HTTP ${response?.status}`), 512),
          });
          retried += 1;
          continue;
        }
        await fsp.mkdir(path.join(this.stateDir, "rejected"), { recursive: true, mode: 0o700 });
        await atomicWriteJson(path.join(this.stateDir, "rejected", name), {
          ...record,
          rejectedAt: new Date(this.now()).toISOString(),
          status: response?.status,
          error: truncateCodePoints(response?.message || "deterministic collaboration upload failure", 512),
        });
        await fsp.unlink(pendingPath).catch(() => undefined);
        rejected += 1;
      }
      return { acquired: true, uploaded, retried, rejected, deferred };
    } finally {
      await releaseProcessLock(lock);
    }
  }

  async status() {
    return {
      pending: await countJson(path.join(this.stateDir, "pending")),
      rejected: await countJson(path.join(this.stateDir, "rejected")),
      delivered: await countJson(path.join(this.stateDir, "delivered")),
    };
  }
}

module.exports = {
  DurableCollaborationOutbox,
  relationKey,
  relationshipStateDir,
  stableJson,
};
