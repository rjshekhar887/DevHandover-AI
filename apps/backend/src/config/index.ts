/**
 * Centralized configuration for the backend
 * All environment variables are validated and typed here
 */

import { z } from 'zod';

// Strict boolean parser: prevents z.coerce.boolean() from treating "false"/"0" as true.
const envBoolean = (defaultValue: boolean) =>
  z.preprocess((value) => {
    if (value === undefined || value === null || value === '') {
      return defaultValue;
    }
    if (typeof value === 'boolean') {
      return value;
    }
    if (typeof value === 'string') {
      const normalized = value.trim().toLowerCase();
      if (normalized === 'true' || normalized === '1') return true;
      if (normalized === 'false' || normalized === '0') return false;
    }
    return value;
  }, z.boolean());

// Environment schema with validation
export const envSchema = z.object({
  // Server
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().default(3000),
  API_PREFIX: z.string().default('/api/v1'),
  TRUST_PROXY: z.coerce.number().int().min(0).max(10).default(1),
  REQUEST_BODY_LIMIT: z.string().default('1mb'),

  // Rate limiting
  RATE_LIMIT_ENABLED: envBoolean(true),
  RATE_LIMIT_STORE: z.enum(['postgres', 'memory']).default('postgres'),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(20),
  API_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(200),
  EXPENSIVE_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(15),

  // Distributed lock TTL (ms) for expensive analysis / handover jobs
  OPERATION_LOCK_TTL_MS: z.coerce.number().int().positive().default(5 * 60 * 1000),

  // External request timeouts (ms)
  GITHUB_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(15_000),
  LLM_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(45_000),

  // Database
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),

  // CORS & Cookies
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  CORS_CREDENTIALS: envBoolean(true),
  COOKIE_SAME_SITE: z.enum(['lax', 'strict', 'none']).optional(),
  COOKIE_DOMAIN: z.string().optional(),

  // Demo Mode - development/test only; strictly forbidden in production
  DEMO_MODE: envBoolean(false),
  DEMO_USER_EMAIL: z.string().email().default('demo@devhandover.ai'),

  // GitHub OAuth
  GITHUB_CLIENT_ID: z.string().optional(),
  GITHUB_CLIENT_SECRET: z.string().optional(),
  GITHUB_CALLBACK_URL: z.string().url().optional(),

  // OAuth token encryption (AES-256-GCM; 32-byte key as 64 hex chars or base64)
  OAUTH_TOKEN_ENCRYPTION_KEY: z.string().optional(),
  OAUTH_TOKEN_ENCRYPTION_KEY_ID: z.string().min(1).max(32).default('v1'),
  OAUTH_TOKEN_ENCRYPTION_PREVIOUS_KEYS: z.string().optional(),

  // LLM Provider
  LLM_PROVIDER: z.enum(['openai', 'nim', 'custom']).default('openai'),
  LLM_API_KEY: z.string().optional(),
  LLM_BASE_URL: z.string().url().optional(),
  LLM_MODEL: z.string().default('gpt-4o'),

  // JWT
  JWT_SECRET: z.string().optional(),
  JWT_EXPIRES_IN: z.string().default('7d'),

  // Logging
  LOG_LEVEL: z.enum(['error', 'warn', 'info', 'http', 'verbose', 'debug', 'silly']).default('info'),
}).superRefine((data, ctx) => {
  if (data.NODE_ENV === 'production' && data.DEMO_MODE) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['DEMO_MODE'],
      message: 'DEMO_MODE cannot be enabled when NODE_ENV is production',
    });
  }

  if (data.NODE_ENV === 'production' && !data.OAUTH_TOKEN_ENCRYPTION_KEY) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['OAUTH_TOKEN_ENCRYPTION_KEY'],
      message: 'OAUTH_TOKEN_ENCRYPTION_KEY is required when NODE_ENV is production',
    });
  }

  if (data.OAUTH_TOKEN_ENCRYPTION_KEY) {
    const trimmed = data.OAUTH_TOKEN_ENCRYPTION_KEY.trim();
    const isValidHex = /^[0-9a-fA-F]{64}$/.test(trimmed);
    const isValidBase64 = !isValidHex && Buffer.from(trimmed, 'base64').length === 32;
    if (!isValidHex && !isValidBase64) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['OAUTH_TOKEN_ENCRYPTION_KEY'],
        message: 'OAUTH_TOKEN_ENCRYPTION_KEY must be a 32-byte key (64 hex chars or base64)',
      });
    }
  }
});

export const parseEnvConfig = (env: NodeJS.ProcessEnv) => envSchema.safeParse(env);

const parsedEnv = parseEnvConfig(process.env);

if (!parsedEnv.success) {
  console.error('❌ Invalid environment variables:');
  console.error(parsedEnv.error.flatten().fieldErrors);
  process.exit(1);
}

export const config = parsedEnv.data;

export type Config = typeof config;

// Helper to check if we're in production
export const isProduction = config.NODE_ENV === 'production';
export const isDevelopment = config.NODE_ENV === 'development';
export const isTest = config.NODE_ENV === 'test';
export const isDemoMode = !isProduction && config.DEMO_MODE;