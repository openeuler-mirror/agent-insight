import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApplicationError } from '../../../../../packages/core/foundation/common/errors/runtime';
import { assertModelTargetAllowed, authorizeModelTarget } from '../../../../../packages/core/foundation/model-config/model-outbound-policy';

const target = (value: string) => new URL(value);
const code = (expected: string) => (error: unknown) =>
  error instanceof ApplicationError && error.definition.code === expected;
const publicHost = async () => ['93.184.216.34'];

test('model outbound policy rejects link-local and metadata targets for every caller', async () => {
  await assertModelTargetAllowed(target('https://models.example.test/v1'), { allowPrivate: false, resolveHost: publicHost });
  for (const allowPrivate of [false, true]) {
    await assert.rejects(assertModelTargetAllowed(target('https://models.example.test/v1'), {
      allowPrivate, resolveHost: async () => ['169.254.169.254'],
    }), code('MODEL_CONFIGURATION_TARGET_FORBIDDEN'));
    await assert.rejects(assertModelTargetAllowed(target('http://[fe80::1]/v1'), { allowPrivate }),
      code('MODEL_CONFIGURATION_TARGET_FORBIDDEN'));
  }
});

test('private and loopback targets require explicit permission and every DNS answer is checked', async () => {
  await assert.rejects(assertModelTargetAllowed(target('http://10.0.0.5/v1'), { allowPrivate: false }),
    code('MODEL_CONFIGURATION_TARGET_FORBIDDEN'));
  await assertModelTargetAllowed(target('http://10.0.0.5/v1'), { allowPrivate: true });
  await assertModelTargetAllowed(target('http://[::1]:8080/v1'), { allowPrivate: true });
  await assert.rejects(assertModelTargetAllowed(target('http://[::ffff:127.0.0.1]/v1'), { allowPrivate: false }),
    code('MODEL_CONFIGURATION_TARGET_FORBIDDEN'));
  await assert.rejects(assertModelTargetAllowed(target('https://mixed.example.test/v1'), {
    allowPrivate: false, resolveHost: async () => ['93.184.216.34', '10.0.0.5'],
  }), code('MODEL_CONFIGURATION_TARGET_FORBIDDEN'));
  await assertModelTargetAllowed(target('https://ipv6.example.test/v1'), {
    allowPrivate: false, resolveHost: async () => ['2606:4700:4700::1111'],
  });
  await assert.rejects(assertModelTargetAllowed(target('https://dns.example.test/v1'), {
    allowPrivate: false, resolveHost: async () => { throw new Error('DNS unavailable'); },
  }), code('MODEL_CONFIGURATION_TARGET_UNRESOLVABLE'));
});


test('model outbound authorization returns the exact addresses that passed policy', async () => {
  const url = target('https://models.example.test/v1');
  const authorized = await authorizeModelTarget(url, {
    allowPrivate: false, resolveHost: async () => ['93.184.216.34', '2606:4700:4700::1111'],
  });
  assert.equal(authorized.url, url);
  assert.deepEqual(authorized.addresses, ['93.184.216.34', '2606:4700:4700::1111']);
});
