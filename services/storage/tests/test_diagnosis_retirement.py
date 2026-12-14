import json
import threading
import unittest
import urllib.error
import urllib.request

from services.storage.tests import test_trace_transfer as fixture
from services.storage.trace_service import TraceRuntime, create_server


class DiagnosisRetirementTests(unittest.TestCase):
    setUp = fixture.TraceTransferTests.setUp

    def server(self):
        runtime = TraceRuntime(self.control, self.facts, cursor_secret=b'retirement-test-cursor-secret-32-bytes', default_workspace='w')
        server = create_server(runtime)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return server

    def request(self, server, path, method='POST', body=None, authenticated=True):
        headers = {'Content-Type': 'application/json'}
        if authenticated:
            headers['Authorization'] = 'Bearer ' + self.token
        request = urllib.request.Request('http://127.0.0.1:' + str(server.server_port) + path,
                                        data=json.dumps(body or {}).encode() if method != 'GET' else None,
                                        headers=headers, method=method)
        try:
            response = urllib.request.urlopen(request, timeout=10)
        except urllib.error.HTTPError as error:
            response = error
        with response:
            return response.status, json.load(response)

    def test_retired_report_and_conversation_endpoints_cannot_create_new_work(self):
        server = self.server()
        for path in ('/v1/compat/fault/diagnosis/session', '/v1/compat/fault/diagnosis/begin',
                     '/v1/compat/observe/reports/agent-debug', '/v1/compat/observe/reports/skills-analysis'):
            for method in ('GET', 'POST'):
                status, value = self.request(server, path, method)
                self.assertEqual(status, 410, (path, method, value))
                self.assertEqual(value['code'], 'DIAGNOSIS_RETIRED')
        with self.control.read_transaction() as con:
            self.assertEqual(con.execute('SELECT count(*) FROM diagnostic_report_runs').fetchone()[0], 0)
            self.assertEqual(con.execute('SELECT count(*) FROM trace_diagnosis_sessions').fetchone()[0], 0)

    def test_legacy_generator_is_rejected_while_current_generator_requires_attestation(self):
        server = self.server()
        for action in ('preview', 'submit', 'lookup_submission'):
            status, value = self.request(server, '/v1/compat/diagnosis-runs', body={'action': action})
            self.assertEqual(status, 410, value)
        status, value = self.request(server, '/v1/compat/diagnosis-runs', body={
            'action': 'preview', 'generator': 'agent-debug-diagnosis:report', 'source_kind': 'experiment'})
        self.assertEqual(status, 403, value)
        self.assertEqual(self.request(server, '/v1/compat/fault/diagnosis/session', authenticated=False)[0], 401)
