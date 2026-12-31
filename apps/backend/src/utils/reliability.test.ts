import { afterEach, describe, expect, it, vi } from 'vitest';

const { prismaMock } = vi.hoisted(() => ({
  prismaMock: {
    $queryRaw: vi.fn(),
    operationLock: {
      deleteMany: vi.fn(),
    },
  },
}));

vi.mock('../config', () => ({
  config: {
    OPERATION_LOCK_TTL_MS: 60_000,
    LOG_LEVEL: 'error',
  },
  isDevelopment: false,
  isProduction: false,
  isTest: true,
}));
vi.mock('../prisma/client', () => ({ prisma: prismaMock }));

import { fetchAndConsumeWithTimeoutAndRetry, fetchWithTimeoutAndRetry } from './http';
import { acquireDistributedLock, releaseDistributedLock, withConcurrencyLock } from './concurrency';
import { ConflictError, ServiceUnavailableError } from './errors';

describe('HTTP timeout/retry and distributed concurrency lock utilities', () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  it('retries idempotent calls on transient 503 responses and succeeds', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('busy', { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await fetchWithTimeoutAndRetry('https://example.test/api', {}, {
      retries: 2,
      baseDelayMs: 1,
      timeoutMs: 1_000,
    });

    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('never retries when retries=0 (billable/state-changing requests)', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response('error', { status: 503 }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await fetchWithTimeoutAndRetry('https://llm.example.test/v1/chat', { method: 'POST' }, {
      retries: 0,
      timeoutMs: 1_000,
    });

    expect(res.status).toBe(503);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('keeps timeout active through response-body consumption', async () => {
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) =>
      Promise.resolve({
        ok: true,
        status: 200,
        text: () =>
          new Promise<string>((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => {
              const err = new Error('body aborted');
              err.name = 'AbortError';
              reject(err);
            });
          }),
      } as unknown as Response)
    );

    await expect(
      fetchAndConsumeWithTimeoutAndRetry(
        'https://slow-body.example.test',
        {},
        (r) => r.text(),
        { timeoutMs: 25, retries: 0 }
      )
    ).rejects.toThrow(ServiceUnavailableError);
  });

  it('rejects duplicate lock acquisition with 409 and always releases owned lock on error', async () => {
    prismaMock.$queryRaw.mockResolvedValueOnce([]);
    prismaMock.operationLock.deleteMany.mockResolvedValue({ count: 1 });

    await expect(
      withConcurrencyLock('job:busy', 'Already running', async () => 'never')
    ).rejects.toThrow(ConflictError);
    expect(prismaMock.operationLock.deleteMany).not.toHaveBeenCalled();

    // Acquired lock released in finally even when fn throws
    let capturedOwner = '';
    prismaMock.$queryRaw.mockImplementationOnce(async (_strings: unknown, _key: string, ownerToken: string) => {
      capturedOwner = ownerToken;
      return [{ ownerToken, fencingToken: 1n }];
    });

    await expect(
      withConcurrencyLock('job:fail', 'Already running', async () => {
        throw new Error('boom');
      })
    ).rejects.toThrow('boom');

    expect(prismaMock.operationLock.deleteMany).toHaveBeenCalledWith({
      where: { key: 'job:fail', ownerToken: capturedOwner },
    });

    // Helper sanity check
    prismaMock.$queryRaw.mockResolvedValueOnce([]);
    const denied = await acquireDistributedLock('job:busy', 1000);
    expect(denied.acquired).toBe(false);
    prismaMock.operationLock.deleteMany.mockResolvedValueOnce({ count: 0 });
    expect(await releaseDistributedLock('job:busy', 'wrong-token')).toBe(false);
  });
});
