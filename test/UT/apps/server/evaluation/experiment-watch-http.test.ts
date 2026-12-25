import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { createExperimentManagementController } from '../../../../../apps/server/src/controllers/evaluation/experiment-management';

test('ordinary experiment PATCH stops Watch for the authenticated owner', async () => {
  const experimentId = '389a091c-fac2-4b20-a943-bedfb15b0e4f';
  const context = { projectId: 'project', workspaceId: 'project', principalId: 'owner', requestId: 'request' };
  const controller = createExperimentManagementController({ readCases: async () => assert.fail('not a read') },
    async (_req, projectId, requestId) => {
      assert.equal(projectId, context.projectId);
      assert.equal(requestId, context.requestId);
      return context;
    }, undefined, {
      rename: async () => assert.fail('not a rename'),
      stopWatch: async (owner: typeof context, id: string) => {
        assert.deepEqual(owner, context);
        assert.equal(id, experimentId);
        return { watchMode: false as const };
      },
      maxBytes: 1024,
    });
  const req = Object.assign(Readable.from([Buffer.from('{"watchMode":false}')]), {
    method: 'PATCH', headers: { 'content-type': 'application/json' },
  }) as unknown as IncomingMessage;
  let status: number | undefined;
  let response: unknown;
  const res = {
    writeHead(code: number) { status = code; },
    end(body: string) { response = JSON.parse(body); },
  } as unknown as ServerResponse;
  const path = new URL('http://localhost/v1/projects/project/evaluation/experiments/' + experimentId);
  assert.equal(await controller(req, res, path, context.requestId), true);
  assert.equal(status, 200);
  assert.deepEqual(response, { watchMode: false });
});
