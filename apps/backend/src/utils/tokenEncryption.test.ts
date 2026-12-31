import { beforeEach, describe, expect, it, vi } from 'vitest';

const KEY_V1 = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const KEY_V2 = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';

const { configMock } = vi.hoisted(() => ({
  configMock: {
    OAUTH_TOKEN_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    OAUTH_TOKEN_ENCRYPTION_KEY_ID: 'v1',
    OAUTH_TOKEN_ENCRYPTION_PREVIOUS_KEYS: '' as string | undefined,
  },
}));

vi.mock('../config', () => ({ config: configMock }));

import {
  decryptOAuthToken,
  encryptOAuthToken,
  isEncryptedToken,
  needsReencryption,
} from './tokenEncryption';

describe('AES-256-GCM OAuth token encryption', () => {
  beforeEach(() => {
    configMock.OAUTH_TOKEN_ENCRYPTION_KEY = KEY_V1;
    configMock.OAUTH_TOKEN_ENCRYPTION_KEY_ID = 'v1';
    configMock.OAUTH_TOKEN_ENCRYPTION_PREVIOUS_KEYS = '';
  });

  it('encrypts with a random IV per call and round-trips cleanly', () => {
    const token = 'gho_synthetic_test_token_value';
    const first = encryptOAuthToken(token);
    const second = encryptOAuthToken(token);

    expect(isEncryptedToken(first)).toBe(true);
    expect(first).not.toContain(token);
    expect(first).not.toBe(second);
    expect(decryptOAuthToken(first)).toBe(token);
    expect(decryptOAuthToken(second)).toBe(token);
  });

  it('rejects tampered ciphertext or auth tag', () => {
    const encrypted = encryptOAuthToken('gho_secret_token');
    const parts = encrypted.split(':');
    parts[5] = parts[5].replace(/^./, (c) => (c === 'a' ? 'b' : 'a'));
    const tampered = parts.join(':');

    expect(() => decryptOAuthToken(tampered)).toThrow();
  });

  it('reads legacy plaintext tokens and marks them for re-encryption', () => {
    const legacy = 'gho_legacy_plaintext_token';
    expect(isEncryptedToken(legacy)).toBe(false);
    expect(needsReencryption(legacy)).toBe(true);
    expect(decryptOAuthToken(legacy)).toBe(legacy);
  });

  it('supports zero-downtime key rotation via OAUTH_TOKEN_ENCRYPTION_PREVIOUS_KEYS', () => {
    const token = 'gho_rotate_me_token';
    const encryptedWithV1 = encryptOAuthToken(token);

    configMock.OAUTH_TOKEN_ENCRYPTION_KEY = KEY_V2;
    configMock.OAUTH_TOKEN_ENCRYPTION_KEY_ID = 'v2';
    configMock.OAUTH_TOKEN_ENCRYPTION_PREVIOUS_KEYS = `v1:${KEY_V1}`;

    expect(needsReencryption(encryptedWithV1)).toBe(true);
    expect(decryptOAuthToken(encryptedWithV1)).toBe(token);

    const encryptedWithV2 = encryptOAuthToken(token);
    expect(needsReencryption(encryptedWithV2)).toBe(false);
    expect(encryptedWithV2.startsWith('enc:v1:v2:')).toBe(true);
    expect(decryptOAuthToken(encryptedWithV2)).toBe(token);
  });
});
