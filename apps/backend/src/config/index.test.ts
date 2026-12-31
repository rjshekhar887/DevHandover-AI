import { describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.DATABASE_URL || 'file:./test.db';
  process.env.NODE_ENV = 'test';
  process.env.DEMO_MODE = 'false';
});

import { envSchema } from './index';

const baseEnv = {
  DATABASE_URL: 'file:./test.db',
};

describe('Environment configuration parsing and security guards', () => {
  it('parses false-like strings as false for DEMO_MODE and CORS_CREDENTIALS', () => {
    for (const raw of ['false', 'FALSE', ' False ', '0']) {
      const parsed = envSchema.safeParse({
        ...baseEnv,
        DEMO_MODE: raw,
        CORS_CREDENTIALS: raw,
      });

      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.DEMO_MODE).toBe(false);
        expect(parsed.data.CORS_CREDENTIALS).toBe(false);
      }
    }
  });

  it('parses true-like strings as true for DEMO_MODE and CORS_CREDENTIALS', () => {
    for (const raw of ['true', 'TRUE', ' true ', '1']) {
      const parsed = envSchema.safeParse({
        ...baseEnv,
        NODE_ENV: 'development',
        DEMO_MODE: raw,
        CORS_CREDENTIALS: raw,
      });

      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.DEMO_MODE).toBe(true);
        expect(parsed.data.CORS_CREDENTIALS).toBe(true);
      }
    }
  });

  it('defaults DEMO_MODE to false and CORS_CREDENTIALS to true when unset or empty', () => {
    const parsed = envSchema.safeParse({
      ...baseEnv,
      DEMO_MODE: '',
      CORS_CREDENTIALS: '',
    });

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.DEMO_MODE).toBe(false);
      expect(parsed.data.CORS_CREDENTIALS).toBe(true);
    }
  });

  it('rejects invalid boolean values instead of coercing them to true', () => {
    for (const invalid of ['yes', 'no', 'maybe', 'on', 'off', '2']) {
      const parsed = envSchema.safeParse({
        ...baseEnv,
        DEMO_MODE: invalid,
      });

      expect(parsed.success).toBe(false);
    }
  });

  it('forbids DEMO_MODE=true when NODE_ENV is production', () => {
    for (const truthy of ['true', '1', true]) {
      const parsed = envSchema.safeParse({
        ...baseEnv,
        NODE_ENV: 'production',
        DEMO_MODE: truthy,
      });

      expect(parsed.success).toBe(false);
      if (!parsed.success) {
        expect(parsed.error.flatten().fieldErrors.DEMO_MODE).toContain(
          'DEMO_MODE cannot be enabled when NODE_ENV is production'
        );
      }
    }
  });

  it('allows production configuration when DEMO_MODE is false and encryption key is valid', () => {
    const validKey = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    const unset = envSchema.safeParse({
      ...baseEnv,
      NODE_ENV: 'production',
      OAUTH_TOKEN_ENCRYPTION_KEY: validKey,
    });
    const explicitFalse = envSchema.safeParse({
      ...baseEnv,
      NODE_ENV: 'production',
      DEMO_MODE: 'false',
      OAUTH_TOKEN_ENCRYPTION_KEY: validKey,
    });

    expect(unset.success).toBe(true);
    expect(explicitFalse.success).toBe(true);
  });

  it('requires a valid 32-byte OAUTH_TOKEN_ENCRYPTION_KEY in production', () => {
    const missing = envSchema.safeParse({ ...baseEnv, NODE_ENV: 'production' });
    const invalid = envSchema.safeParse({
      ...baseEnv,
      NODE_ENV: 'production',
      OAUTH_TOKEN_ENCRYPTION_KEY: 'too-short',
    });

    expect(missing.success).toBe(false);
    expect(invalid.success).toBe(false);
  });
});
