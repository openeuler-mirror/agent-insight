"""Share identical fact reads only after each caller has obtained its own grant."""
from collections import OrderedDict
from concurrent.futures import Future
from contextvars import ContextVar
import json
import threading
import time

metrics = ContextVar('trace_list_metrics', default=None)


def measure(**fields):
    current = metrics.get()
    if current is not None:
        current.update(fields)


class SharedReads:
    def __init__(self, clock=time.monotonic):
        self.clock = clock
        self.lock = threading.Lock()
        self.pending = {}
        self.cache = OrderedDict()

    def read(self, key, ttl, load):
        with self.lock:
            hit = self.cache.get(key)
            if hit and hit[0] > self.clock():
                self.cache.move_to_end(key)
                measure(shared='cached')
                return json.loads(hit[1])
            future = self.pending.get(key)
            leader = future is None
            if leader:
                future = self.pending[key] = Future()
        if not leader:
            measure(shared='joined')
            return future.result()
        try:
            value = load()
            if ttl:
                encoded = json.dumps(value, ensure_ascii=False, allow_nan=False).encode()
                if len(encoded) <= 128 * 1024:
                    with self.lock:
                        self.cache[key] = (self.clock()+ttl, encoded)
                        if len(self.cache) > 128:
                            self.cache.popitem(last=False)
            future.set_result(value)
            return value
        except BaseException as error:
            future.set_exception(error)
            raise
        finally:
            with self.lock:
                self.pending.pop(key, None)


shared_reads = SharedReads()
