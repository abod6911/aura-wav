/**
 * Unbiased Fisher-Yates shuffle backed by Web Crypto when available.
 * Replaces biased `.sort(() => Math.random() - 0.5)` across all views.
 */
export function fisherYatesShuffle<T>(items: readonly T[]): T[] {
  const result = [...items];
  const n = result.length;
  if (n <= 1) return result;

  const hasCrypto =
    typeof globalThis !== 'undefined' &&
    typeof globalThis.crypto?.getRandomValues === 'function';

  const randomBuf = hasCrypto ? new Uint32Array(n) : null;
  if (randomBuf) {
    globalThis.crypto.getRandomValues(randomBuf);
  }

  for (let i = n - 1; i > 0; i--) {
    const j = randomBuf
      ? randomBuf[i] % (i + 1)
      : Math.floor(Math.random() * (i + 1));
    const tmp = result[i];
    result[i] = result[j];
    result[j] = tmp;
  }

  return result;
}
