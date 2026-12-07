import json
import os
import secrets
import sqlite3
import subprocess
import sys
import threading
import tempfile
import unittest
from pathlib import Path
from contextlib import closing
from unittest.mock import patch

from services.storage.control import StorageError, Conflict, SQLiteControlStore
from services.storage.sqlite_network import NetworkSQLiteStore
from services.storage.sqlite_server import Handler, Server


class SQLiteNetworkTests(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        path = Path(root.name)
        token = secrets.token_hex(32)
        self.database = path / 'core.db'
        server = Server(('127.0.0.1', 0), self.database, token)
        self.addCleanup(server.server_close)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        self.config = {'endpoint': f'http://127.0.0.1:{server.server_port}', 'token': token,
                       'artifacts': str(path / 'artifacts')}
        self.store = NetworkSQLiteStore(self.config)
        self.assertEqual(self.store.migration_plan(), {'state': 'empty'})
        self.store.initialize()

    def test_business_operations_and_conflict(self):
        self.store.create_workspace('w1', 'One')
        self.store.create_identity('w1', 'a', 'skill', 'a')
        release = self.store.publish_release('w1', 'a', 'r', '1.0', {'text': 'hello'})
        self.assertEqual(json.loads(Path(release['manifest_ref']).read_text())['content'], {'text': 'hello'})
        with self.assertRaises(Conflict):
            self.store.create_workspace('w1', 'Two')
        self.store.initialize()
        with self.store.read_transaction() as con:
            self.assertEqual(con.execute('select name from workspaces where workspace_id=?', ['w1']).fetchone()['name'], 'One')

    def test_disconnect_rolls_back_and_keeps_read_snapshot(self):
        self.store.create_workspace('w1', 'One')
        with self.store.read_transaction() as reader:
            query = 'select name from workspaces where workspace_id=?'
            self.assertEqual(reader.execute(query, ['w1']).fetchone()[0], 'One')
            with self.store.transaction() as writer:
                writer.execute('update workspaces set name=? where workspace_id=?', ['Two', 'w1'])
            self.assertEqual(reader.execute(query, ['w1']).fetchone()[0], 'One')
        with self.assertRaises(RuntimeError):
            with self.store.transaction() as writer:
                writer.execute('update workspaces set name=? where workspace_id=?', ['Lost', 'w1'])
                raise RuntimeError('simulate client disconnect')
        with self.store.transaction() as check:
            self.assertEqual(check.execute(query, ['w1']).fetchone()[0], 'Two')

    def test_scoped_reads_reuse_connections_and_get_fresh_snapshots(self):
        self.store.create_workspace('w1', 'One')
        query = 'select name from workspaces where workspace_id=?'
        with self.store.reuse_read_connections():
            with self.store.read_transaction() as first:
                self.assertEqual(first.execute(query, ['w1']).fetchone()[0], 'One')
                session = first.session
                with self.store.read_transaction() as nested:
                    self.assertIsNot(nested, first)
            with self.store.transaction() as writer:
                writer.execute('update workspaces set name=? where workspace_id=?', ['Two', 'w1'])
            with self.store.read_transaction() as later:
                self.assertIs(later, first)
                self.assertNotEqual(later.session, session)
                self.assertEqual(later.execute(query, ['w1']).fetchone()[0], 'Two')
        self.assertIsNone(first.http.sock)
        self.assertIsNone(nested.http.sock)

    def test_scoped_reads_still_validate_live_schema_history(self):
        with self.assertRaises(StorageError), self.store.reuse_read_connections():
            with self.store.read_transaction():
                pass
            with closing(sqlite3.connect(self.database)) as writer:
                writer.execute("UPDATE schema_meta SET checksum='bad' WHERE version=1")
                writer.commit()
            with self.store.read_transaction():
                self.fail('reused connection read obsolete schema history')

    def test_read_scope_rejects_replacement_after_last_transaction(self):
        replacement = self.database.with_name('replacement.db')
        SQLiteControlStore(replacement).initialize()
        self.store.create_workspace('w1', 'One')

        with self.assertRaises(StorageError), self.store.reuse_read_connections():
            with self.store.read_transaction() as con:
                self.assertEqual(con.execute('SELECT COUNT(*) FROM workspaces').fetchone()[0], 1)
            os.replace(replacement, self.database)

    def test_read_scope_falls_back_on_an_older_service(self):
        dispatch = Handler.dispatch

        def legacy_dispatch(handler, data):
            data.pop('reuse_read', None)
            return dispatch(handler, data)

        with patch.object(Handler, 'dispatch', legacy_dispatch), self.store.reuse_read_connections():
            with self.store.read_transaction() as first:
                self.assertEqual(first.execute('SELECT 1').fetchone()[0], 1)
            with self.store.read_transaction() as second:
                self.assertIsNot(first, second)
                self.assertEqual(second.execute('SELECT 2').fetchone()[0], 2)

    def test_credentials_and_database_boundary(self):
        with self.assertRaises(StorageError):
            NetworkSQLiteStore({**self.config, 'token': 'wrong'}).migration_plan()
        with self.assertRaises(StorageError):
            with self.store.transaction() as con:
                con.execute('PRAGMA writable_schema=ON')

    def test_online_backup_preserves_rows_and_refuses_overwrite(self):
        self.store.create_workspace('w1', 'One')
        backup = self.database.with_name('backup.db')
        cmd = [sys.executable, '-m', 'services.storage.sqlite_server', '--backup', str(backup)]
        env = {**os.environ, 'SQLITE_DATABASE': str(self.database)}
        subprocess.run(cmd, env=env, check=True)
        self.store.create_workspace('w2', 'Two')
        self.assertNotEqual(subprocess.run(cmd, env=env, capture_output=True).returncode, 0)
        with closing(sqlite3.connect(backup)) as db:
            self.assertEqual(db.execute('select name from workspaces order by name').fetchall(), [('One',)])
