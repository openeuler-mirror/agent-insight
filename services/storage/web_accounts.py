"""Standalone Web accounts attached to existing Core principals."""
import datetime
import hashlib
import json
import os
import re

from .control import Conflict
from .iam import Forbidden, _login_name


def login_name(username):
    try:
        return _login_name(username)
    except ValueError:
        if not isinstance(username, str) or not username or len(username) > 256:
            raise ValueError('Invalid account name')
        return 'legacy_' + hashlib.sha256(username.encode()).hexdigest()


def timestamp(ms):
    if ms is None or ms == 0:
        return None
    return datetime.datetime.fromtimestamp(ms / 1000, datetime.timezone.utc).isoformat(timespec='milliseconds')


def check_verifier(value):
    if not isinstance(value, str) or not re.fullmatch(r'scrypt\$16384\$8\$1\$[A-Za-z0-9+/]{22}==\$[A-Za-z0-9+/]{86}==', value):
        raise ValueError('Unsupported account password format')
    return value


def import_password(con, owner, data, to_ms):
    password = data.get('passwordHash')
    if password:
        check_verifier(password)
    disabled = data.get('disabledAt')
    changed = data.get('passwordUpdatedAt')
    con.execute('INSERT INTO iam_web_accounts(principal_id,password_verifier,must_change_password,password_changed_ms,disabled_at_ms) VALUES(?,?,?,?,?)',
                (owner, password, int(bool(data.get('mustChangePassword'))), to_ms(changed) if changed else 0, to_ms(disabled) if disabled else None))
    if disabled:
        con.execute("UPDATE iam_principals SET status='disabled', auth_version=auth_version+1 WHERE principal_id=?", (owner,))


class WebAccounts:
    def __init__(self, controls):
        self.controls = controls
        self.control = controls.control

    def account(self, con, name):
        normalized = login_name(name)
        rows = con.execute("""SELECT r.*,p.status AS principal_status FROM platform_control_records r
            JOIN iam_principals p ON p.principal_id=r.owner_principal_id
            WHERE r.kind='user' AND r.state='active' AND (p.normalized_login_name=? OR LOWER(r.legacy_username)=? OR r.legacy_username=?)""", (normalized, normalized, name)).fetchall()
        if not rows:
            return None
        if len(rows) != 1:
            raise Conflict('Ambiguous Web account')
        row = dict(rows[0])
        record = self.controls._data(row)
        state = con.execute('SELECT * FROM iam_web_accounts WHERE principal_id=?', (row['owner_principal_id'],)).fetchone()
        disabled = state['disabled_at_ms'] if state else None
        verifier = state['password_verifier'] if state else None
        changed = state['password_changed_ms'] if state else 0
        native = con.execute('SELECT scheme,parameters_json,password_hash,changed_at_ms FROM iam_password_credentials WHERE principal_id=?', (row['owner_principal_id'],)).fetchone()
        if native and not verifier:
            params = json.loads(native['parameters_json'])
            verifier = f"{native['scheme']}${params['iterations']}${params['salt']}${native['password_hash']}"
            changed = max(changed, native['changed_at_ms'])
        return dict(record, principal=row['owner_principal_id'], passwordHash=verifier,
                    mustChangePassword=bool(state and state['must_change_password']),
                    passwordUpdatedAt=timestamp(changed),
                    disabledAt=timestamp(disabled or row['updated_at_ms']) if row['principal_status']=='disabled' else None)

    def authorize(self, con, body, token):
        authority = body.get('authority')
        action = body.get('action')
        username = body.get('username')
        if authority == 'admin':
            actor = self.controls.iam._scope(con, token)
            name = body.get('admin')
            administrators = [n.strip() for n in os.getenv('AGENT_INSIGHT_ADMIN_USERS', '').split(',') if n.strip()] or ['admin']
            if name not in administrators:
                raise Forbidden('Account administrator required')
            identity = self.account(con, name)
            if not identity or identity['username'] != name or identity['principal'] != actor.principal_id or identity['disabledAt']:
                raise Forbidden('Administrator identity differs')
            if action == 'disable' and username == name:
                raise Forbidden('Cannot disable the current administrator')
            if action in {'read', 'list', 'create', 'password', 'disable'}:
                return
        if authority == 'bootstrap' and username == 'admin' and action in {'read', 'create', 'password'}:
            return
        if authority == 'login' and action in {'read', 'rehash'}:
            return
        if authority == 'password-setup' and action == 'password' and body.get('mustChangePassword') is False:
            return
        if authority == 'organization' and action == 'create' and 'passwordHash' not in body:
            return
        raise Forbidden('Unsupported account operation')

    def dispatch(self, body, token=None):
        action = body.get('action')
        if action in ('list', 'read'):
            with self.control.read_transaction() as con:
                self.authorize(con, body, token)
                if action == 'read':
                    return self.account(con, body.get('username'))
                names = con.execute("""SELECT DISTINCT p.normalized_login_name FROM iam_principals p
                    JOIN platform_control_records r ON p.principal_id=r.owner_principal_id
                    WHERE r.kind='user' AND r.state='active' ORDER BY p.normalized_login_name""").fetchall()
                public = ('username', 'externalAccount', 'createdAt', 'disabledAt', 'passwordUpdatedAt', 'mustChangePassword')
                result = []
                for (name,) in names:
                    item = self.account(con, name)
                    result.append({**{k: item.get(k) for k in public}, 'hasPassword': bool(item['passwordHash'])})
                return result
        username = body.get('username')
        name = login_name(username)
        now = self.control.clock()
        with self.control.transaction(('bootstrap-login', name), ('platform',)) as con:
            self.authorize(con, body, token)
            account = self.account(con, username)
            if account:
                self.control.lock_keys(con, ('principal', account['principal']))
                account = self.account(con, username)
            if action == 'create':
                if account or (body['authority'] != 'bootstrap' and con.execute('SELECT 1 FROM iam_principals WHERE normalized_login_name=?', (name,)).fetchone()):
                    raise Conflict('Account already exists')
                self.controls._bootstrap_login(con, username, name, now, None)
                account = self.account(con, username)
            elif not account or account['disabledAt']:
                raise Forbidden('Active account required')
            principal = account['principal']
            if action == 'disable':
                con.execute("UPDATE iam_principals SET status='disabled',auth_version=auth_version+1,updated_at_ms=? WHERE principal_id=?", (now, principal))
                if con.execute('SELECT 1 FROM iam_web_accounts WHERE principal_id=?', (principal,)).fetchone():
                    con.execute('UPDATE iam_web_accounts SET disabled_at_ms=? WHERE principal_id=?', (now, principal))
                else:
                    con.execute('INSERT INTO iam_web_accounts(principal_id,disabled_at_ms) VALUES(?,?)', (principal, now))
            elif action != 'create' or body.get('passwordHash') is not None:
                if action != 'create' and ('expectedVersion' not in body or body['expectedVersion'] != account['passwordUpdatedAt']):
                    raise Conflict('Account password changed')
                if action == 'rehash' and (not account['passwordHash'] or not account['passwordHash'].startswith('scrypt$')):
                    raise Conflict('Legacy credential changed')
                if body.get('setupToken') and account['passwordHash'] and not account['mustChangePassword']:
                    raise Conflict('Account no longer requires password setup')
                encoded = body.get('passwordHash')
                from .iam import PASSWORD_ITERATIONS
                match = re.fullmatch(r'pbkdf2-sha256\$([0-9]+)\$([0-9a-f]{64})\$([0-9a-f]{64})', encoded or '')
                if not match or int(match[1]) != PASSWORD_ITERATIONS:
                    raise ValueError('Invalid Core password verifier')
                parameters = json.dumps({'iterations': PASSWORD_ITERATIONS, 'salt': match[2]})
                native = con.execute('SELECT credential_version FROM iam_password_credentials WHERE principal_id=?', (principal,)).fetchone()
                if native:
                    con.execute('UPDATE iam_password_credentials SET scheme=?,password_hash=?,parameters_json=?,credential_version=credential_version+1,changed_at_ms=? WHERE principal_id=?', ('pbkdf2-sha256', match[3], parameters, now, principal))
                else:
                    con.execute('INSERT INTO iam_password_credentials VALUES(?,?,?,?,1,?)', (principal, match[3], 'pbkdf2-sha256', parameters, now))
                old = con.execute('SELECT password_changed_ms FROM iam_web_accounts WHERE principal_id=?', (principal,)).fetchone()
                changed = now if not account['passwordUpdatedAt'] else max(now, int(datetime.datetime.fromisoformat(account['passwordUpdatedAt']).timestamp()*1000)+1)
                must_change = int(account['mustChangePassword'] if action == 'rehash' else body.get('mustChangePassword') is True)
                if old:
                    con.execute('UPDATE iam_web_accounts SET password_verifier=NULL,must_change_password=?,password_changed_ms=? WHERE principal_id=?', (must_change, changed, principal))
                else:
                    con.execute('INSERT INTO iam_web_accounts(must_change_password,password_changed_ms,principal_id) VALUES(?,?,?)', (must_change, changed, principal))
                if action != 'rehash':
                    con.execute('UPDATE iam_sessions SET revoked_at_ms=? WHERE principal_id=? AND revoked_at_ms IS NULL', (now, principal))
            return self.account(con, username)
