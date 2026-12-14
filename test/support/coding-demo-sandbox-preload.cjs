const childProcess = require('node:child_process');
const fs = require('node:fs');
const { syncBuiltinESMExports } = require('node:module');
const { basename } = require('node:path');
const { promisify } = require('node:util');

const { execFile, spawnSync } = childProcess;
const { existsSync } = fs;
const runFile = promisify(execFile);

fs.existsSync = path => path === '/usr/bin/sandbox-exec' || existsSync(path);
childProcess.spawnSync = (command, args, ...options) =>
  command === 'bwrap' && args?.length === 1 && args[0] === '--version'
    ? { status: 0 }
    : spawnSync(command, args, ...options);

childProcess.execFile = (...args) => execFile(...args);
childProcess.execFile[promisify.custom] = (...call) => {
  const [command, args, options] = call;
  const probe = (command === 'bwrap' || command === '/usr/bin/sandbox-exec')
    && args?.at(-1) === 'test/acceptance.test.js' && basename(options?.cwd ?? '').startsWith('probe-');
  if (!probe) return runFile(...call);
  // Simulate the startup probe only. A real acceptance run still takes the original path.
  return process.env.TEST_CODING_DEMO_SANDBOX === 'available'
    ? Promise.resolve({ stdout: '', stderr: '' })
    : Promise.reject(Object.assign(new Error('Sandbox cannot start the test runtime'), { code: 1 }));
};

syncBuiltinESMExports();
