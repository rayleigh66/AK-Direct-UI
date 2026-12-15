"""Run with python3 -B scripts/v1/test_uat.py. Only --docker starts a stack."""
import base64
import copy
import hashlib
import hmac
import json
import os
from pathlib import Path
import struct
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

import uat

# --- RFC 6238 TOTP for the real P09 internal second factor -----------------
# The secret always comes from a real POST /api/auth/mfa/enroll/start response;
# this is the same RFC 6238 SHA-1 / 6-digit / 30-second algorithm as the server
# and authenticator apps. There is no fixed secret or bypass.
TOTP_PERIOD = 30
TOTP_SECRETS = {}
TOTP_LAST_STEP = {}


def totp_time_step(now=None):
    return int((time.time() if now is None else now) // TOTP_PERIOD)


def totp_code(secret, step):
    key = base64.b32decode(secret.upper() + '=' * ((8 - len(secret) % 8) % 8))
    digest = hmac.new(key, struct.pack('>Q', step), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    value = struct.unpack('>I', digest[offset:offset + 4])[0] & 0x7FFFFFFF
    return f'{value % 1000000:06d}'


def next_totp_code(secret, account_key):
    """Earliest code the server accepts given strict replay protection (±1)."""
    last = TOTP_LAST_STEP.get(account_key, -1)
    now = totp_time_step()
    target = max(now, last + 1)
    if target > now + 1:
        delay = (target - 1) * TOTP_PERIOD - time.time() + 0.35
        if delay > 0:
            time.sleep(delay)
        now = totp_time_step()
        target = max(now, last + 1)
    return totp_code(secret, target), target


class Isolation(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        with patch.dict(os.environ, {'COMPOSE_FILE': '/invalid', 'WEB_PORT': '1',
                    'DATABASE_URL': 'invalid', 'DOCKER_HOST': 'invalid', 'VITE_REAL_AUTH': 'false'}):
            self.stack = uat.Stack()
        self.stack.keyfile = Path(directory.name) / 'secret'
        self.keys = uat.read_keys(self.stack.keyfile, True)
        self.stack.env.update(self.stack.environment(self.keys))
        self.model = json.loads(self.stack.compose('config', '--format', 'json'))

    def test_key_file(self):
        self.assertEqual(self.keys, uat.read_keys(self.stack.keyfile, True))
        self.stack.keyfile.chmod(0o644)
        with self.assertRaises(RuntimeError):
            uat.read_keys(self.stack.keyfile, False)
        self.stack.keyfile.chmod(0o600)
        with self.stack.keyfile.open('a') as stream:
            stream.write('DATABASE_URL=invalid\n')
        with self.assertRaises(RuntimeError):
            uat.read_keys(self.stack.keyfile, False)

    def test_no_host_overrides(self):
        self.stack.validate(self.model)
        self.assertNotIn('COMPOSE_FILE', self.stack.env)
        self.assertNotIn('DOCKER_HOST', self.stack.env)
        self.assertEqual(self.model['services']['web']['ports'][0]['published'], '8088')

    def test_configuration_rejected(self):
        for path, value in [
            ('services.api.environment.DATABASE_URL', 'invalid'),
            ('services.migrate.environment.MIGRATION_DATABASE_URL', 'invalid'),
            ('services.db.ports', [{}]),
            ('services.web.ports', [{'host_ip': '0.0.0.0', 'target': 80, 'published': '8088'}]),
            ('services.web.build.args.VITE_REAL_AUTH', 'false'),
            ('services.api.image', 'stale'),
            ('services.api.environment.MIGRATION_DATABASE_URL', 'invalid'),
            ('services.api.environment.SECURITY_ENCRYPTION_KEY', 'invalid'),
            ('services.api.environment.INTERNAL_SESSION_IDLE_HOURS', '2'),
            ('networks.private.internal', False),
            ('volumes.postgres_data.name', 'foreign'),
            ('volumes.media_data.external', True),
            ('name', 'foreign'),
        ]:
            model = copy.deepcopy(self.model)
            fields = path.split('.')
            cursor = model
            for key in fields[:-1]:
                cursor = cursor[key]
            cursor[fields[-1]] = value
            with self.subTest(path=path), self.assertRaises(RuntimeError):
                self.stack.validate(model)

    def test_nonempty_host_volume_is_not_adopted(self):
        mocked = ['', self.stack.project + '_postgres_data', '[{"Labels": {}}]']
        with patch.object(self.stack, 'docker', side_effect=mocked), self.assertRaises(RuntimeError):
            self.stack.resources()

    def test_unique_accounts(self):
        first, second = uat.new_accounts(), uat.new_accounts()
        for role, credentials in first.items():
            self.assertGreaterEqual(len(credentials['password']), 15)
            self.assertNotEqual(credentials['password'], second[role]['password'])

    def test_totp_rfc6238_vector(self):
        # RFC 6238 Appendix B test secret "12345678901234567890", T=59s.
        secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'
        self.assertEqual(totp_code(secret, totp_time_step(59)), '287082')
        self.assertEqual(totp_code(secret, totp_time_step(1111111109)), '081804')

    def test_environment_requires_security_key_and_half_hour_idle(self):
        self.assertEqual(len(self.keys), len(uat.ENV_KEYS))
        self.assertEqual(self.model['services']['api']['environment']['SECURITY_ENCRYPTION_KEY'],
                         self.stack.env['SECURITY_ENCRYPTION_KEY'])
        self.assertEqual(self.model['services']['api']['environment']['INTERNAL_SESSION_IDLE_HOURS'], '0.5')


def merge_cookies(auth, old, headers, jar):
    cookies = headers.get_all('Set-Cookie') or []
    uat.require(all(cookie.startswith('uat_aoking_') for cookie in cookies), 'Cookie namespace.')
    for item in cookies:
        pair = item.split(';', 1)[0]
        jar[pair.split('=', 1)[0]] = pair
    auth['Cookie'] = old + '; ' + '; '.join(jar.values())


def login(account, role, dismissed):
    old = 'aoking_csrf=' + 'x' * 40 + '; aoking_session=invalid'
    data, headers = uat.request('/api/auth/csrf', headers={'Cookie': old})
    token = json.loads(data)['csrfToken']
    uat.require(token != 'x' * 40, 'Foreign CSRF cookie was imported.')
    uat.require(headers['Set-Cookie'].startswith('uat_aoking_csrf='), 'Missing CSRF namespace.')
    jar = {'uat_aoking_csrf': 'uat_aoking_csrf=' + token}
    auth = {'X-CSRF-Token': token, 'Cookie': old + '; ' + jar['uat_aoking_csrf']}
    data, headers = uat.request('/api/auth/login', account, auth)
    body = json.loads(data)
    merge_cookies(auth, old, headers, jar)
    if role == 'internal':
        # P09: real TOTP enrollment on first login, then a real TOTP challenge.
        mfa = body.get('mfa') or {}
        state = mfa.get('state')
        if state == 'enrollment_required':
            data, headers = uat.request('/api/auth/mfa/enroll/start', {}, auth)
            secret = json.loads(data)['secret']
            code, step = next_totp_code(secret, account['username'])
            data, headers = uat.request('/api/auth/mfa/enroll/verify', {'code': code}, auth)
            TOTP_LAST_STEP[account['username']] = step
            TOTP_SECRETS[account['username']] = secret
            body = json.loads(data)
            uat.require(len(body.get('recoveryCodes') or []) == 10, 'Recovery codes missing.')
            merge_cookies(auth, old, headers, jar)
        elif state == 'verify_required':
            secret = TOTP_SECRETS.get(account['username'])
            uat.require(bool(secret), 'Missing TOTP secret for returning internal login.')
            code, step = next_totp_code(secret, account['username'])
            data, headers = uat.request('/api/auth/mfa/verify', {'code': code}, auth)
            TOTP_LAST_STEP[account['username']] = step
            body = json.loads(data)
            merge_cookies(auth, old, headers, jar)
        else:
            uat.require(False, 'Unexpected internal MFA response state.')
    user = body['user']
    uat.require(user['type'] == role and user['mustChangePassword']
                and user['passwordReminderDismissed'] is dismissed, 'Unexpected login or reminder.')
    uat.request('/api/auth/session', headers=auth)
    if not dismissed:
        uat.request('/api/auth/dismiss-password-reminder', {}, auth)
    uat.request('/api/auth/logout', {}, auth)
    uat.request('/api/auth/session', headers=auth, expected=401)


def docker_test():
    stack = uat.Stack(testing=True)
    stack.up()
    try:
        accounts = stack.bootstrap()
        try:
            stack.bootstrap()
        except RuntimeError as exc:
            uat.require('UAT bootstrap failed' in str(exc), 'Unexpected bootstrap failure.')
        else:
            raise RuntimeError('Duplicate bootstrap succeeded.')
        for key, role in [('admin', 'internal'), ('customer', 'customer')]:
            login(accounts[key], role, False)
        stack.compose('stop', 'web', 'api', 'db')
        stack.up()
        for key, role in [('admin', 'internal'), ('customer', 'customer')]:
            login(accounts[key], role, True)
        print('Verified both real logins, isolated cookies, reminders, restart and bootstrap guard.')
    finally:
        stack.prepare(False)
        stack.compose('stop', 'web', 'api', 'db')


if __name__ == '__main__':
    if sys.argv[1:] == ['--docker']:
        docker_test()
    else:
        unittest.main()
