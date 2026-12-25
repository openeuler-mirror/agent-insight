import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { createEvaluationConfigurationController } from '../../../../../apps/server/src/controllers/evaluation/evaluation-configuration';
import { createProjectAccess, json } from '../../../../../apps/server/src/http/shared/project-request';
import { createEvaluationConfigurationMock } from '../../../../../packages/core/evaluation/adapters/evaluation-configuration-mock';
import { createDocumentParser } from '../../../../../packages/core/foundation/common/document-parser';
import { createErrorReporter, httpStatusForError } from '../../../../../packages/core/foundation/common/errors/runtime';
import { createBootstrapAccess } from '../../../../../packages/core/project-auth/adapters/credentials/bootstrap-token';

function pdfWithText() {
  let pdf = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
  const content = 'BT /F1 12 Tf 40 160 Td (Find the customer order) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset.toString().padStart(10, '0') + ' 00000 n \n';
  });
  return new Uint8Array(Buffer.from(pdf + 'xref\n0 6\n0000000000 65535 f \n' + offsets.join('') +
    `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`, 'latin1'));
}

test('configuration REST stages a document, exposes extracted actions and separately backfills owned routing', async () => {
  let now = 0;
  const authorize = createProjectAccess(createBootstrapAccess({ projectId: 'demo', token: 'evaluation-config-test-token', principalId: 'owner' }));
  const app = createEvaluationConfigurationMock({ now: () => now });
  const controller = createEvaluationConfigurationController(app, authorize, 32 * 1024, createDocumentParser(undefined, 512 * 1024));
  const reporter = createErrorReporter({ log() {} });
  const server = createServer((req, res) => {
    void controller(req, res, new URL(req.url ?? '/', 'http://local'), 'req').then(match => {
      if (!match) json(res, 404, { code: 'ROUTE_NOT_FOUND' });
    }).catch(error => {
      const { category, response } = reporter.capture(error, { requestId: 'req', instanceId: 'test', module: 'evaluation' });
      json(res, httpStatusForError(category), response);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  async function call(path: string, expect: number, body?: object | FormData, idempotency = 'config-key') {
    const multipart = body instanceof FormData;
    const response = await fetch('http://127.0.0.1:' + addr.port + '/v1/projects/demo/evaluation/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer evaluation-config-test-token', 'Idempotency-Key': idempotency,
        ...(body && !multipart && { 'Content-Type': 'application/json' }) },
      body: body ? multipart ? body : JSON.stringify(body) : undefined,
    });
    assert.equal(response.status, expect, await response.clone().text());
    return response.json();
  }
  try {
    const form = new FormData();
    form.set('datasetType', 'combined');
    form.set('query', 'Where is this order?');
    form.set('document', new File(['# Instructions\n- Find order\n- Return status'], 'rules.md', { type: 'text/markdown' }));
    const created = await call('config/create', 202, form);
    assert.equal(created.parseStatus, 'parsing');
    now += 500;
    const done = await call('configs/' + created.id + '/status', 200);
    assert.equal(done.parseStatus, 'completed');
    assert.equal(done.extractedKeyActions[1].content, 'Find order');
    assert.equal((await call('config/backfill-routing', 403, { allUsers: true })).code, 'EVALUATION_CONFIG_BACKFILL_FORBIDDEN');
    const routing = await call('config/backfill-routing', 200, {});
    assert.equal(routing.updated, 1);
    assert.equal(routing.results[0].intent, 'Where is this order?');
    assert.equal((await call('config', 200)).items[0].routingIntent, 'Where is this order?');
    await call('config/reparse', 202, { id: created.id });
    assert.equal((await call('configs/' + created.id + '/status', 200)).parseStatus, 'parsing');
    const pdf = new FormData();
    pdf.set('datasetType', 'outcome');
    pdf.set('document', new File([pdfWithText()], 'rules.pdf', { type: 'application/pdf' }));
    const parsedPdf = await call('config/create', 202, pdf, 'pdf-config-key');
    now += 500;
    const donePdf = await call('configs/' + parsedPdf.id + '/status', 200);
    assert.equal(donePdf.extractedKeyActions[0].content, 'Find the customer order');
    pdf.set('document', new File(['invalid PDF'], 'invalid.pdf', { type: 'application/pdf' }));
    await call('config/create', 400, pdf, 'bad-pdf-config-key');
    await call('config', 200, { configs: [] });
    assert.equal((await call('config', 200)).items.length, 0);
    await call('configs/' + created.id + '/status', 404);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
