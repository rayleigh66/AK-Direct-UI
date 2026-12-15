"""Run with python3 -B scripts/v1/test_uat.py. Only --docker starts a stack."""
import copy
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

import uat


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


def login(account, role, dismissed):
    old = 'aoking_csrf=' + 'x' * 40 + '; aoking_session=invalid'
    data, headers = uat.request('/api/auth/csrf', headers={'Cookie': old})
    token = json.loads(data)['csrfToken']
    uat.require(token != 'x' * 40, 'Foreign CSRF cookie was imported.')
    uat.require(headers['Set-Cookie'].startswith('uat_aoking_csrf='), 'Missing CSRF namespace.')
    auth = {'X-CSRF-Token': token, 'Cookie': old + '; uat_aoking_csrf=' + token}
    data, headers = uat.request('/api/auth/login', account, auth)
    user = json.loads(data)['user']
    uat.require(user['type'] == role and user['mustChangePassword']
                and user['passwordReminderDismissed'] is dismissed, 'Unexpected login or reminder.')
    cookies = headers.get_all('Set-Cookie')
    uat.require(all(cookie.startswith('uat_aoking_') for cookie in cookies), 'Cookie namespace.')
    auth['Cookie'] = old + '; ' + '; '.join(item.split(';', 1)[0] for item in cookies)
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
