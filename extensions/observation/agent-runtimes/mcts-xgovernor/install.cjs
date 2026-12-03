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

const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createInterface } = require('node:readline');
const { ReadStream } = require('node:tty');

const { captureConfiguration, installationMctsConfig, checkMctsRepository, mctsPaths, mctsUpstream, shellQuote } = require('./mcts-config.cjs');
const { atomicWriteJson } = require('./shared/trace-transport.cjs');
const { preflightUpstream, preflightTrace } = require("./run.cjs");
const PACKAGE_FILES = ["core.cjs", "gateway.cjs", "run.cjs", "install.cjs", "mcts-config.cjs", "mcts-failure.cjs"];
const SHARED_FILES = ["trace-transport.cjs", "collaboration-transport.cjs"];
const WRAPPER_MARKER = "# managed-by-agent-insight-mcts-xgovernor-proxy";

function parseArgs(argv) {
  const result = { homeDir: os.homedir(), sourceDir: __dirname, skipVersionCheck: false };
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--home") result.homeDir = path.resolve(argv[++index]);
    else if (argv[index] === "--source-dir") result.sourceDir = path.resolve(argv[++index]);
    else if (argv[index] === "--skip-version-check") result.skipVersionCheck = true;
    else throw new Error(`Unknown install argument: ${argv[index]}`);
  }
  return result;
}

async function copyFile(source, target, mode = 0o600) {
  await fsp.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  await fsp.copyFile(source, target);
  await fsp.chmod(target, mode).catch(() => undefined);
}

function findCheckout(python) {
  for (let candidate = process.cwd(); ; candidate = path.dirname(candidate)) {
    const sources = mctsPaths({ mctsRepoDir: candidate, mctsPython: python });
    if ([sources.configEnv, sources.main, sources.python].every(file => fs.statSync(file, { throwIfNoEntry: false })?.isFile())) {
      return candidate;
    }
    if (path.dirname(candidate) === candidate) return '';
  }
}

async function askRepository() {
  let terminal;
  try { terminal = fs.openSync('/dev/tty', 'r+'); }
  catch (error) {
    if (['ENXIO', 'ENOENT', 'ENODEV', 'ENOTTY'].includes(error.code)) return '';
    throw error;
  }
  const input = new ReadStream(terminal);
  const lines = createInterface({ input, crlfDelay: Infinity });
  try {
    fs.writeSync(terminal, 'Absolute MCTS repository path: ');
    for await (const line of lines) return line.trim();
    return '';
  } finally {
    lines.close();
    input.destroy();
  }
}

async function configuredRepository(home, configPath, env) {
  if (env.AGENT_INSIGHT_MCTS_REPO_DIR?.trim()) {
    return installationMctsConfig(home, env);
  }
  let installed;
  try { installed = JSON.parse(await fsp.readFile(configPath, 'utf8')); }
  catch (error) {
    if (error.code !== 'ENOENT') throw new Error('Could not read the previous MCTS installation configuration.');
  }
  if (installed?.version === 2 && typeof installed.mctsRepoDir === 'string' && installed.mctsRepoDir.trim()) {
    return { mctsRepoDir: installed.mctsRepoDir, mctsPython: env.AGENT_INSIGHT_MCTS_PYTHON || installed.mctsPython };
  }
  const mcts = installationMctsConfig(home, env);
  if (mcts.mctsRepoDir.trim() || env.AGENT_INSIGHT_MCTS_UPSTREAM_URL) return mcts;
  return { ...mcts, mctsRepoDir: findCheckout(mcts.mctsPython) || await askRepository() };
}

async function install(options) {
  const capture = captureConfiguration(process.env.AGENT_INSIGHT_OTLP_TRACES_URL,
    process.env.AGENT_INSIGHT_CAPTURE_TOKEN, process.env.AGENT_INSIGHT_PLATFORM_URL);
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (!options.skipVersionCheck && (major < 22 || (major === 22 && minor < 19))) {
    throw new Error(`Node.js >=22.19.0 is required; found ${process.versions.node}`);
  }
  const agentInsightHome = process.env.AGENT_INSIGHT_HOME
    ? path.resolve(process.env.AGENT_INSIGHT_HOME)
    : path.join(options.homeDir, ".agent-insight");
  const packageDir = path.join(agentInsightHome, "collectors", "mcts-xgovernor-otlp");
  const configPath = path.join(packageDir, "config.json");
  const binDir = path.join(options.homeDir, ".local", "bin");
  const commandPath = path.join(binDir, "agent-insight-mcts-run");
  if (fs.existsSync(commandPath) && !(await fsp.readFile(commandPath, "utf8")).includes(WRAPPER_MARKER)) {
    throw new Error(`Refusing to replace unmanaged command wrapper at ${commandPath}`);
  }
  const mcts = await configuredRepository(agentInsightHome, configPath, process.env);
  let paths;
  let upstreamUrl = process.env.AGENT_INSIGHT_MCTS_UPSTREAM_URL || "http://127.0.0.1:8787";
  if (process.env.AGENT_INSIGHT_MCTS_REQUIRE_REPO === "1" || mcts.mctsRepoDir) {
    paths = checkMctsRepository(mcts, 'common');
    upstreamUrl = mctsUpstream(paths);
    try { await preflightUpstream(upstreamUrl); }
    catch { throw new Error("无法连接 MCTS config.env 配置的 xGovernor，请确认原有 MCTS 服务可用后重新执行安装命令"); }
  }
  await preflightTrace(capture, options.fetchImpl);
  for (const relative of PACKAGE_FILES) {
    await copyFile(path.join(options.sourceDir, relative), path.join(packageDir, relative), 0o700);
  }
  for (const sharedFile of SHARED_FILES) {
    const privateSource = path.join(options.sourceDir, "shared", sharedFile);
    const sharedSource = fs.existsSync(privateSource) ? privateSource : path.resolve(options.sourceDir, "..", "shared", sharedFile);
    await copyFile(sharedSource, path.join(packageDir, "shared", sharedFile));
  }

  const config = {
    version: 2,
    apiKey: capture.apiKey,
    upstreamUrl,
    ...(paths ? { mctsRepoDir: paths.repoDir, mctsPython: paths.python } : {}),
    otlpEndpoint: capture.otlpEndpoint,
    proxyEnabled: true,
    captureReasoning: false,
    bypassOnStartFailure: true,
    strict: false,
  };
  await atomicWriteJson(configPath, config);

  await fsp.mkdir(binDir, { recursive: true, mode: 0o700 });
  await fsp.writeFile(commandPath, `#!/bin/sh\n${WRAPPER_MARKER}\nexport AGENT_INSIGHT_HOME=${shellQuote(agentInsightHome)}\nexec ${shellQuote(process.execPath)} ${shellQuote(path.join(packageDir, "run.cjs"))} "$@"\n`, { mode: 0o700 });
  return { packageDir, configPath, commandPath };
}

async function main() {
  const result = await install(parseArgs(process.argv.slice(2)));
  process.stdout.write(`MCTS xGovernor observer installed at ${result.packageDir}\nCommand: ${result.commandPath}\n`);
}

if (require.main === module) main().catch(error => {
  process.stderr.write(`MCTS xGovernor observer installation failed: ${error.message}\n`);
  process.exitCode = 1;
});

module.exports = { PACKAGE_FILES, SHARED_FILES, WRAPPER_MARKER, install, parseArgs };
