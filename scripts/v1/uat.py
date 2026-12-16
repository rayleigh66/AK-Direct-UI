#!/usr/bin/env python3
"""Local UAT for macOS/Linux. No positional host, database or project overrides."""
import argparse
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import secrets
import socket
import stat
import string
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = ROOT / 'scripts/v1'
PROJECT = 'aoking-direct-v1-uat'
PORT = 8088
LABEL = 'com.aoking.direct.uat'
SERVICES = ('db', 'migrate', 'api', 'web')
ENV_KEYS = ('UAT_INSTANCE', 'POSTGRES_PASSWORD', 'RUNTIME_DB_PASSWORD',
            'SECURITY_ENCRYPTION_KEY')
SAFE_ENV = ('PATH', 'HOME', 'USER', 'LOGNAME', 'TMPDIR', 'LANG', 'LC_ALL')
DB = 'direct_v1_uat'
OWNER = 'direct_uat_owner'
RUNTIME = 'direct_uat_runtime'


def require(value, message):
    if not value:
        raise RuntimeError(message)


def fingerprint():
    digest = hashlib.sha256()
    paths = ['package.json', 'package-lock.json', '.dockerignore', 'docker-compose.yml',
             'Dockerfile.web', 'index.html', 'tsconfig.json', 'vite.config.ts', 'deploy/Caddyfile',
             'apps/api/Dockerfile', 'apps/api/docker-entrypoint.sh', 'apps/api/tsconfig.json',
             'scripts/v1/uat.compose.yml', 'scripts/v1/UAT.Caddyfile']
    for directory in ('src', 'apps/api/src', 'apps/api/migrations'):
        paths.extend(str(p.relative_to(ROOT)) for p in (ROOT / directory).rglob('*')
                     if p.is_file() and p.name != '.DS_Store')
    for path in sorted(paths):
        digest.update(path.encode() + b'\0' + hashlib.sha256((ROOT / path).read_bytes()).digest())
    return digest.hexdigest()[:20]


def read_keys(path, create):
    if create and not path.exists():
        with path.open('x', encoding='ascii') as file:
            os.fchmod(file.fileno(), 0o600)
            for name in ENV_KEYS:
                file.write(f'{name}={secrets.token_hex(32)}\n')
    meta = path.lstat()
    require(stat.S_ISREG(meta.st_mode) and meta.st_uid == os.getuid()
            and meta.st_nlink == 1 and meta.st_mode & 0o777 == 0o600,
            'UAT key file must be a private, owner-only 0600 regular file.')
    lines = path.read_text(encoding='ascii').splitlines()
    require(len(lines) == len(ENV_KEYS) and all(re.fullmatch(name + '=[0-9a-f]{64}', line)
            for name, line in zip(ENV_KEYS, lines)), 'Unexpected UAT key file format.')
    keys = dict(line.split('=') for line in lines)
    require(len(set(keys.values())) == len(keys), 'Duplicate UAT keys.')
    return keys


def request(path, body=None, headers=None, expected=200):
    # No shell, redirects, proxy settings, or system/browser cookie jar.
    conn = http.client.HTTPConnection('127.0.0.1', PORT, timeout=10)
    try:
        conn.request('GET' if body is None else 'POST', path,
                     None if body is None else json.dumps(body),
                     {'Content-Type': 'application/json', **(headers or {})})
        response = conn.getresponse()
        require(response.status == expected, f'{path} returned HTTP {response.status}.')
        return response.read(), response.headers
    finally:
        conn.close()


def new_accounts():
    def password():
        groups = (string.ascii_uppercase, string.ascii_lowercase, string.digits, '!@#$%&*')
        chars = [secrets.choice(group) for group in groups]
        chars.extend(secrets.choice(''.join(groups)) for _ in range(24))
        secrets.SystemRandom().shuffle(chars)
        return ''.join(chars)

    return {
        'admin': {'username': f'uat-{secrets.token_hex(5)}@example.test', 'password': password()},
        'customer': {'username': f'AK{secrets.randbelow(1000000):06}A', 'password': password()},
    }


class Stack:
    def __init__(self, testing=False):
        # A verification run must always start empty without clearing any prior volume.
        suffix = '-check-' + secrets.token_hex(4) if testing else ''
        self.project = PROJECT + suffix
        self.keyfile = ROOT / ('.env.v1-uat' + suffix)
        self.env = {name: os.environ[name] for name in SAFE_ENV if name in os.environ}
        self.version = fingerprint()

    def docker(self, *args, stdin=None, error='Docker command failed'):
        result = subprocess.run(['docker', *args], cwd=ROOT, env=self.env, input=stdin,
                                capture_output=True, text=True)
        if result.returncode:
            # Compose diagnostics can include the entire resolved environment.
            # Do not print them, even on a failed bootstrap.
            raise RuntimeError(f'{error} (exit {result.returncode}).')
        return result.stdout.strip()

    def compose(self, *args, **options):
        return self.docker('compose', '-p', self.project, '--env-file', str(self.keyfile),
                           '-f', 'docker-compose.yml', '-f', 'scripts/v1/uat.compose.yml',
                           *args, **options)

    def environment(self, keys):
        return {
            **keys,
            'POSTGRES_DB': DB, 'POSTGRES_USER': OWNER, 'RUNTIME_DB_USER': RUNTIME,
            'MIGRATION_DATABASE_URL': f"postgres://{OWNER}:{keys['POSTGRES_PASSWORD']}@db:5432/{DB}",
            'DATABASE_URL': f"postgres://{RUNTIME}:{keys['RUNTIME_DB_PASSWORD']}@db:5432/{DB}",
            'WEB_PORT': str(PORT), 'VITE_REAL_AUTH': 'true', 'COOKIE_SECURE': 'false',
            'INTERNAL_SESSION_IDLE_HOURS': '0.5', 'ORDER_NUMBER_TIME_ZONE': 'UTC',
            'SECURITY_ENCRYPTION_KEY': keys['SECURITY_ENCRYPTION_KEY'],
            **{f'{service.upper()}_IMAGE': f'{self.project}-{service}:{self.version}'
               for service in ('api', 'web', 'migrate')},
        }

    def validate(self, model):
        svc = model['services']
        require(model['name'] == self.project and set(svc) == set(SERVICES),
                'Unexpected project or service.')
        resources = {**model['volumes'], **model['networks']}
        require(set(resources) == {'postgres_data', 'media_data', 'private', 'loopback'}
                and model['networks']['private']['internal'], 'Unexpected networks or volumes.')
        for key, resource in resources.items():
            require(resource['name'] == f'{self.project}_{key}' and not resource.get('external')
                    and not resource.get('driver_opts') and resource.get('driver', 'local') == 'local',
                    'External or renamed Docker resource.')
        for resource in [*resources.values(), *svc.values()]:
            require(resource['labels'][LABEL] == self.env['UAT_INSTANCE'], 'Missing UAT label.')
        for name, service in svc.items():
            require(not service.get('network_mode') and not service.get('privileged')
                    and not service.get('extra_hosts') and not service.get('container_name'),
                    'Unsafe UAT service override.')
            expected = {'private', 'loopback'} if name == 'web' else {'private'}
            require(set(service['networks']) == expected, 'Unexpected UAT service network.')
            if name != 'db':
                require(service['image'] == self.env[name.upper() + '_IMAGE']
                        and service['build']['context'] == str(ROOT), 'Unexpected build or image.')
            if name != 'web':
                require(not service.get('ports'), 'An internal port would be exposed.')
        port, = svc['web']['ports']
        require(port['host_ip'] == '127.0.0.1' and str(port['published']) == str(PORT)
                and int(port['target']) == 80, 'Web port must be 127.0.0.1:8088.')
        require(str(svc['web']['build']['args']['VITE_REAL_AUTH']).lower() == 'true',
                'The UAT build must use Real auth.')
        require(not svc['migrate'].get('volumes'), 'Unexpected migration mount.')
        for name, mount, target in [('db', 'postgres_data', '/var/lib/postgresql/data'),
                                   ('api', 'media_data', '/app/media')]:
            volume, = svc[name]['volumes']
            require(volume['type'] == 'volume' and volume['source'] == mount
                    and volume['target'] == target, 'Incorrect database or media volume.')
        caddy, = svc['web']['volumes']
        require(caddy['type'] == 'bind' and caddy['source'] == str(SCRIPTS / 'UAT.Caddyfile')
                and caddy['read_only'] and caddy['target'] == '/etc/caddy/Caddyfile',
                'Incorrect Caddy config.')
        for name, keys in [('api', ['DATABASE_URL', 'SECURITY_ENCRYPTION_KEY']),
                          ('db', ['POSTGRES_DB', 'POSTGRES_USER', 'POSTGRES_PASSWORD']),
                          ('migrate', ['MIGRATION_DATABASE_URL', 'RUNTIME_DB_USER',
                          'RUNTIME_DB_PASSWORD'])]:
            require(all(svc[name]['environment'][key] == self.env[key] for key in keys),
                    'Database settings do not match this UAT.')
        require(str(svc['api']['environment'].get('INTERNAL_SESSION_IDLE_HOURS')) == '0.5',
                'Internal session idle must be 0.5 hours.')
        require('MIGRATION_DATABASE_URL' not in svc['api']['environment'],
                'The API may not receive owner credentials.')

    def resources(self):
        # Match only resources scoped to the exact project. Never take over a
        # pre-existing volume, network or container, even if its name matches.
        label = 'com.docker.compose.project=' + self.project
        ids = self.docker('ps', '-aq', '--filter', 'label=' + label).splitlines()
        containers = {}
        if ids:
            for item in json.loads(self.docker('inspect', *ids)):
                labels = item['Config']['Labels']
                name = labels['com.docker.compose.service']
                require(name in SERVICES and name not in containers
                        and labels.get(LABEL) == self.env['UAT_INSTANCE']
                        and labels.get('com.docker.compose.project.working_dir') == str(ROOT),
                        'Foreign or duplicate project container.')
                if name in ('db', 'api'):
                    volume = 'postgres_data' if name == 'db' else 'media_data'
                    require([mount.get('Name') for mount in item['Mounts']] ==
                            [f'{self.project}_{volume}'], 'Unexpected live database or media mount.')
                containers[name] = item
        for kind, suffixes in [('volume', ['postgres_data', 'media_data']),
                               ('network', ['private', 'loopback'])]:
            names = set(self.docker(kind, 'ls', '--format', '{{.Name}}').splitlines())
            for name in {self.project + '_' + suffix for suffix in suffixes} & names:
                resource, = json.loads(self.docker(kind, 'inspect', name))
                labels = resource.get('Labels') or {}
                require(labels.get(LABEL) == self.env['UAT_INSTANCE']
                        and labels.get('com.docker.compose.project') == self.project,
                        'Refused to reuse an unrecognized Docker volume or network.')
                if kind == 'network':
                    require(set(resource.get('Containers') or {}) <=
                            {row['Id'] for row in containers.values()}, 'Foreign network member.')
        return containers

    def prepare(self, create):
        endpoint = self.docker('context', 'inspect', '--format', '{{.Endpoints.docker.Host}}')
        require(endpoint in ('unix:///var/run/docker.sock',
                             'unix://' + str(Path.home() / '.docker/run/docker.sock')),
                'Choose a local Docker Desktop or Unix socket context.')
        self.env['DOCKER_HOST'] = endpoint
        self.docker('compose', 'version')
        self.docker('info', '--format', '{{.ServerVersion}}', error='Start Docker Desktop')
        self.env.update(self.environment(read_keys(self.keyfile, create)))
        self.validate(json.loads(self.compose('config', '--format', 'json')))
        return self.resources()

    def up(self):
        containers = self.prepare(True)
        if not containers.get('web', {}).get('State', {}).get('Running'):
            with socket.socket() as probe:
                probe.bind(('127.0.0.1', PORT))
        print(f'Building {self.project} ({self.version}), Real auth only...', flush=True)
        self.compose('build', 'web', 'api', 'migrate', error='UAT image build failed')
        require(self.version == fingerprint(), 'Source changed during build. Run up again.')
        self.compose('up', '-d', '--no-build', '--wait', '--wait-timeout', '180', 'web',
                     error='UAT start or migration failed')
        self.check()

    def check(self):
        rows = self.resources()
        require(set(rows) == set(SERVICES), 'Incomplete UAT stack. Run up first.')
        for name, row in rows.items():
            state = row['State']
            if name != 'db':
                tag = self.env[name.upper() + '_IMAGE']
                require(row['Config']['Image'] == tag and row['Image'] ==
                        self.docker('image', 'inspect', tag, '--format', '{{.Id}}'),
                        'Stale UAT build. Run up first.')
            if name == 'migrate':
                require(state['Status'] == 'exited' and state['ExitCode'] == 0, 'Migration failed.')
            else:
                require(state['Health']['Status'] == 'healthy', f'{name} is not healthy.')
            require(not any((row['NetworkSettings']['Ports'] or {}).values()) if name != 'web'
                    else row['NetworkSettings']['Ports']['80/tcp'] ==
                    [{'HostIp': '127.0.0.1', 'HostPort': str(PORT)}], 'Unexpected port mapping.')
        migrations = sorted(p for p in (ROOT / 'apps/api/migrations').glob('*.sql')
                            if re.fullmatch(r'[0-9]{3}_[a-zA-Z0-9_-]+\.sql', p.name))
        expected = [p.name + '|' + hashlib.sha256(p.read_bytes()).hexdigest() for p in migrations]
        actual = self.compose('exec', '-T', 'db', 'psql', '-X', '-At', '-U', OWNER, '-d', DB,
                              '-c', 'SELECT version,checksum FROM schema_migrations ORDER BY version')
        require(expected and actual.splitlines() == expected, 'Migration checksum mismatch.')
        for path, status in [('/api/health', 'ok'), ('/api/ready', 'ready')]:
            require(json.loads(request(path)[0])['status'] == status, 'Readiness check failed.')
        scripts = re.findall(rb'src="(/assets/[a-zA-Z0-9_.-]+\.js)"', request('/')[0])
        require(any(b'real-auth-login' in request(url.decode())[0] for url in scripts),
                'Missing Real login in the compiled bundle.')
        request('/api/auth/session', expected=401)
        print(f'{self.project} ready · {self.version} · {len(expected)} migrations checked · '
              f'http://127.0.0.1:{PORT}', flush=True)

    def bootstrap(self):
        self.check()
        credentials = new_accounts()
        script = (SCRIPTS / 'uat-accounts.mjs').read_text()
        # Stream into stdin, never argv, environment variables or Docker logs.
        script += '\nawait bootstrap(' + json.dumps(credentials) + ');\n'
        self.compose('run', '--rm', '-T', '--no-deps', 'migrate', 'node', '--input-type=module', '-',
                     stdin=script, error='UAT bootstrap failed. Requires an empty UAT')
        return credentials


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=['up', 'status', 'accounts', 'stop'])
    command = parser.parse_args().command
    stack = Stack()
    if command == 'up':
        stack.up()
        return
    stack.prepare(False)
    if command == 'stop':
        stack.compose('stop', 'web', 'api', 'db')
        print('UAT stopped. All volumes retained.')
    elif command == 'status':
        stack.check()
    else:
        require(sys.stdout.isatty(), 'Use a private terminal without redirection.')
        credentials = stack.bootstrap()
        print('Private UAT credentials — shown only once. Store in your password manager.')
        for role, values in credentials.items():
            print(role, values['username'], values['password'])


if __name__ == '__main__':
    try:
        main()
    except (OSError, RuntimeError, ValueError, KeyError, http.client.HTTPException) as exc:
        print('UAT stopped:', str(exc) if isinstance(exc, (OSError, RuntimeError))
              else 'Unexpected configuration or response.', file=sys.stderr)
        sys.exit(1)
