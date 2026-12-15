import { describe, expect, it } from 'vitest';
import {
  ChannelCredentialError,
  decryptChannelCredentials,
  encryptChannelCredentials,
  findForbiddenConfigKeys,
} from '../../src/notifications/channelSecrets.js';

const KEY = '0123456789abcdef'.repeat(4);
const OTHER_KEY = 'fedcba9876543210'.repeat(4);
const CHANNEL_ID = '11111111-1111-4111-8111-111111111111';

describe('notification channel credential encryption', () => {
  it('round-trips credentials with AAD bound to channel type and id', () => {
    const credentials = {
      webhookUrl: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=SUPER-SECRET-KEY',
    };
    const encrypted = encryptChannelCredentials(credentials, 'wecom_group_webhook', CHANNEL_ID, KEY);
    expect(encrypted.keyVersion).toBe(1);
    expect(encrypted.ciphertext).toMatch(/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(encrypted.ciphertext).not.toContain('SUPER-SECRET-KEY');
    expect(encrypted.ciphertext).not.toContain('qyapi');
    expect(decryptChannelCredentials(encrypted.ciphertext, 'wecom_group_webhook', CHANNEL_ID, KEY)).toEqual(
      credentials
    );

    // Same credentials encrypt to different ciphertext (fresh nonce).
    const again = encryptChannelCredentials(credentials, 'wecom_group_webhook', CHANNEL_ID, KEY);
    expect(again.ciphertext).not.toBe(encrypted.ciphertext);
  });

  it('fails closed on wrong channel, wrong key, tampering and malformed envelopes', () => {
    const encrypted = encryptChannelCredentials(
      { smtpPassword: 'smtp-secret-value' },
      'email',
      CHANNEL_ID,
      KEY
    );
    expect(() => decryptChannelCredentials(encrypted.ciphertext, 'wecom_ws_alert', CHANNEL_ID, KEY)).toThrow(
      ChannelCredentialError
    );
    expect(() => decryptChannelCredentials(encrypted.ciphertext, 'email', 'other-channel', KEY)).toThrow(
      ChannelCredentialError
    );
    expect(() => decryptChannelCredentials(encrypted.ciphertext, 'email', CHANNEL_ID, OTHER_KEY)).toThrow(
      ChannelCredentialError
    );
    const parts = encrypted.ciphertext.split('.');
    const tampered = `${parts[0]}.${parts[1]}.${parts[2].slice(0, -4)}AAAA`;
    expect(() => decryptChannelCredentials(tampered, 'email', CHANNEL_ID, KEY)).toThrow(ChannelCredentialError);
    for (const malformed of ['', 'v1.abc', 'v2.abc.def', 'v1.!!!.???', 'not-a-payload']) {
      expect(() => decryptChannelCredentials(malformed, 'email', CHANNEL_ID, KEY)).toThrow(
        ChannelCredentialError
      );
    }
    // Error messages never echo the secret or ciphertext.
    try {
      decryptChannelCredentials(encrypted.ciphertext, 'email', CHANNEL_ID, OTHER_KEY);
    } catch (error) {
      expect((error as Error).message).not.toContain('smtp-secret-value');
      expect((error as Error).message).not.toContain(encrypted.ciphertext);
    }
  });

  it('requires an explicit key and rejects empty/invalid payloads', () => {
    expect(() => encryptChannelCredentials({}, 'email', CHANNEL_ID, 'short')).toThrow();
    expect(() => encryptChannelCredentials(null as never, 'email', CHANNEL_ID, KEY)).toThrow(
      ChannelCredentialError
    );
    expect(() => encryptChannelCredentials({ a: 'b' }, 'email', CHANNEL_ID, KEY)).not.toThrow();
    expect(() => encryptChannelCredentials({ a: 'b' }, 'bad type!', CHANNEL_ID, KEY)).toThrow(
      ChannelCredentialError
    );
    const previous = process.env.SECURITY_ENCRYPTION_KEY;
    delete process.env.SECURITY_ENCRYPTION_KEY;
    try {
      expect(() => encryptChannelCredentials({ a: 'b' }, 'email', CHANNEL_ID)).toThrow();
    } finally {
      if (previous !== undefined) process.env.SECURITY_ENCRYPTION_KEY = previous;
    }
  });

  it('detects credential-looking keys in non-secret channel config', () => {
    expect(findForbiddenConfigKeys({ groupName: 'Sales', host: 'qyapi.weixin.qq.com' })).toEqual([]);
    expect(findForbiddenConfigKeys({ webhookUrl: 'https://x', nested: { smtpPassword: 'p' } })).toEqual([
      'webhookUrl',
      'nested.smtpPassword',
    ]);
    expect(findForbiddenConfigKeys([{ secret: 'x' }, { ok: true }])).toEqual(['[0].secret']);
  });
});
