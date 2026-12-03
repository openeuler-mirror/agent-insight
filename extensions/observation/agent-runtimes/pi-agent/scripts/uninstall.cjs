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
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { loadCollectorConfig } = require("../lib/pi-trace-core.cjs");

const args = new Set(process.argv.slice(2));
const purgeCurrent = args.has("--purge");
const purgeAll = args.has("--purge-all");
const confirmed = args.has("--yes");
const homeDir = os.homedir();
const insight = path.resolve(process.env.AGENT_INSIGHT_HOME || path.join(homeDir, ".agent-insight"));
const expectedPackageDir = path.join(insight, "collectors", "pi-agent");
const packageDir = path.resolve(__dirname, "..");
const piSpoolRoot = path.join(insight, "otel_data", "pi-agent");

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function piCommand() {
  return "pi";
}

function assertExactPath(actual, expected, label) {
  const canonical = value => {
    try { return fs.realpathSync.native(path.resolve(value)); }
    catch { return path.resolve(value); }
  };
  if (canonical(actual) !== canonical(expected)) {
    fail(`Refusing to remove unexpected ${label} path: ${actual}`);
  }
}

if (purgeCurrent && purgeAll) fail("Use only one of --purge or --purge-all.");
if (purgeAll && !confirmed) {
  fail("Refusing --purge-all without the second confirmation flag --yes.");
}
assertExactPath(packageDir, expectedPackageDir, "collector package");

const config = loadCollectorConfig();
const removeResult = spawnSync(piCommand(), ["remove", packageDir], {
  encoding: "utf8",
  stdio: "inherit",
  shell: process.platform === "win32",
});
if (removeResult.error && removeResult.error.code !== "ENOENT") {
  fail(`Cannot invoke pi remove: ${removeResult.error.message}`);
}
if (!removeResult.error && removeResult.status !== 0) {
  fail(`pi remove exited with status ${removeResult.status}`);
}

if (purgeCurrent) {
  if (!config.apiKey) fail("Cannot resolve the current API key for --purge.");
  const currentState = config.stateDir;
  if (path.dirname(currentState) !== piSpoolRoot || !/^[a-f0-9]{16}$/.test(path.basename(currentState))) {
    fail("Refusing to remove an unexpected capture spool.");
  }
  fs.rmSync(currentState, { recursive: true, force: true });
}
if (purgeAll) {
  assertExactPath(piSpoolRoot, path.join(insight, "otel_data", "pi-agent"), "Pi spool root");
  fs.rmSync(piSpoolRoot, { recursive: true, force: true });
}

fs.rmSync(packageDir, { recursive: true, force: true });
process.stdout.write("Pi Agent collector removed. Collected data is preserved unless you requested purge.\n");
