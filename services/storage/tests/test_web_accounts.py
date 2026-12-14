import hashlib
import tempfile
import unittest
from pathlib import Path

from services.storage.control import Conflict, SQLiteControlStore
from services.storage.iam import Forbidden, Unauthorized, PASSWORD_ITERATIONS
from services.storage.platform_controls import PlatformControls
from services.storage.web_accounts import WebAccounts


def verifier(password):
    salt = b'x'*32
    digest = hashlib.pbkdf2_hmac('sha256',password.encode(),salt,PASSWORD_ITERATIONS).hex()
    return f'pbkdf2-sha256${PASSWORD_ITERATIONS}${salt.hex()}${digest}'


class AccountTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        core = SQLiteControlStore(Path(tmp.name)/'test.db')
        core.initialize()
        self.accounts = WebAccounts(PlatformControls(core))
        self.iam = self.accounts.controls.iam
        self.admin = self.accounts.dispatch({'authority':'bootstrap','username':'admin','action':'create'})

    def admin_action(self, action, **values):
        return self.accounts.dispatch(dict(authority='admin',admin='admin',action=action,**values),self.admin['apiKey'])

    def test_setup_reset_and_disable_are_checked_in_core(self):
        account = self.admin_action('create', username='alice', passwordHash=verifier('temporary password'), mustChangePassword=True)
        with self.assertRaises(Unauthorized): self.iam.login('alice','temporary password')
        self.assertTrue(account['mustChangePassword'])
        self.assertTrue(any(row['username']=='alice' and row['hasPassword'] and 'passwordHash' not in row and 'apiKey' not in row for row in self.admin_action('list')))
        change = dict(action='password', authority='password-setup', username='alice', expectedVersion=account['passwordUpdatedAt'], passwordHash=verifier('new password'), mustChangePassword=False, setupToken=True)
        changed = self.accounts.dispatch(change)
        self.assertFalse(changed['mustChangePassword'])
        session = self.iam.login('alice','new password')
        with self.assertRaises(Conflict): self.accounts.dispatch(change)
        self.admin_action('password', username='alice', expectedVersion=changed['passwordUpdatedAt'], passwordHash=verifier('temporary reset'), mustChangePassword=True)
        with self.assertRaises(Unauthorized): self.iam.scope(session)
        self.assertEqual(self.iam.scope(account['apiKey']).principal_id,account['principal'])
        with self.assertRaises(Forbidden): self.accounts.dispatch(dict(authority='admin',admin='admin',action='list'),account['apiKey'])
        with self.assertRaises(Forbidden): self.admin_action('disable',username='admin')
        self.admin_action('disable',username='alice')
        with self.assertRaises(Unauthorized): self.iam.scope(account['apiKey'])
