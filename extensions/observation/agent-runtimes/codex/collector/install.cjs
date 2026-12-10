#!/usr/bin/env node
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
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const net = require("node:net");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");

const {
  COLLECTOR_VERSION,
  atomicWriteFile,
  captureEndpoint,
  captureScope,
  installHooksDocument,
  installOtelBlock,
  serializeHooksDocument,
} = require("./config-core.cjs");
const { collectorStateDir, inspectProcessLock, sha256, getAgentInsightHome } = require("../shared/trace-transport.cjs");
const { installSharedModules } = require("../shared/install-modules.cjs");

const COLLECTOR_FILES = [
  "app-server-proxy.cjs",
  "codex-trace-core.cjs",
  "lifecycle-reducer.cjs",
  "source-classifier.cjs",
  "rollout-reader.cjs",
  "config-core.cjs",
  "hook-handler.cjs",
  "relay.cjs",
  "self-check.cjs",
  "uninstall.cjs",
];

function parseArgs(argv) {
  const result = {
    homeDir: os.homedir(),
    sourceDir: __dirname,
    relayPort: 43191,
    startRelay: true,
    installEditors: false,
    skipVersionCheck: false,
    desktopRolloutIngress: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--home") result.homeDir = path.resolve(argv[++index]);
    else if (arg === "--source-dir") result.sourceDir = path.resolve(argv[++index]);
    else if (arg === "--relay-port") result.relayPort = Number(argv[++index]);
    else if (arg === "--no-start") result.startRelay = false;
    else if (arg === "--skip-editor-install") result.installEditors = false;
    else if (arg === "--install-editors") result.installEditors = true;
    else if (arg === "--skip-version-check") result.skipVersionCheck = true;
    else if (arg === "--enable-desktop-rollout") result.desktopRolloutIngress = true;
    else throw new Error(`Unknown install argument: ${arg}`);
  }
  if (!Number.isInteger(result.relayPort) || result.relayPort < 1024 || result.relayPort > 65535) {
    throw new Error("Relay port must be an integer between 1024 and 65535");
  }
  return result;
}

function parseCodexVersion(output) {
  const match = /(?:^|\s)(?:codex(?:-cli)?\s+)?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?=\s|$)/i.exec(String(output || ""));
  if (!match) return undefined;
  const version = {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    raw: match[0].trim(),
  };
  if (match[4]) version.prerelease = match[4];
  return version;
}

function isSupportedCodexVersion(version) {
  if (!version) return false;
  if (version.major !== 0) return version.major > 0;
  if (version.minor !== 145) return version.minor > 145;
  if (version.patch !== 0) return version.patch > 0;
  return !version.prerelease;
}

function assertSupportedRuntime(options = {}) {
  if (Number(process.versions.node.split(".")[0]) < 20) {
    throw new Error(`Node.js >=20 is required; found ${process.versions.node}`);
  }
  if (options.skipVersionCheck) return { skipped: true };
  const result = spawnSync("codex", ["--version"], {
    encoding: "utf8",
    windowsHide: true,
    shell: process.platform === "win32",
    timeout: 5000,
  });
  const version = parseCodexVersion(`${result.stdout || ""}\n${result.stderr || ""}`);
  if (!version || result.status !== 0) {
    throw new Error("Codex CLI >=0.145.0 is required and must be available on PATH");
  }
  if (!isSupportedCodexVersion(version)) {
    throw new Error(`Codex CLI >=0.145.0 is required; found ${version.raw}`);
  }
  return version;
}

async function readJsonIfExists(filePath, fallback) {
  try {
    if (!(await fsp.lstat(filePath)).isFile()) throw new Error("Expected a regular Codex collector or configuration file");
    return JSON.parse(await fsp.readFile(filePath, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return fallback;
    if (error instanceof SyntaxError) {
      throw new Error(`${filePath} is not valid JSON; no changes were made`);
    }
    throw error;
  }
}

async function readTextIfExists(filePath) {
  try {
    if (!(await fsp.lstat(filePath)).isFile()) throw new Error("Expected a regular Codex configuration file");
    return await fsp.readFile(filePath, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return "";
    throw error;
  }
}

async function copyFile(sourcePath, targetPath, mode = 0o600) {
  const source = await fsp.readFile(sourcePath);
  await atomicWriteFile(targetPath, source, mode);
}

async function installCollectorFiles(sourceDir, collectorDir) {
  await installSharedModules(path.resolve(sourceDir, "..", "shared"),
    path.resolve(collectorDir, "..", "shared"), ["trace-transport.cjs"]);
  for (const fileName of COLLECTOR_FILES) {
    await copyFile(path.join(sourceDir, fileName), path.join(collectorDir, fileName));
  }

  const extensionSource = path.join(sourceDir, "vscode-extension");
  const extensionTarget = path.join(collectorDir, "vscode-extension");
  for (const fileName of [
    "package.json",
    "extension.cjs",
    "ide-trace-core.cjs",
    "extension.vsixmanifest",
    "[Content_Types].xml",
    "LICENSE",
    "NOTICE",
  ]) {
    await copyFile(path.join(extensionSource, fileName), path.join(extensionTarget, fileName));
  }
  await copyFile(
    path.join(sourceDir, "build-vsix.cjs"),
    path.join(collectorDir, "build-vsix.cjs"),
  );
}

async function relayStatus(config) {
  if (!Number.isInteger(config?.relayPort) || config.relayPort < 1024 || config.relayPort > 65535 ||
      typeof config.installSecret !== "string" || !config.installSecret) return;
  try {
    const result = await fetch("http://127.0.0.1:" + config.relayPort + "/status", {
      headers: { "x-agent-insight-relay": config.installSecret },
      redirect: "error", signal: AbortSignal.timeout(500),
    });
    if (result.ok) {
      const status = await result.json();
      if (status?.connected === true) return status;
    }
  } catch {}
}

async function relayReady(config) {
  return (await relayStatus(config))?.captureScope === captureScope(config.endpoint, config.apiKey);
}

function runsCollectorRelay(pid, collectorDir) {
  const result = process.platform === "win32"
    ? spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
      "(Get-CimInstance Win32_Process -Filter 'ProcessId = " + pid + "').CommandLine"],
    { encoding: "utf8", windowsHide: true, timeout: 5000 })
    : spawnSync("ps", ["-ww", "-p", String(pid), "-o", "command="], { encoding: "utf8", timeout: 5000 });
  if (result.status !== 0) return false;
  const normalize = (value) => process.platform === "win32" ? value.replaceAll("\\", "/").toLowerCase() : value;
  const command = normalize(result.stdout.trim());
  const runtime = /^(?:"[^"]*\/node(?:\.exe)?"|(?:\S*\/)?node(?:\.exe)?)\s+/.exec(command);
  if (!runtime) return false;
  const argumentsText = command.slice(runtime[0].length);
  const relay = normalize(path.join(collectorDir, "relay.cjs"));
  return [relay, '"' + relay + '"'].some(argument => argumentsText === argument || argumentsText.startsWith(argument + " "));
}

async function retirePriorRelay(config, status, collectorDir, agentInsightDir) {
  if (!Array.isArray(status.activeTurns) || status.activeTurns.length > 0) {
    throw new Error("Wait for the existing Codex relay to finish active captures before reinstalling.");
  }
  const legacy = new URL(config.endpoint).pathname === "/api/ingest/otel/v1/traces";
  if (!legacy && status.captureScope !== captureScope(config.endpoint, config.apiKey)) {
    throw new Error("The previous Codex relay could not be identified.");
  }
  const scope = legacy ? config.apiKey : captureScope(config.endpoint, config.apiKey);
  const stateDir = collectorStateDir("codex", scope, config.homeDir, agentInsightDir);
  const state = await readJsonIfExists(path.join(stateDir, "relay-state.json"), undefined);
  const lock = await inspectProcessLock(path.join(stateDir, "relay.lock"));
  if (!Number.isInteger(state?.pid) || state.pid <= 1 || state.port !== config.relayPort ||
      lock.state !== "held-local" || lock.owner?.pid !== state.pid || !runsCollectorRelay(state.pid, collectorDir)) {
    throw new Error("The previous Codex relay could not be identified. Stop the old collector before reinstalling.");
  }
  try { process.kill(state.pid, "SIGTERM"); }
  catch (error) { if (error.code !== "ESRCH") throw error; }
  for (let attempt = 0; attempt < 50; attempt++) {
    if (await portAvailable(config.relayPort)) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error("The previous Codex relay did not stop. Retry after it exits.");
}

async function portAvailable(port) {
  return new Promise(resolve => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });
}

async function startRelay(collectorDir, configPath, config) {
  const environment = { ...process.env, AGENT_INSIGHT_CODEX_CONFIG: configPath };
  for (const key of ["AGENT_INSIGHT_API_KEY", "AGENT_INSIGHT_CAPTURE_TOKEN", "AGENT_INSIGHT_OTLP_TRACES_URL"]) delete environment[key];
  const child = spawn(process.execPath, [path.join(collectorDir, "relay.cjs")], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env: environment,
  });
  let failed = false;
  child.once("error", () => { failed = true; });
  child.unref();
  for (let attempt = 0; attempt < 40 && !failed && child.exitCode === null; attempt++) {
    if (await relayReady(config)) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error("The authenticated loopback relay did not start. Check whether the configured port is available.");
}

async function installEditorExtensions(collectorDir, installEditors = true) {
  const { buildVsix } = require("./build-vsix.cjs");
  const extensionManifest = JSON.parse(
    await fsp.readFile(path.join(collectorDir, "vscode-extension", "package.json"), "utf8"),
  );
  const vsix = await buildVsix({
    sourceDir: path.join(collectorDir, "vscode-extension"),
    outputPath: path.join(
      collectorDir,
      "out",
      `agent-insight-codex-trace-${extensionManifest.version}.vsix`,
    ),
  });
  const editors = [];
  if (!installEditors) return { vsix, editors };
  for (const command of ["code", "cursor", "windsurf"]) {
    const probe = spawnSync(command, ["--version"], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 5000,
    });
    if (probe.error || probe.status !== 0) continue;
    const result = spawnSync(command, ["--install-extension", vsix.outputPath], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 30_000,
    });
    editors.push({
      command,
      status: result.status,
      output: String(result.stdout || result.stderr || "").trim().slice(0, 500),
    });
  }
  return { vsix, editors };
}

async function install(options) {
  const apiKey = process.env.AGENT_INSIGHT_CAPTURE_TOKEN ?? process.env.AGENT_INSIGHT_API_KEY ?? "";
  if (!/^[A-Za-z0-9._-]{24,512}$/.test(apiKey)) throw new Error("A personal Agent Insight capture key is required");
  const endpoint = captureEndpoint(process.env.AGENT_INSIGHT_OTLP_TRACES_URL);
  assertSupportedRuntime(options);

  const agentInsightDir = getAgentInsightHome(options.homeDir);
  const collectorDir = path.join(agentInsightDir, "collectors", "codex");
  const codexDir = path.resolve(process.env.CODEX_HOME || path.join(options.homeDir, ".codex"));
  const hooksPath = path.join(codexDir, "hooks.json");
  const codexConfigPath = path.join(codexDir, "config.toml");
  const configPath = path.join(collectorDir, "config.json");
  const statePath = path.join(collectorDir, "install-state.json");
  const handlerPath = path.join(collectorDir, "hook-handler.cjs");

  const hooksExisted = fs.existsSync(hooksPath);
  const codexConfigExisted = fs.existsSync(codexConfigPath);
  const hooksDocument = await readJsonIfExists(hooksPath, {});
  const codexConfigSource = await readTextIfExists(codexConfigPath);
  const priorConfig = await readJsonIfExists(configPath, undefined);
  const priorState = await readJsonIfExists(statePath, undefined);
  const installSecret = priorConfig?.installSecret || crypto.randomBytes(24).toString("hex");
  const hooksMutation = installHooksDocument(hooksDocument, {
    handlerPath,
    nodePath: process.execPath,
  });
  const otelMutation = installOtelBlock(codexConfigSource, {
    relayPort: options.relayPort,
    installSecret,
  });
  if (otelMutation.conflict) throw new Error("Codex OTel configuration conflict: " + otelMutation.reason);
  const priorStatus = await relayStatus(priorConfig);
  const existingRelay = priorConfig?.endpoint === endpoint && priorConfig.apiKey === apiKey &&
    priorConfig.relayPort === options.relayPort && priorStatus?.captureScope === captureScope(endpoint, apiKey);
  if (options.startRelay && !existingRelay && priorStatus &&
      (priorConfig.relayPort === options.relayPort || await portAvailable(options.relayPort))) {
    await retirePriorRelay(priorConfig, priorStatus, collectorDir, agentInsightDir);
  }
  if (!existingRelay && !await portAvailable(options.relayPort)) {
    throw new Error("An existing relay or another process owns the selected port. Stop it before reinstalling Codex collection.");
  }

  await installCollectorFiles(options.sourceDir, collectorDir);
  await fsp.mkdir(codexDir, { recursive: true, mode: 0o700 });
  await atomicWriteFile(hooksPath, serializeHooksDocument(hooksMutation.document));
  if (otelMutation.changed) {
    await atomicWriteFile(codexConfigPath, otelMutation.source);
  }

  const collectorConfig = {
    version: 1,
    collectorVersion: COLLECTOR_VERSION,
    enabled: true,
    apiKey,
    endpoint,
    installSecret,
    relayPort: options.relayPort,
    uploadIntervalMs: 5 * 60 * 1000,
    homeDir: options.homeDir,
    agentInsightHome: agentInsightDir,
    desktopSessionsDir: path.join(codexDir, "sessions"),
    desktopRolloutIngress: options.desktopRolloutIngress,
    desktopRolloutScanIntervalMs: 10_000,
    // 446-3：Desktop rollout 的回填边界取安装时刻；重装/升级保留既有边界，
    // 保证「不回填启用（安装）前的历史」对旧配置升级同样成立。
    desktopRolloutBackfillAfterMs: Number(priorConfig?.desktopRolloutBackfillAfterMs) > 0
      ? Number(priorConfig.desktopRolloutBackfillAfterMs)
      : Date.now(),
  };
  await atomicWriteFile(configPath, `${JSON.stringify(collectorConfig, null, 2)}\n`);
  const extensionInstall = await installEditorExtensions(collectorDir, options.installEditors);
  const handlerSource = await fsp.readFile(handlerPath);
  const state = {
    version: 1,
    collectorVersion: COLLECTOR_VERSION,
    installedAt: new Date().toISOString(),
    hooksPath,
    hooksFileExisted: priorState?.hooksFileExisted ?? hooksExisted,
    handlerPath,
    handlerSha256: sha256(handlerSource),
    codexConfigPath,
    codexConfigExisted: priorState?.codexConfigExisted ?? codexConfigExisted,
    previousOtelBlock: priorState
      ? priorState.previousOtelBlock
      : otelMutation.previousBlock,
    otelConflict: otelMutation.conflict ? otelMutation.reason : undefined,
    relayPort: options.relayPort,
    vsixPath: extensionInstall?.vsix.outputPath,
    editors: extensionInstall?.editors,
  };
  await atomicWriteFile(statePath, `${JSON.stringify(state, null, 2)}\n`);

  if (options.startRelay && !existingRelay) await startRelay(collectorDir, configPath, collectorConfig);
  return {
    collectorDir,
    collectorVersion: COLLECTOR_VERSION,
    hooksAdded: hooksMutation.added,
    otelConfigured: otelMutation.changed || !otelMutation.conflict,
    otelConflict: otelMutation.conflict ? otelMutation.reason : undefined,
    trustRequired: true,
    extensionInstall,
  };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const result = await install(options);
  process.stdout.write([
    `Agent Insight Codex collector ${result.collectorVersion} installed at ${result.collectorDir}`,
    `Hooks added: ${result.hooksAdded}`,
    result.otelConflict
      ? `OTel configuration conflict: ${result.otelConflict}`
      : "Codex OTel HTTP/JSON export configured for the loopback relay.",
    "Required: start Codex, run /hooks, review the Agent Insight handlers, and trust them.",
    "Optional VSIX for VS Code-compatible editors: " + result.extensionInstall.vsix.outputPath,
    `Run ${commandForDisplay(process.execPath)} ${commandForDisplay(path.join(result.collectorDir, "self-check.cjs"))} after trust.`,
  ].join("\n") + "\n");
  if (result.otelConflict) process.exitCode = 2;
}

function commandForDisplay(value) {
  return `"${String(value).replaceAll('"', '\\"')}"`;
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`Agent Insight Codex install failed: ${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = {
  COLLECTOR_FILES,
  assertSupportedRuntime,
  install,
  installCollectorFiles,
  installEditorExtensions,
  isSupportedCodexVersion,
  parseArgs,
  parseCodexVersion,
};
