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
const fs = require("node:fs/promises");
const path = require("node:path");

const { HOOK_EVENTS, MATCHER_EVENTS } = require("./codex-trace-core.cjs");

const OTEL_BEGIN = "# BEGIN AGENT INSIGHT CODEX OTEL";
const OTEL_END = "# END AGENT INSIGHT CODEX OTEL";
const COLLECTOR_VERSION = "0.2.1";

async function atomicWriteFile(filePath, source, mode = 0o600) {
  await fs.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const tempPath = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  const handle = await fs.open(tempPath, "wx", mode);
  try {
    await handle.writeFile(source, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  await fs.rename(tempPath, filePath);
}

function commandQuotes(value) {
  return `"${String(value).replaceAll('"', '\\"')}"`;
}

function buildHookHandler(handlerPath, nodePath = process.execPath) {
  const command = `${commandQuotes(nodePath)} ${commandQuotes(handlerPath)}`;
  const isWindows = process.platform === "win32";
  // Windows：Codex 通过 MSYS/Git Bash 的 execvp() 执行 hook 命令，execvp()
  // 无法直接执行 Windows PE 二进制（node.exe）→ ENOEXEC → hook exit 1。
  // 用 cmd /c 包装让 cmd.exe 经 CreateProcess 原生执行（见
  // gsd-build/get-shit-done PR #3768 的同类修复）。
  // cmd /c 后整体再用引号包裹（`cmd /c ""node.exe" "handler.cjs""`），
  // 与实测可执行的格式一致。
  const windowsCommand = isWindows
    ? `cmd /c "${command}"`
    : command;
  return {
    type: "command",
    command,
    commandWindows: windowsCommand,
    timeout: 5,
    statusMessage: "Recording Agent Insight trace",
  };
}

function normalizeComparablePath(value) {
  const normalized = path.resolve(String(value || ""));
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function handlerMatches(handler, handlerPath) {
  if (!handler || handler.type !== "command") return false;
  const expected = normalizeComparablePath(handlerPath);
  const command = `${handler.command || ""} ${handler.commandWindows || handler.command_windows || ""}`;
  return command
    .replaceAll("\\\\", "\\")
    .toLowerCase()
    .includes(expected.replaceAll("\\\\", "\\").toLowerCase());
}

function installHooksDocument(document, options) {
  if (!document || typeof document !== "object" || Array.isArray(document)) {
    throw new Error("hooks.json root must be a JSON object");
  }
  const result = structuredClone(document);
  if (result.hooks === undefined) result.hooks = {};
  if (!result.hooks || typeof result.hooks !== "object" || Array.isArray(result.hooks)) {
    throw new Error("hooks.json hooks must be a JSON object");
  }
  const handlerPath = options.handlerPath;
  const nodePath = options.nodePath || process.execPath;
  let added = 0;
  for (const eventName of HOOK_EVENTS) {
    const existing = result.hooks[eventName] ?? [];
    if (!Array.isArray(existing)) {
      throw new Error(`hooks.json hooks.${eventName} must be an array`);
    }
    const alreadyInstalled = existing.some((group) =>
      Array.isArray(group?.hooks) &&
      group.hooks.some((handler) => handlerMatches(handler, handlerPath)),
    );
    if (alreadyInstalled) continue;
    const handler = buildHookHandler(handlerPath, nodePath);
    if (eventName === "SessionEnd") handler.timeout = 3;
    const group = {
      ...(MATCHER_EVENTS.has(eventName) ? { matcher: "*" } : {}),
      hooks: [handler],
    };
    result.hooks[eventName] = [...existing, group];
    added += 1;
  }
  return { document: result, added };
}

function removeCollectorHooks(document, options) {
  if (!document || typeof document !== "object" || Array.isArray(document)) {
    throw new Error("hooks.json root must be a JSON object");
  }
  const result = structuredClone(document);
  if (!result.hooks || typeof result.hooks !== "object" || Array.isArray(result.hooks)) {
    return { document: result, removed: 0 };
  }
  let removed = 0;
  for (const [eventName, groups] of Object.entries(result.hooks)) {
    if (!Array.isArray(groups)) continue;
    const nextGroups = [];
    for (const group of groups) {
      if (!Array.isArray(group?.hooks)) {
        nextGroups.push(group);
        continue;
      }
      const remainingHandlers = group.hooks.filter((handler) => {
        const matches = handlerMatches(handler, options.handlerPath);
        if (matches) removed += 1;
        return !matches;
      });
      if (remainingHandlers.length > 0) {
        nextGroups.push({ ...group, hooks: remainingHandlers });
      }
    }
    if (nextGroups.length > 0) result.hooks[eventName] = nextGroups;
    else delete result.hooks[eventName];
  }
  return { document: result, removed };
}

function serializeHooksDocument(document) {
  return `${JSON.stringify(document, null, 2)}\n`;
}

function escapeTomlString(value) {
  return String(value)
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("\r", "\\r")
    .replaceAll("\n", "\\n");
}

function managedOtelBlock(options) {
  const endpoint = `http://127.0.0.1:${Number(options.relayPort)}/v1/logs`;
  return [
    OTEL_BEGIN,
    "[otel]",
    'environment = "agent-insight"',
    // 导出真实用户 prompt（任务内容）。Codex 在 log_user_prompt=false 时把
    // OTel 与 hook 输入都脱敏成 "[REDACTED]"，任务内容无法展示（Bug 12）。
    // trace 分析平台的核心价值是任务内容；与 Pi 等框架行为对齐。
    "log_user_prompt = true",
    `exporter = { otlp-http = { endpoint = "${escapeTomlString(endpoint)}", protocol = "json", headers = { "x-agent-insight-relay" = "${escapeTomlString(options.installSecret)}" } } }`,
    OTEL_END,
  ].join("\n");
}

function findTopLevelSection(source, name) {
  const heading = new RegExp(`^\\s*\\[${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\]\\s*(?:#.*)?$`, "m");
  const match = heading.exec(source);
  if (!match) return undefined;
  const start = match.index;
  const afterHeading = start + match[0].length;
  const next = /^\s*\[[^\]\r\n]+\]\s*(?:#.*)?$/gm;
  next.lastIndex = afterHeading;
  const nextMatch = next.exec(source);
  return {
    start,
    end: nextMatch?.index ?? source.length,
    text: source.slice(start, nextMatch?.index ?? source.length),
  };
}

function installOtelBlock(source, options) {
  const input = String(source || "");
  if (input.includes(OTEL_BEGIN) || input.includes(OTEL_END)) {
    const begin = input.indexOf(OTEL_BEGIN), end = input.indexOf(OTEL_END);
    if (begin >= 0 && end >= begin && input.lastIndexOf(OTEL_BEGIN) === begin && input.lastIndexOf(OTEL_END) === end) {
      const source = input.slice(0, begin) + managedOtelBlock(options) + input.slice(end + OTEL_END.length);
      return { source, changed: source !== input, previousBlock: undefined, conflict: false };
    }
    throw new Error("Codex config contains an incomplete Agent Insight OTel managed block");
  }
  const block = managedOtelBlock(options);
  if (/^\s*\[otel\.[^\]]+\]/m.test(input) || /^\s*otel\s*=/m.test(input.split(/^\s*\[/m, 1)[0])) {
    return {
      source: input,
      changed: false,
      conflict: true,
      reason: "an existing nested or inline OTel configuration",
    };
  }
  const section = findTopLevelSection(input, "otel");
  if (!section) {
    const separator = input && !input.endsWith("\n") ? "\n" : "";
    return {
      source: `${input}${separator}${block}\n`,
      changed: true,
      previousBlock: undefined,
      conflict: false,
    };
  }
  const exporter = /^\s*exporter\s*=\s*(.+?)\s*(?:#.*)?$/m.exec(section.text)?.[1]?.trim();
  const safeExporter = exporter === undefined || /^["']none["']$/.test(exporter);
  if (!safeExporter) {
    return {
      source: input,
      changed: false,
      conflict: true,
      reason: "an existing non-Agent Insight exporter",
    };
  }
  const prefix = input.slice(0, section.start);
  const suffix = input.slice(section.end);
  const beforeBlock = prefix && !prefix.endsWith("\n") ? `${prefix}\n` : prefix;
  const afterBlock = suffix && !suffix.startsWith("\n") ? `\n${suffix}` : suffix;
  return {
    source: `${beforeBlock}${block}\n${afterBlock}`.replace(/\n{3,}/g, "\n\n"),
    changed: true,
    previousBlock: section.text,
    conflict: false,
  };
}

function uninstallOtelBlock(source, previousBlock) {
  const input = String(source || "");
  const begin = input.indexOf(OTEL_BEGIN);
  const endMarker = input.indexOf(OTEL_END);
  if (begin < 0 && endMarker < 0) return { source: input, changed: false };
  if (begin < 0 || endMarker < begin) {
    throw new Error("Codex config contains an incomplete Agent Insight OTel managed block");
  }
  const section = findTopLevelSection(input, "otel");
  if (!section || section.start <= begin || section.start >= endMarker) {
    throw new Error("Codex config does not contain the managed Agent Insight OTel section");
  }
  let end = endMarker + OTEL_END.length;
  if (input[end] === "\r" && input[end + 1] === "\n") end += 2;
  else if (input[end] === "\n") end += 1;
  const replacement = previousBlock || "";
  const prefix = input.slice(0, begin);
  const preservedAfterSection = input.slice(
    Math.min(section.end, endMarker),
    endMarker,
  );
  const suffix = input.slice(end);
  let output = `${prefix}${replacement}${preservedAfterSection}${suffix}`;
  output = output.replace(/\n{3,}/g, "\n\n");
  if (output && !output.endsWith("\n")) output += "\n";
  return { source: output, changed: true };
}

function captureEndpoint(value) {
  let endpoint;
  try { endpoint = new URL(value); } catch {}
  const loopback = endpoint && ["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname);
  if (!endpoint || (endpoint.protocol !== "https:" && !(loopback && endpoint.protocol === "http:")) ||
      endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
      endpoint.pathname !== "/v1/projects/default/observation/otlp/v1/traces") {
    throw new Error("Open the Agent Insight installation page for the current project telemetry endpoint.");
  }
  return endpoint.href;
}

function captureScope(endpoint, apiKey) {
  return crypto.createHash("sha256").update(JSON.stringify([endpoint, apiKey])).digest("hex");
}

module.exports = {
  COLLECTOR_VERSION,
  OTEL_BEGIN,
  OTEL_END,
  atomicWriteFile,
  buildHookHandler,
  captureEndpoint,
  captureScope,
  findTopLevelSection,
  handlerMatches,
  installHooksDocument,
  installOtelBlock,
  managedOtelBlock,
  removeCollectorHooks,
  serializeHooksDocument,
  uninstallOtelBlock,
};
