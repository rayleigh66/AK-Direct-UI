import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_WEBHOOK_PORTS,
  REDACTED,
  WEBHOOK_FETCH_POLICY,
  WebhookSecurityError,
  assertNoRedirect,
  classifyIpAddress,
  compileWebhookAllowlist,
  isAllowlistedWebhookHost,
  isRedirectStatus,
  parseAllowedHosts,
  redactErrorForLog,
  redactForLog,
  redactSensitiveText,
  redactWebhookUrl,
  secretFingerprint,
  validateWebhookUrl,
  validateWebhookUrlSyntax,
  type DnsLookupRecord,
  type WebhookDnsLookup,
} from '../../src/notifications/security.js';

const WEBHOOK_HOST = 'qyapi.weixin.qq.com';
const WEBHOOK_KEY = '0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b';
const WEBHOOK_URL = `https://${WEBHOOK_HOST}/cgi-bin/webhook/send?key=${WEBHOOK_KEY}`;

function publicLookup(records: readonly DnsLookupRecord[]): WebhookDnsLookup & ReturnType<typeof vi.fn> {
  return vi.fn(async () => records);
}

function expectCode(fn: () => unknown, code: string): WebhookSecurityError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(WebhookSecurityError);
    const securityError = error as WebhookSecurityError;
    expect(securityError.code).toBe(code);
    return securityError;
  }
  throw new Error(`Expected WebhookSecurityError(${code}) but nothing was thrown.`);
}

async function expectCodeAsync(promise: Promise<unknown>, code: string): Promise<WebhookSecurityError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(WebhookSecurityError);
    const securityError = error as WebhookSecurityError;
    expect(securityError.code).toBe(code);
    return securityError;
  }
  throw new Error(`Expected WebhookSecurityError(${code}) but nothing was thrown.`);
}

describe('webhook allowlist policy', () => {
  it('normalises exact and wildcard entries and defaults to port 443 only', () => {
    const compiled = compileWebhookAllowlist([
      ' QYAPI.WEIXIN.QQ.COM. ',
      '*.example.com',
      'qyapi.weixin.qq.com',
    ]);
    expect(compiled.hosts).toEqual([WEBHOOK_HOST]);
    expect(compiled.wildcards).toEqual(['example.com']);
    expect(compiled.allowedPorts).toEqual(DEFAULT_WEBHOOK_PORTS);
    expect(compiled.allowedPorts).toEqual([443]);
  });

  it('fails closed on an empty allowlist or invalid ports', () => {
    expectCode(() => compileWebhookAllowlist([]), 'ALLOWLIST_EMPTY');
    expectCode(() => compileWebhookAllowlist(['  ', '']), 'ALLOWLIST_EMPTY');
    expectCode(() => compileWebhookAllowlist([WEBHOOK_HOST], []), 'INVALID_ALLOWLIST_ENTRY');
    expectCode(() => compileWebhookAllowlist([WEBHOOK_HOST], [0]), 'INVALID_ALLOWLIST_ENTRY');
    expectCode(() => compileWebhookAllowlist([WEBHOOK_HOST], [70000]), 'INVALID_ALLOWLIST_ENTRY');
    expectCode(() => compileWebhookAllowlist([WEBHOOK_HOST], [443.5]), 'INVALID_ALLOWLIST_ENTRY');
  });

  it('rejects IP literals, local names, schemes, ports, paths and unsafe wildcards', () => {
    const invalidEntries = [
      '127.0.0.1',
      '169.254.169.254',
      '10.0.0.8',
      '[::1]',
      '::1',
      'localhost',
      'foo.localhost',
      'metadata.google.internal',
      'printer.local',
      'service.internal',
      'host.docker.internal',
      'https://qyapi.weixin.qq.com',
      'qyapi.weixin.qq.com:443',
      'qyapi.weixin.qq.com/path',
      'user@qyapi.weixin.qq.com',
      '*',
      '*.*.example.com',
      '*.com',
      '*.local',
      '*.localhost',
      'qyapi_weixin.qq.com',
      'qyapi.weixin.qq.com?x=1',
      'qyapi .weixin.qq.com',
      'singlelabel',
      '127.1',
    ];
    for (const entry of invalidEntries) {
      expectCode(() => compileWebhookAllowlist([entry]), 'INVALID_ALLOWLIST_ENTRY');
    }
  });

  it('matches wildcard subdomains but never the apex or lookalike domains', () => {
    const allowlist = compileWebhookAllowlist(['*.example.com', WEBHOOK_HOST]);
    expect(isAllowlistedWebhookHost('hooks.example.com', allowlist)).toBe(true);
    expect(isAllowlistedWebhookHost('a.b.example.com', allowlist)).toBe(true);
    expect(isAllowlistedWebhookHost('HOOKS.EXAMPLE.COM.', allowlist)).toBe(true);
    expect(isAllowlistedWebhookHost('example.com', allowlist)).toBe(false);
    expect(isAllowlistedWebhookHost('evil-example.com', allowlist)).toBe(false);
    expect(isAllowlistedWebhookHost('example.com.evil.test', allowlist)).toBe(false);
    expect(isAllowlistedWebhookHost(WEBHOOK_HOST, allowlist)).toBe(true);
  });

  it('parses comma-separated env allowlists and treats empty input as disabled', () => {
    expect(parseAllowedHosts(' qyapi.weixin.qq.com , *.example.com ,')).toEqual([
      'qyapi.weixin.qq.com',
      '*.example.com',
    ]);
    expect(parseAllowedHosts('')).toEqual([]);
    expect(parseAllowedHosts(undefined)).toEqual([]);
    expectCode(() => compileWebhookAllowlist(parseAllowedHosts('')), 'ALLOWLIST_EMPTY');
  });
});

describe('IP address classification (SSRF)', () => {
  const cases: Array<[string, string, boolean]> = [
    // public
    ['8.8.8.8', 'public', true],
    ['1.1.1.1', 'public', true],
    ['93.184.216.34', 'public', true],
    ['172.32.0.1', 'public', true],
    ['192.169.0.1', 'public', true],
    ['100.128.0.1', 'public', true],
    ['198.20.0.1', 'public', true],
    ['223.255.255.255', 'public', true],
    ['2606:4700:4700::1111', 'public', true],
    ['2001:4860:4860::8888', 'public', true],
    // loopback
    ['127.0.0.1', 'loopback', false],
    ['127.0.0.53', 'loopback', false],
    ['127.255.255.254', 'loopback', false],
    ['::1', 'loopback', false],
    ['0:0:0:0:0:0:0:1', 'loopback', false],
    ['::ffff:127.0.0.1', 'loopback', false],
    ['::ffff:7f00:1', 'loopback', false],
    // private
    ['10.0.0.1', 'private', false],
    ['172.16.0.1', 'private', false],
    ['172.31.255.255', 'private', false],
    ['192.168.1.1', 'private', false],
    ['fc00::1', 'private', false],
    ['fd12:3456:789a::1', 'private', false],
    ['::ffff:10.0.0.1', 'private', false],
    // CGNAT (shared address space)
    ['100.64.0.1', 'cgnat', false],
    ['100.127.255.254', 'cgnat', false],
    // link-local
    ['169.254.0.1', 'link_local', false],
    ['169.254.1.1', 'link_local', false],
    ['fe80::1', 'link_local', false],
    ['febf:ffff::1', 'link_local', false],
    // cloud metadata
    ['169.254.169.254', 'metadata', false],
    ['169.254.170.2', 'metadata', false],
    ['192.0.0.192', 'metadata', false],
    ['100.100.100.200', 'metadata', false],
    ['fd00:ec2::254', 'metadata', false],
    ['::ffff:169.254.169.254', 'metadata', false],
    ['::ffff:a9fe:a9fe', 'metadata', false],
    // unspecified / broadcast
    ['0.0.0.0', 'unspecified', false],
    ['::', 'unspecified', false],
    ['255.255.255.255', 'broadcast', false],
    // reserved / tunnelling / special purpose
    ['192.0.0.1', 'reserved', false],
    ['192.88.99.1', 'reserved', false],
    ['240.0.0.1', 'reserved', false],
    ['2002:7f00:1::1', 'reserved', false], // 6to4 embedding 127.0.0.1
    ['2001::1', 'reserved', false], // Teredo
    ['64:ff9b::7f00:1', 'reserved', false], // NAT64
    ['::ffff:0:1', 'reserved', false], // IPv4-translated
    ['100::1', 'reserved', false],
    ['fec0::1', 'reserved', false],
    // documentation / benchmarking / multicast
    ['192.0.2.1', 'documentation', false],
    ['198.51.100.1', 'documentation', false],
    ['203.0.113.1', 'documentation', false],
    ['2001:db8::1', 'documentation', false],
    ['3fff::1', 'documentation', false],
    ['198.18.0.1', 'benchmarking', false],
    ['198.19.255.254', 'benchmarking', false],
    ['2001:2::1', 'benchmarking', false],
    ['224.0.0.1', 'multicast', false],
    ['239.255.255.255', 'multicast', false],
    ['ff02::1', 'multicast', false],
    // malformed / non-canonical
    ['', 'invalid', false],
    ['not-an-ip', 'invalid', false],
    ['127.1', 'invalid', false],
    ['0177.0.0.1', 'invalid', false],
    ['999.1.1.1', 'invalid', false],
    ['1.2.3', 'invalid', false],
    ['fe80::1%eth0', 'invalid', false],
    ['::gggg', 'invalid', false],
    ['1:2:3:4:5:6:7', 'invalid', false],
    ['1::2::3', 'invalid', false],
  ];

  it.each(cases)('classifies %s as %s (allowed=%s)', (address, kind, allowed) => {
    const result = classifyIpAddress(address);
    expect(result.kind).toBe(kind);
    expect(result.allowed).toBe(allowed);
  });

  it('parses IPv4-mapped and uppercase IPv6 forms identically', () => {
    expect(classifyIpAddress('::FFFF:A9FE:A9FE').kind).toBe('metadata');
    expect(classifyIpAddress('[::1]').kind).toBe('loopback');
    expect(classifyIpAddress('FD00:EC2::254').kind).toBe('metadata');
  });
});

describe('validateWebhookUrlSyntax', () => {
  const allowlist = { allowedHosts: [WEBHOOK_HOST] };

  it('accepts and canonicalises an allowlisted https webhook URL', () => {
    const parsed = validateWebhookUrlSyntax(WEBHOOK_URL, allowlist);
    expect(parsed).toEqual({
      url: `https://${WEBHOOK_HOST}/cgi-bin/webhook/send?key=${WEBHOOK_KEY}`,
      hostname: WEBHOOK_HOST,
      port: 443,
    });

    const mixedCase = validateWebhookUrlSyntax(
      `HTTPS://QYAPI.WEIXIN.QQ.COM.:443/cgi-bin/webhook/send?key=${WEBHOOK_KEY}`,
      allowlist
    );
    expect(mixedCase.url).toBe(`https://${WEBHOOK_HOST}/cgi-bin/webhook/send?key=${WEBHOOK_KEY}`);
    expect(mixedCase.port).toBe(443);
  });

  it('supports wildcard allowlists and custom ports when explicitly configured', () => {
    expect(
      validateWebhookUrlSyntax('https://hooks.example.com/notify', {
        allowedHosts: ['*.example.com'],
      }).hostname
    ).toBe('hooks.example.com');
    expectCode(
      () => validateWebhookUrlSyntax('https://example.com/notify', { allowedHosts: ['*.example.com'] }),
      'HOST_NOT_ALLOWED'
    );
    expectCode(
      () => validateWebhookUrlSyntax('https://evil-example.com/notify', { allowedHosts: ['*.example.com'] }),
      'HOST_NOT_ALLOWED'
    );
    expect(
      validateWebhookUrlSyntax('https://hooks.example.com:8443/notify', {
        allowedHosts: ['*.example.com'],
        allowedPorts: [443, 8443],
      })
    ).toEqual({
      url: 'https://hooks.example.com:8443/notify',
      hostname: 'hooks.example.com',
      port: 8443,
    });
  });

  it('requires https and a non-empty allowlist', () => {
    expectCode(() => validateWebhookUrlSyntax('http://qyapi.weixin.qq.com/x', allowlist), 'HTTPS_REQUIRED');
    expectCode(() => validateWebhookUrlSyntax('ftp://qyapi.weixin.qq.com/x', allowlist), 'HTTPS_REQUIRED');
    expectCode(() => validateWebhookUrlSyntax('ws://qyapi.weixin.qq.com/x', allowlist), 'HTTPS_REQUIRED');
    expectCode(() => validateWebhookUrlSyntax('https://qyapi.weixin.qq.com/x', { allowedHosts: [] }), 'ALLOWLIST_EMPTY');
  });

  it('rejects userinfo, including empty userinfo that the URL parser would drop', () => {
    for (const url of [
      `https://user:pass@${WEBHOOK_HOST}/cgi-bin/webhook/send?key=${WEBHOOK_KEY}`,
      `https://user@${WEBHOOK_HOST}/x`,
      `https://@${WEBHOOK_HOST}/x`,
      `https://${WEBHOOK_HOST}@evil.example.com/x`,
      `https://${WEBHOOK_HOST}%2f@evil.example.com/x`,
    ]) {
      const error = expectCode(() => validateWebhookUrlSyntax(url, allowlist), 'USERINFO_NOT_ALLOWED');
      expect(error.message).not.toContain(WEBHOOK_KEY);
      expect(error.message).not.toContain('evil.example.com');
    }
  });

  it('rejects IP literals and non-canonical IP spellings', () => {
    for (const url of [
      'https://127.0.0.1/x',
      'https://2130706433/x',
      'https://0x7f.1/x',
      'https://0177.0.0.1/x',
      'https://169.254.169.254/latest/meta-data/',
      'https://[::1]/x',
      'https://[::ffff:127.0.0.1]/x',
      'https://[fd00:ec2::254]/latest/meta-data/',
    ]) {
      expectCode(
        () => validateWebhookUrlSyntax(url, { allowedHosts: ['*.example.com', WEBHOOK_HOST] }),
        'IP_LITERAL_NOT_ALLOWED'
      );
    }
  });

  it('rejects unlisted hosts, disallowed ports, fragments and unsafe characters', () => {
    expectCode(() => validateWebhookUrlSyntax('https://evil.example.com/x', allowlist), 'HOST_NOT_ALLOWED');
    expectCode(() => validateWebhookUrlSyntax('https://qyapi.weixin.qq.com.evil.test/x', allowlist), 'HOST_NOT_ALLOWED');
    expectCode(() => validateWebhookUrlSyntax('https://qyapi.weixin.qq.com:8443/x', allowlist), 'PORT_NOT_ALLOWED');
    expectCode(() => validateWebhookUrlSyntax('https://qyapi.weixin.qq.com:80/x', allowlist), 'PORT_NOT_ALLOWED');
    expectCode(() => validateWebhookUrlSyntax(`${WEBHOOK_URL}#frag`, allowlist), 'FRAGMENT_NOT_ALLOWED');
    expectCode(() => validateWebhookUrlSyntax(`https://${WEBHOOK_HOST}/x\\@evil.example.com`, allowlist), 'INVALID_URL');
    expectCode(() => validateWebhookUrlSyntax(`https://${WEBHOOK_HOST}/x\n`, allowlist), 'INVALID_URL');
    expectCode(() => validateWebhookUrlSyntax(`https://${WEBHOOK_HOST}/a b`, allowlist), 'INVALID_URL');
    expectCode(() => validateWebhookUrlSyntax('', allowlist), 'INVALID_URL');
    expectCode(() => validateWebhookUrlSyntax('not-a-url', allowlist), 'INVALID_URL');
    expectCode(() => validateWebhookUrlSyntax('https://bad_host.example.com/x', { allowedHosts: ['*.example.com'] }), 'INVALID_URL');
    expectCode(() => validateWebhookUrlSyntax('https://-bad.example.com/x', { allowedHosts: ['*.example.com'] }), 'INVALID_URL');
    expectCode(() => validateWebhookUrlSyntax(`https://${WEBHOOK_HOST}/${'a'.repeat(3000)}`, allowlist), 'INVALID_URL');

    const error = expectCode(
      () => validateWebhookUrlSyntax(`https://evil.example.com/cgi-bin/webhook/send?key=${WEBHOOK_KEY}`, allowlist),
      'HOST_NOT_ALLOWED'
    );
    // The error must not leak the raw URL or its webhook key.
    expect(error.message).not.toContain(WEBHOOK_KEY);
    expect(error.message).not.toContain('cgi-bin');
    expect(JSON.stringify({ ...error, message: error.message })).not.toContain(WEBHOOK_KEY);
  });
});

describe('validateWebhookUrl (DNS resolution)', () => {
  it('validates every resolved address and returns a log-safe form', async () => {
    const lookup = publicLookup([
      { address: '101.226.103.106', family: 4 },
      { address: '240e:ff:e020:101::1', family: 6 },
    ]);
    const target = await validateWebhookUrl(WEBHOOK_URL, {
      allowedHosts: [WEBHOOK_HOST],
      lookup,
    });
    expect(lookup).toHaveBeenCalledWith(WEBHOOK_HOST, { all: true, verbatim: true });
    expect(target.hostname).toBe(WEBHOOK_HOST);
    expect(target.port).toBe(443);
    expect(target.addresses).toEqual(['101.226.103.106', '240e:ff:e020:101::1']);
    expect(target.url).toBe(WEBHOOK_URL);
    expect(target.redacted).toBe(`https://${WEBHOOK_HOST}/…`);
    expect(target.redacted).not.toContain(WEBHOOK_KEY);
    expect(target.redacted).not.toContain('cgi-bin');
  });

  it('fails closed when any resolved address is non-public', async () => {
    const cases: Array<[string, string]> = [
      ['127.0.0.1', 'LOOPBACK_ADDRESS'],
      ['::1', 'LOOPBACK_ADDRESS'],
      ['10.1.2.3', 'PRIVATE_ADDRESS'],
      ['172.20.0.5', 'PRIVATE_ADDRESS'],
      ['192.168.0.10', 'PRIVATE_ADDRESS'],
      ['100.64.1.1', 'PRIVATE_ADDRESS'],
      ['fc00::1', 'PRIVATE_ADDRESS'],
      ['169.254.1.1', 'LINK_LOCAL_ADDRESS'],
      ['fe80::1', 'LINK_LOCAL_ADDRESS'],
      ['169.254.169.254', 'METADATA_ADDRESS'],
      ['100.100.100.200', 'METADATA_ADDRESS'],
      ['fd00:ec2::254', 'METADATA_ADDRESS'],
      ['192.0.2.10', 'RESERVED_ADDRESS'],
      ['240.0.0.1', 'RESERVED_ADDRESS'],
      ['::ffff:10.0.0.1', 'PRIVATE_ADDRESS'],
      ['not-an-ip', 'RESERVED_ADDRESS'],
    ];
    for (const [address, code] of cases) {
      const lookup = publicLookup([{ address, family: 4 }]);
      const error = await expectCodeAsync(
        validateWebhookUrl(WEBHOOK_URL, { allowedHosts: [WEBHOOK_HOST], lookup }),
        code
      );
      expect(error.message).not.toContain(WEBHOOK_KEY);
      expect(error.message).not.toContain('/cgi-bin/');
      expect(error.message).not.toContain(address);
    }
  });

  it('rejects a mixed public/private answer instead of picking the public one', async () => {
    const lookup = publicLookup([
      { address: '101.226.103.106', family: 4 },
      { address: '169.254.169.254', family: 4 },
    ]);
    await expectCodeAsync(
      validateWebhookUrl(WEBHOOK_URL, { allowedHosts: [WEBHOOK_HOST], lookup }),
      'METADATA_ADDRESS'
    );
  });

  it('fails closed on DNS errors and empty answers', async () => {
    const failing = vi.fn(async () => {
      throw new Error(`getaddrinfo ENOTFOUND ${WEBHOOK_HOST} key=${WEBHOOK_KEY}`);
    }) as unknown as WebhookDnsLookup;
    const dnsError = await expectCodeAsync(
      validateWebhookUrl(WEBHOOK_URL, { allowedHosts: [WEBHOOK_HOST], lookup: failing }),
      'DNS_RESOLUTION_FAILED'
    );
    expect(dnsError.message).not.toContain(WEBHOOK_KEY);

    await expectCodeAsync(
      validateWebhookUrl(WEBHOOK_URL, { allowedHosts: [WEBHOOK_HOST], lookup: publicLookup([]) }),
      'DNS_NO_ADDRESSES'
    );
  });

  it('does not resolve hosts that fail static validation', async () => {
    const lookup = publicLookup([{ address: '101.226.103.106', family: 4 }]);
    await expectCodeAsync(
      validateWebhookUrl('https://evil.example.com/x?key=SECRET', {
        allowedHosts: [WEBHOOK_HOST],
        lookup,
      }),
      'HOST_NOT_ALLOWED'
    );
    expect(lookup).not.toHaveBeenCalled();

    const httpLookup = publicLookup([{ address: '101.226.103.106', family: 4 }]);
    await expectCodeAsync(
      validateWebhookUrl(`http://${WEBHOOK_HOST}/x?key=SECRET`, {
        allowedHosts: [WEBHOOK_HOST],
        lookup: httpLookup,
      }),
      'HTTPS_REQUIRED'
    );
    expect(httpLookup).not.toHaveBeenCalled();
  });
});

describe('redirect refusal', () => {
  it('marks only redirect statuses as redirects', () => {
    for (const status of [301, 302, 303, 307, 308]) {
      expect(isRedirectStatus(status)).toBe(true);
      expectCode(() => assertNoRedirect(status), 'REDIRECT_BLOCKED');
    }
    for (const status of [200, 201, 204, 300, 304, 400, 401, 429, 500, 503]) {
      expect(isRedirectStatus(status)).toBe(false);
      expect(() => assertNoRedirect(status)).not.toThrow();
    }
  });

  it('exposes a fetch policy that never follows redirects or sends credentials', () => {
    expect(WEBHOOK_FETCH_POLICY.redirect).toBe('manual');
    expect(WEBHOOK_FETCH_POLICY.credentials).toBe('omit');
    expect(WEBHOOK_FETCH_POLICY.cache).toBe('no-store');
  });
});

describe('webhook URL redaction and secret fingerprints', () => {
  it('reduces webhook URLs to scheme and host, hiding paths, keys and userinfo', () => {
    expect(redactWebhookUrl(WEBHOOK_URL)).toBe(`https://${WEBHOOK_HOST}/…`);
    expect(redactWebhookUrl(`https://user:${WEBHOOK_KEY}@${WEBHOOK_HOST}:8443/cgi-bin/webhook/send?key=${WEBHOOK_KEY}`)).toBe(
      `https://${WEBHOOK_HOST}:8443/…`
    );
    expect(redactWebhookUrl('https://[2001:4860:4860::8888]/hook?key=secret')).toBe(
      'https://[2001:4860:4860::8888]/…'
    );
    expect(redactWebhookUrl('not a url')).toBe('[invalid webhook url]');
    expect(redactWebhookUrl('')).toBe('[invalid webhook url]');
  });

  it('produces stable, non-reversible secret fingerprints for rotation audit', () => {
    const first = secretFingerprint(WEBHOOK_KEY);
    const second = secretFingerprint(WEBHOOK_KEY);
    const rotated = secretFingerprint(`${WEBHOOK_KEY}-rotated`);
    expect(first).toMatch(/^sha256:[0-9a-f]{12}$/);
    expect(first).toBe(second);
    expect(first).not.toBe(rotated);
    expect(first).not.toContain(WEBHOOK_KEY);
    expect(() => secretFingerprint('')).toThrow();
  });
});

describe('log redaction', () => {
  it('redacts explicit secrets, URL query keys, userinfo, bearer tokens and key/value pairs', () => {
    const secret = 'SMTP-SECRET-PASSWORD';
    const raw = [
      `webhook=${WEBHOOK_URL}`,
      `bot_secret=${secret}`,
      '{"token":"tok-abc-123","password":"pw-xyz","safe":"visible"}',
      'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig',
      'Cookie: aoking_session=session-token-value',
      'https://user:passw0rd@example.com/path',
      'X-Api-Key: api-key-value',
      'key=abc，请检查',
      'Order OD2026121501 is confirmed.',
    ].join('\n');

    const redacted = redactSensitiveText(raw, [secret]);
    expect(redacted).not.toContain(WEBHOOK_KEY);
    expect(redacted).not.toContain(secret);
    expect(redacted).not.toContain('tok-abc-123');
    expect(redacted).not.toContain('pw-xyz');
    expect(redacted).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(redacted).not.toContain('session-token-value');
    expect(redacted).not.toContain('passw0rd');
    expect(redacted).not.toContain('api-key-value');
    expect(redacted).not.toContain('key=abc');
    expect(redacted).toContain('"safe":"visible"');
    expect(redacted).toContain('Order OD2026121501 is confirmed.');
    expect(redacted).toContain('key=[REDACTED]，请检查');
    // JSON fragment remains parseable after redaction.
    const jsonLine = redacted.split('\n')[2];
    expect(JSON.parse(jsonLine)).toEqual({
      token: REDACTED,
      password: REDACTED,
      safe: 'visible',
    });
    expect(redacted).toContain(`https://${REDACTED}@example.com/path`);
    expect(redacted).toContain('Authorization: [REDACTED]');
    expect(redacted).toContain('Cookie: [REDACTED]');
  });

  it('scrubs bare secret values even without a surrounding key', () => {
    expect(redactSensitiveText(`delivery failed for ${WEBHOOK_KEY} on retry`, [WEBHOOK_KEY])).toBe(
      'delivery failed for [REDACTED] on retry'
    );
    expect(redactSensitiveText('plain message', [''])).toBe('plain message');
  });

  it('deep-redacts structured log objects and never leaks known secrets', () => {
    const botSecret = 'BOT-SECRET-123';
    const smtpPassword = 'SMTP-PASSWORD-456';
    const circular: Record<string, unknown> = { name: 'loop' };
    circular.self = circular;

    const logged = redactForLog(
      {
        webhookUrl: WEBHOOK_URL,
        destination: WEBHOOK_URL,
        endpoint: 'https://hooks.example.com/notify?access_token=hook-token-789',
        key: 'bare-key-value',
        secret: botSecret,
        botSecret,
        smtpPassword,
        authorization: 'Bearer auth-token-abc',
        cookie: 'aoking_session=session-value',
        apiKey: 'api-key-value',
        nested: {
          password: 'nested-pw-value',
          token: 'nested-token-value',
          notes: `retry with key=${WEBHOOK_KEY} and https://u:p@host.example.com/x`,
          safe: 'visible',
          count: 3,
          list: ['ok', `token=${WEBHOOK_KEY}`, { phone: 'deliberately-not-masked-here' }],
        },
        at: new Date('2026-12-15T00:00:00.000Z'),
        circular,
        error: Object.assign(new Error(`failed calling ${WEBHOOK_URL}`), { code: 'ETIMEDOUT' }),
        long: 'x'.repeat(1000),
      },
      { secrets: [botSecret, smtpPassword] }
    );

    const serialised = JSON.stringify(logged);
    for (const secret of [
      WEBHOOK_KEY,
      botSecret,
      smtpPassword,
      'hook-token-789',
      'bare-key-value',
      'auth-token-abc',
      'session-value',
      'api-key-value',
      'nested-pw-value',
      'nested-token-value',
      'p@host.example.com',
      'passw0rd',
    ]) {
      expect(serialised).not.toContain(secret);
    }

    const record = logged as Record<string, any>;
    expect(record.webhookUrl).toBe(REDACTED);
    expect(record.destination).toBe(`https://${WEBHOOK_HOST}/…`);
    expect(record.endpoint).toBe('https://hooks.example.com/…');
    expect(record.key).toBe(REDACTED);
    expect(record.secret).toBe(REDACTED);
    expect(record.botSecret).toBe(REDACTED);
    expect(record.smtpPassword).toBe(REDACTED);
    expect(record.authorization).toBe(REDACTED);
    expect(record.cookie).toBe(REDACTED);
    expect(record.apiKey).toBe(REDACTED);
    expect(record.nested.password).toBe(REDACTED);
    expect(record.nested.token).toBe(REDACTED);
    expect(record.nested.safe).toBe('visible');
    expect(record.nested.count).toBe(3);
    expect(record.nested.list[0]).toBe('ok');
    expect(record.nested.list[1]).toBe('token=[REDACTED]');
    expect(record.nested.notes).not.toContain('u:p@');
    expect(record.at).toBe('2026-12-15T00:00:00.000Z');
    expect(record.circular.self).toBe('[Circular]');
    expect(record.error.message).not.toContain(WEBHOOK_KEY);
    expect(record.error.code).toBe('ETIMEDOUT');
    expect(record.long.length).toBeLessThanOrEqual(501);
    expect(record.long.endsWith('…')).toBe(true);
  });

  it('caps depth and array length, and tolerates non-JSON values', () => {
    const deep = { a: { b: { c: { d: { e: { f: { g: 'too deep' } } } } } } };
    const redactedDeep = redactForLog(deep, { maxDepth: 3 }) as Record<string, any>;
    expect(redactedDeep.a.b.c).toBe('[Truncated]');

    const list = Array.from({ length: 60 }, (_, index) => index);
    const redactedList = redactForLog(list, { maxArrayLength: 10 }) as unknown[];
    expect(redactedList).toHaveLength(11);
    expect(redactedList[10]).toBe('[+50 more]');

    const values = redactForLog({ fn: () => 1, sym: Symbol('s'), big: 10n, nil: null, undef: undefined });
    expect(values).toEqual({
      fn: '[Function]',
      sym: 'Symbol(s)',
      big: '10',
      nil: null,
      undef: undefined,
    });
  });

  it('redacts error summaries while preserving safe diagnostic codes', () => {
    const error = Object.assign(
      new Error(`POST ${WEBHOOK_URL} failed with Authorization: Bearer abcdef123456`),
      { code: 'ECONNRESET' }
    );
    error.stack = `Error: ${WEBHOOK_KEY}\n    at send (/srv/app.js:1:1)`;

    const summary = redactErrorForLog(error, { secrets: [WEBHOOK_KEY] });
    expect(summary.name).toBe('Error');
    expect(summary.code).toBe('ECONNRESET');
    expect(summary.message).not.toContain(WEBHOOK_KEY);
    expect(summary.message).not.toContain('abcdef123456');
    expect(summary.stack).not.toContain(WEBHOOK_KEY);
    expect(summary.stack).toContain('[REDACTED]');

    const withoutStack = redactErrorForLog(error, { secrets: [WEBHOOK_KEY], includeStack: false });
    expect(withoutStack.stack).toBeUndefined();

    expect(redactErrorForLog('plain failure key=SECRET')).toEqual({
      name: 'Error',
      message: 'plain failure key=[REDACTED]',
    });
    const long = redactErrorForLog(new Error('y'.repeat(2000)), { maxLength: 100 });
    expect(long.message.length).toBeLessThanOrEqual(101);
    expect(long.message.endsWith('…')).toBe(true);
  });
});
