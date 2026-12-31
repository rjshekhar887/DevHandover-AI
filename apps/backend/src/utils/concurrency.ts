import { ConflictError } from './errors';

const activeLocks = new Set<string>();

/**
 * Prevents duplicate concurrent expensive operations for the same resource key.
 * Always releases the lock in finally so failed operations never leave it stuck.
 */
export async function withConcurrencyLock<T>(
  key: string,
  message: string,
  fn: () => Promise<T>
): Promise<T> {
  if (activeLocks.has(key)) {
    throw new ConflictError(message);
  }

  activeLocks.add(key);
  try {
    return await fn();
  } finally {
    activeLocks.delete(key);
  }
}

export function isLockActive(key: string): boolean {
  return activeLocks.has(key);
}
