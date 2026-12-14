import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from services.storage.trace_refresh import SharedReads


class RefreshTests(unittest.TestCase):
    def test_scope_version_expiry_and_mutation(self):
        now = [0]
        reads = SharedReads(lambda:now[0])
        key = ('alice','workspace','v1')
        reads.read(key,5,lambda:[1]).append(2)
        self.assertEqual(reads.read(key,5,lambda:[]),[1])
        for other in [('bob','workspace','v1'),('alice','other','v1'),('alice','workspace','v2')]:
            self.assertEqual(reads.read(other,5,lambda:[]),[])
        now[0]=5
        self.assertEqual(reads.read(key,5,lambda:[]),[])

    def test_failures_are_never_cached(self):
        reads = SharedReads()
        with self.assertRaises(ValueError):
            reads.read('key',30,lambda:int('invalid'))
        self.assertEqual(reads.read('key',30,lambda:1),1)

    def test_inflight_only_for_records(self):
        reads = SharedReads()
        ready, release = threading.Event(),threading.Event()
        def load():
            ready.set()
            release.wait(3)
            return 1
        with ThreadPoolExecutor(2) as pool:
            first = pool.submit(reads.read,'key',0,load)
            self.assertTrue(ready.wait(2))
            second = pool.submit(reads.read,'key',0,lambda:2)
            try:
                self.assertRaises(TimeoutError,second.result,0.1)
            finally:
                release.set()
            self.assertEqual(first.result(),second.result())
        self.assertEqual(reads.read('key',0,lambda:3),3)
