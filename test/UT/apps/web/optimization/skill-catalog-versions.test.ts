import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  adjacentSkillVersions, compareSkillVersions, optimizationVerificationLabel, skillCatalogVersionLabel, skillVersionFileChange, toggleSkillVersionSelection,
} from '../../../../../apps/web/src/lib/modules/optimization/skill-catalog-versions';

test('version navigation follows catalog order without moving outside the ends', () => {
  const versions = [10, 8, 5, 2].map(version => ({ version }));
  assert.deepEqual(adjacentSkillVersions(versions, 8), { older: 5, newer: 10 });
  assert.deepEqual(adjacentSkillVersions(versions, 10), { older: 8, newer: undefined });
  assert.deepEqual(adjacentSkillVersions(versions, 2), { older: undefined, newer: 5 });
  assert.deepEqual(adjacentSkillVersions(versions, 3), { older: undefined, newer: undefined });
  assert.equal(skillCatalogVersionLabel({ version: 5, semanticVersion: '1.0.3' }), 'v1.0.3');
  assert.equal(skillCatalogVersionLabel({ version: 5 }), 'v5');
});

test('the optimization verification badge never infers a pass from an external activation check', () => {
  const version = { version:5, createdAt:'2026-12-22T10:00:00Z' };
  const external = { status:'passed' as const, verifiedBy:'qa', verifiedAt:version.createdAt };
  assert.equal(optimizationVerificationLabel({ ...version, externalVerification:external }), undefined);
  assert.equal(optimizationVerificationLabel({ ...version, optimizationVerification:'manual', externalVerification:external }),
    'optimization.experiments.manualVerified');
  assert.equal(optimizationVerificationLabel({ ...version, optimizationVerification:'platform', externalVerification:{ status:'pending' } }),
    'optimization.experiments.platformVerified');
});

test('comparison selects two distinct versions and evicts the oldest selection', () => {
  const first = toggleSkillVersionSelection([], 8);
  const second = toggleSkillVersionSelection(first, 2);
  assert.deepEqual(toggleSkillVersionSelection(second, 5), [2, 5]);
  assert.deepEqual(toggleSkillVersionSelection(second, 8), [2]);
  assert.deepEqual(second, [8, 2]);
  assert.deepEqual(compareSkillVersions(second), [2, 8]);
  assert.equal(compareSkillVersions(first), undefined);
  assert.equal(compareSkillVersions([8, 8]), undefined);
});

test('version comparison distinguishes an empty file from an absent file', () => {
  assert.equal(skillVersionFileChange(undefined, ''), 'added');
  assert.equal(skillVersionFileChange('', undefined), 'deleted');
  assert.equal(skillVersionFileChange('', ''), 'unchanged');
  assert.equal(skillVersionFileChange(undefined, undefined), 'unchanged');
  assert.equal(skillVersionFileChange('before', 'after'), 'modified');
});
