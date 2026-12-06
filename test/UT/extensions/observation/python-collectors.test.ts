import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { test } from 'node:test';

const root = resolve('test/UT/extensions/observation');
const suites = [
  { framework: 'Hermes', directory: root, pattern: 'test_hermes_distribution.py' },
  { framework: 'JiuwenSwarm', directory: root, pattern: 'test_jiuwen_distribution.py' },
  { framework: 'LlamaIndex', directory: root, pattern: 'test_llamaindex_distribution.py',
    modulePath: resolve('extensions/observation/agent-runtimes/llamaindex') },
  { framework: 'QwenPaw', directory: resolve(root, 'qwenpaw'), pattern: 'installer_test.py' },
  { framework: 'xiaoO', directory: resolve(root, 'xiaoo'), pattern: '*_test.py' },
];
const canRun = process.platform !== 'win32' &&
  spawnSync('python3', ['-I', '-c', 'import sys; raise SystemExit(sys.version_info < (3, 11))']).status === 0;

for (const { framework, directory, pattern, modulePath } of suites) {
  test(framework + ' Python collector regression suite', {
    skip: canRun ? false : 'The collector tests require Bash and Python 3.11 or later.',
    timeout: 30_000,
  }, () => {
    const result = spawnSync('python3', ['-B', '-m', 'unittest', 'discover', '-s', directory, '-p', pattern], {
      encoding: 'utf8',
      timeout: 25_000,
      ...(modulePath && { env: { ...process.env, PYTHONPATH: modulePath } }),
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout + result.stderr, /Ran [1-9][0-9]* tests?/);
  });
}
