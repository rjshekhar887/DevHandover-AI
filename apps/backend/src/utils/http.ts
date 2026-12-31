import { ServiceUnavailableError } from './errors';

export interface FetchWithRetryOptions {
  timeoutMs?: number;
  retries?: number;
  baseDelayMs?: number;
  retryableStatuses?: number[];
}

const DEFAULT_RETRYABLE_STATUSES = [429, 502, 503, 504];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Performs fetch with an AbortController timeout and optional bounded retries.
 * Safe default: retries=0 so billable/state-changing requests are never blindly repeated.
 * Pass retries > 0 only for idempotent GET/HEAD operations.
 * When `consume` is provided, the timeout remains active until response-body reading finishes.
 */
export async function fetchWithTimeoutAndRetry(
  url: string,
  init: RequestInit = {},
  options: FetchWithRetryOptions = {}
): Promise<Response> {
  return fetchAndConsumeWithTimeoutAndRetry(url, init, async (res) => res, options);
}

export async function fetchAndConsumeWithTimeoutAndRetry<T>(
  url: string,
  init: RequestInit = {},
  consume: (response: Response) => Promise<T>,
  options: FetchWithRetryOptions = {}
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const maxRetries = Math.max(0, options.retries ?? 0);
  const baseDelayMs = options.baseDelayMs ?? 250;
  const retryableStatuses = new Set(options.retryableStatuses ?? DEFAULT_RETRYABLE_STATUSES);

  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(url, {
        ...init,
        signal: controller.signal,
      });

      if (attempt < maxRetries && retryableStatuses.has(response.status)) {
        const delay = baseDelayMs * 2 ** attempt + Math.floor(Math.random() * 100);
        await sleep(delay);
        continue;
      }

      // Timeout stays active while consuming the response body.
      return await consume(response);
    } catch (error) {
      lastError = error;
      const isAbort = error instanceof Error && error.name === 'AbortError';
      if (isAbort && attempt >= maxRetries) {
        throw new ServiceUnavailableError('Upstream request timed out');
      }
      if (attempt < maxRetries) {
        const delay = baseDelayMs * 2 ** attempt + Math.floor(Math.random() * 100);
        await sleep(delay);
        continue;
      }
    } finally {
      clearTimeout(timer);
    }
  }

  if (lastError instanceof Error && lastError.name === 'AbortError') {
    throw new ServiceUnavailableError('Upstream request timed out');
  }
  throw new ServiceUnavailableError('Upstream request failed');
}
