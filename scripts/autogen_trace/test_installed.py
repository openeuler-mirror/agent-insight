"""Verify the installed wheel and CLI from a MAS directory with no source files."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

from opentelemetry.proto.collector.trace.v1.trace_service_pb2 import ExportTraceServiceRequest


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--python', default=sys.executable)
    args = parser.parse_args()
    python = Path(args.python).absolute()
    scripts = subprocess.check_output([str(python), '-I', '-c',
        'import sysconfig; print(sysconfig.get_path("scripts"))'], text=True).strip()
    cli = Path(scripts) / ('agent-insight-autogen-demo.exe' if os.name == 'nt' else 'agent-insight-autogen-demo')
    batches = []
    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            assert self.path == '/api/ingest/otel/v1/traces'
            assert self.headers['x-witty-api-key'] == 'package-test-key'
            body = ExportTraceServiceRequest()
            body.ParseFromString(self.rfile.read(int(self.headers['Content-Length'])))
            batches.append(body)
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b'{}')
        def log_message(self, *unused):
            pass
    server = HTTPServer(('127.0.0.1', 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        with tempfile.TemporaryDirectory(prefix='mas-installed-') as directory:
            path = Path(directory)
            (path / '.env').write_text(f'AGENT_INSIGHT_URL=http://127.0.0.1:{server.server_port}\nAGENT_INSIGHT_API_KEY=package-test-key\n')
            env = {k: v for k, v in os.environ.items() if k not in ('PYTHONPATH', 'AGENT_INSIGHT_URL', 'AGENT_INSIGHT_API_KEY', 'AGENT_INSIGHT_TRACE_ENDPOINT')}
            env["NO_PROXY"] = env["no_proxy"] = "127.0.0.1,localhost,::1"
            check = 'from pathlib import Path; import sysconfig, agent_insight_autogen as a; assert Path(a.__file__).parent == Path(sysconfig.get_path("purelib")); assert callable(a.create_assistant_agent); print("installed import: PASS")'
            result = subprocess.run([str(python), '-I', '-c', check], cwd=path, env=env, capture_output=True, text=True, timeout=30)
            assert result.returncode == 0, result.stderr
            result = subprocess.run([str(cli)], cwd=path, env=env, capture_output=True, text=True, timeout=60)
            assert result.returncode == 0, result.stderr
            assert 'Reviewed' in result.stdout
            assert sorted(p.name for p in path.iterdir()) == ['.env'], 'Demo required or created source files'
    finally:
        server.shutdown()
        server.server_close()
        thread.join()
    spans = [s for batch in batches for r in batch.resource_spans for scope in r.scope_spans for s in scope.spans]
    def attrs(span):
        return {a.key: a.value.string_value or a.value.bool_value for a in span.attributes}
    roots = [s for s in spans if attrs(s).get('agent.insight.span.kind') == 'workflow']
    assert len(roots) == 1, [(s.name, attrs(s)) for s in spans]
    assert json.loads(attrs(roots[0])['output.value'])['content'] == 'Reviewed'
    assert len([s for s in spans if attrs(s).get('agent.insight.span.kind') == 'llm']) == 2
    print('PASS: installed module, source-free MAS directory, .env, installed CLI, authenticated OTLP HTTP, 2 model spans')


if __name__ == '__main__':
    main()
