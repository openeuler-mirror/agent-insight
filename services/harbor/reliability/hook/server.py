"""Optional authenticated loopback transport for non-Python host bridges."""
from collections import OrderedDict
import hashlib
import json
import secrets
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


class HookServer:
    """Expose one run's Hook runtime without a benchmark or permanent daemon."""
    def __init__(self, runtime):
        self.runtime = runtime
        self.token = secrets.token_urlsafe(32)
        self.responses = OrderedDict()
        self.transport_lock = threading.RLock()
        owner = self
        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def do_POST(self):
                """Frame one authenticated event response and close the connection explicitly."""
                self.connection.settimeout(10)
                if self.path != "/event" or self.headers.get("Authorization") != "Bearer " + owner.token:
                    self.send_error(403)
                    return
                try:
                    length = int(self.headers.get("Content-Length", "0"))
                    if not 0 < length <= 8 * 1024 * 1024:
                        raise ValueError("Invalid event size")
                    event = json.loads(self.rfile.read(length))
                    body = owner.response_for(event)
                    self.send_response(200)
                except (ValueError,KeyError,TypeError) as error:
                    body = json.dumps({"error":str(error)}).encode()
                    self.send_response(400)
                self.send_header("Connection", "close")
                self.close_connection = True
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            def log_message(self, *args):
                pass
        self.server = ThreadingHTTPServer(("127.0.0.1",0),Handler)
        self.thread = threading.Thread(target=self.server.serve_forever,daemon=True)
        self.url = f"http://127.0.0.1:{self.server.server_port}/event"

    def response_for(self, event):
        """Replay transport retries atomically without repeating decisions or evidence events."""
        if not isinstance(event, dict):
            raise ValueError("Hook event must be an object")
        request_id = event.get("request_id")
        if request_id is not None and (not isinstance(request_id, str) or not 1 <= len(request_id) <= 128):
            raise ValueError("Invalid transport request ID")
        fingerprint = hashlib.sha256(json.dumps(event, sort_keys=True, allow_nan=False).encode()).hexdigest()
        with self.transport_lock:
            if request_id in self.responses:
                previous, response = self.responses[request_id]
                if previous != fingerprint:
                    raise ValueError("Transport request ID reused with different content")
                self.responses.move_to_end(request_id)
                return response
            response = json.dumps(self.runtime.dispatch(event), ensure_ascii=False, allow_nan=False).encode()
            if request_id is not None:
                self.responses[request_id] = (fingerprint, response)
                if len(self.responses) > 2048:
                    self.responses.popitem(last=False)
            return response

    def __enter__(self):
        """Start the per-run endpoint before launching the host process."""
        self.thread.start()
        return self

    def __exit__(self, *args):
        """Stop accepting events and release the endpoint after host finalization."""
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=5)
