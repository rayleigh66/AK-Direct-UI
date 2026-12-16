import { describe, expect, it } from 'vitest';
import {
  WebhookSecurityError,
  assertNoRedirect,
  classifyIpAddress,
  isRedirectStatus,
  redactWebhookUrl,
  secretFingerprint,
  validateWebhookUrl,
} from '../../src/notifications/security.js';

const ALLOWED = ['qyapi.weixin.qq.com'];
const SECRET = 'super-secret-bot-key-123456';
const URL_WITH_SECRET = `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=${SECRET}`;

function lookupReturning(addresses: string[]) {
  return async () => addresses.map(address => ({ address, family: address.includes(':') ? 6 : 4 }));
}

describe('P33/P34 outbound webhook SSRF controls', () => {
  it('classifies private, loopback, metadata, CGNAT and reserved addresses as blocked', () => {
    for (const address of [
      '127.0.0.1', '10.0.0.1', '172.16.0.1', '192.168.1.1', '169.254.169.254',
      '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '192.0.2.1',
      '::1', 'fc00::1', 'fe80::1', '::ffff:127.0.0.1', 'not-an-ip',
    ]) {
      expect(classifyIpAddress(address).allowed, `should block ${address}`).toBe(false);
    }
    expect(classifyIpAddress('8.8.8.8').allowed).toBe(true);
    expect(classifyIpAddress('1.1.1.1').allowed).toBe(true);
    expect(classifyIpAddress('2001:4860:4860::8888').allowed).toBe(true);
  });

  it('validates a public allowlisted HTTPS webhook and redacts secrets from the log form', async () => {
    const target = await validateWebhookUrl(URL_WITH_SECRET, { allowedHosts: ALLOWED, lookup: lookupReturning(['1.1.1.1']) });
    expect(target.hostname).toBe('qyapi.weixin.qq.com');
    expect(target.port).toBe(443);
    expect(target.addresses).toEqual(['1.1.1.1']);
    expect(target.redacted).toBe('https://qyapi.weixin.qq.com/…');
    expect(target.redacted).not.toContain(SECRET);
    expect(target.redacted).not.toContain('/cgi-bin/webhook');
  });

  it('rejects http, userinfo, fragments, non-allowlisted hosts, unexpected ports and private DNS', async () => {
    const good = lookupReturning(['1.1.1.1']);
    await expect(validateWebhookUrl('http://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=x', { allowedHosts: ALLOWED, lookup: good })).rejects.toBeInstanceOf(WebhookSecurityError);
    await expect(validateWebhookUrl(`https://user:pass@qyapi.weixin.qq.com/cgi-bin/webhook/send?key=${SECRET}`, { allowedHosts: ALLOWED, lookup: good })).rejects.toBeInstanceOf(WebhookSecurityError);
    await expect(validateWebhookUrl(`${URL_WITH_SECRET}#frag`, { allowedHosts: ALLOWED, lookup: good })).rejects.toBeInstanceOf(WebhookSecurityError);
    await expect(validateWebhookUrl(URL_WITH_SECRET, { allowedHosts: ['evil.example'], lookup: good })).rejects.toBeInstanceOf(WebhookSecurityError);
    await expect(validateWebhookUrl('https://qyapi.weixin.qq.com:8443/cgi-bin/webhook/send?key=x', { allowedHosts: ALLOWED, lookup: good })).rejects.toBeInstanceOf(WebhookSecurityError);
    await expect(validateWebhookUrl('https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=x', { allowedHosts: ALLOWED, lookup: lookupReturning(['10.0.0.5']) })).rejects.toBeInstanceOf(WebhookSecurityError);
    await expect(validateWebhookUrl('https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=x', { allowedHosts: ALLOWED, lookup: lookupReturning(['1.1.1.1', '169.254.169.254']) })).rejects.toBeInstanceOf(WebhookSecurityError);
    await expect(validateWebhookUrl('https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=x', { allowedHosts: ALLOWED, lookup: async () => [] })).rejects.toBeInstanceOf(WebhookSecurityError);
    await expect(validateWebhookUrl('https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=x', { allowedHosts: ALLOWED, lookup: async () => { throw new Error('dns down'); } })).rejects.toBeInstanceOf(WebhookSecurityError);
  });

  it('refuses redirects and produces non-reversible secret fingerprints', () => {
    for (const status of [301, 302, 303, 307, 308]) {
      expect(isRedirectStatus(status)).toBe(true);
      expect(() => assertNoRedirect(status)).toThrow(WebhookSecurityError);
    }
    expect(isRedirectStatus(200)).toBe(false);
    expect(() => assertNoRedirect(200)).not.toThrow();
    const fingerprint = secretFingerprint(SECRET);
    expect(fingerprint).toMatch(/^sha256:[0-9a-f]{12}$/);
    expect(fingerprint).not.toContain(SECRET);
    expect(redactWebhookUrl(`https://user:pass@qyapi.weixin.qq.com:443/path?key=${SECRET}`)).toBe('https://qyapi.weixin.qq.com/…');
    expect(redactWebhookUrl('not a url')).toBe('[invalid webhook url]');
  });
});
