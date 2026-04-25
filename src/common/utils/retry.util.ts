const RETRY_DELAYS_MS = [30_000, 120_000, 600_000, 1_800_000, 7_200_000];

export function computeRetryDelayMs(attemptCount: number): number {
  const baseDelay = RETRY_DELAYS_MS[Math.min(attemptCount, RETRY_DELAYS_MS.length - 1)];
  const jitter = Math.floor(baseDelay * 0.1);

  return baseDelay + jitter;
}

export function maxRetryAttempts(): number {
  return RETRY_DELAYS_MS.length;
}
