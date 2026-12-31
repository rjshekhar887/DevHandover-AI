import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchWithTimeoutAndRetry } from './http';
import { isLockActive, withConcurrencyLock } from './concurrency';
import { ConflictError, ServiceUnavailableError } from './errors';

describe('HTTP timeout/retry and concurrency lock utilities', () => {
  afterEach(() => {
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

  it('aborts hung upstream requests and throws ServiceUnavailableError on timeout', async () => {
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      })
    );

    await expect(
      fetchWithTimeoutAndRetry('https://slow.example.test', {}, { timeoutMs: 25, retries: 0 })
    ).rejects.toThrow(ServiceUnavailableError);
  });

  it('rejects duplicate concurrent operations with 409 and always releases lock on failure', async () => {
    let releaseFirst!: () => void;
    const firstPromise = withConcurrencyLock('job:1', 'Already running', () =>
      new Promise<string>((resolve) => {
        releaseFirst = () => resolve('done');
      })
    );

    expect(isLockActive('job:1')).toBe(true);
    await expect(
      withConcurrencyLock('job:1', 'Already running', async () => 'duplicate')
    ).rejects.toThrow(ConflictError);

    releaseFirst();
    expect(await firstPromise).toBe('done');
    expect(isLockActive('job:1')).toBe(false);

    // Lock is released even when the operation throws
    await expect(
      withConcurrencyLock('job:2', 'Already running', async () => {
        throw new Error('boom');
      })
    ).rejects.toThrow('boom');
    expect(isLockActive('job:2')).toBe(false);
  });
});
