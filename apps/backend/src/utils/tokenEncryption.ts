/**
 * Authenticated encryption helper (AES-256-GCM) for stored OAuth tokens.
 *
 * Envelope format:
 *   enc:v1:<keyId>:<ivHex>:<authTagHex>:<ciphertextHex>
 *
 * Supports key rotation via OAUTH_TOKEN_ENCRYPTION_KEY_ID and
 * OAUTH_TOKEN_ENCRYPTION_PREVIOUS_KEYS (comma-separated "keyId:hexKey" pairs).
 */

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { config } from '../config';

const ENVELOPE_PREFIX = 'enc:v1:';
const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH_BYTES = 12;
const KEY_LENGTH_BYTES = 32;

export function parseEncryptionKey(raw: string, label = 'OAUTH_TOKEN_ENCRYPTION_KEY'): Buffer {
  const trimmed = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  const decoded = Buffer.from(trimmed, 'base64');
  if (decoded.length === KEY_LENGTH_BYTES) {
    return decoded;
  }
  throw new Error(`${label} must be a 32-byte key encoded as 64 hex chars or base64`);
}

function parsePreviousKeys(raw?: string): Map<string, Buffer> {
  const map = new Map<string, Buffer>();
  if (!raw?.trim()) return map;

  for (const entry of raw.split(',')) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const sepIndex = trimmed.indexOf(':');
    if (sepIndex <= 0 || sepIndex === trimmed.length - 1) {
      throw new Error('OAUTH_TOKEN_ENCRYPTION_PREVIOUS_KEYS entries must have format keyId:key');
    }
    const keyId = trimmed.slice(0, sepIndex).trim();
    const keyValue = trimmed.slice(sepIndex + 1).trim();
    map.set(keyId, parseEncryptionKey(keyValue, `OAUTH_TOKEN_ENCRYPTION_PREVIOUS_KEYS[${keyId}]`));
  }
  return map;
}

function getActiveKey(): { keyId: string; key: Buffer } {
  if (!config.OAUTH_TOKEN_ENCRYPTION_KEY) {
    throw new Error('OAUTH_TOKEN_ENCRYPTION_KEY must be configured to encrypt or decrypt OAuth tokens');
  }
  return {
    keyId: config.OAUTH_TOKEN_ENCRYPTION_KEY_ID || 'v1',
    key: parseEncryptionKey(config.OAUTH_TOKEN_ENCRYPTION_KEY),
  };
}

function getKeyById(keyId: string): Buffer {
  const active = getActiveKey();
  if (keyId === active.keyId) {
    return active.key;
  }
  const previous = parsePreviousKeys(config.OAUTH_TOKEN_ENCRYPTION_PREVIOUS_KEYS);
  const matched = previous.get(keyId);
  if (!matched) {
    throw new Error(`No encryption key configured for keyId "${keyId}"`);
  }
  return matched;
}

export function isEncryptedToken(value: string): boolean {
  return value.startsWith(ENVELOPE_PREFIX);
}

export function needsReencryption(value: string): boolean {
  if (!isEncryptedToken(value)) return true;
  const parts = value.slice(ENVELOPE_PREFIX.length).split(':');
  if (parts.length !== 4) return true;
  const activeKeyId = config.OAUTH_TOKEN_ENCRYPTION_KEY_ID || 'v1';
  return parts[0] !== activeKeyId;
}

export function encryptOAuthToken(plaintext: string): string {
  const { keyId, key } = getActiveKey();
  const iv = randomBytes(IV_LENGTH_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${ENVELOPE_PREFIX}${keyId}:${iv.toString('hex')}:${authTag.toString('hex')}:${ciphertext.toString('hex')}`;
}

export function decryptOAuthToken(stored: string): string {
  if (!isEncryptedToken(stored)) {
    // Allow seamless reads of legacy plaintext tokens until rotated/migrated.
    return stored;
  }

  const parts = stored.slice(ENVELOPE_PREFIX.length).split(':');
  if (parts.length !== 4) {
    throw new Error('Malformed encrypted OAuth token envelope');
  }
  const [keyId, ivHex, authTagHex, ciphertextHex] = parts;
  const key = getKeyById(keyId);
  const iv = Buffer.from(ivHex, 'hex');
  const authTag = Buffer.from(authTagHex, 'hex');
  const ciphertext = Buffer.from(ciphertextHex, 'hex');

  const decipher = createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plaintext.toString('utf8');
}
