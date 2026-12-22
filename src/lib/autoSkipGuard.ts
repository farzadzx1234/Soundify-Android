export interface AutoSkipGuardOptions {
  maxSkips?: number;
  windowMs?: number;
}

export interface AutoSkipGuard {
  /**
   * Records an automatic skip attempt and returns true if allowed,
   * or false if the rapid-skip circuit breaker tripped.
   */
  canAutoSkip: (nowMs?: number) => boolean;
  /**
   * Resets consecutive skip tracking after stable playback or explicit user control.
   */
  reset: () => void;
  /**
   * Current skip count inside the active time window (useful for tests/diagnostics).
   */
  getCount: () => number;
}

export function createAutoSkipGuard(options: AutoSkipGuardOptions = {}): AutoSkipGuard {
  const maxSkips = Math.max(1, options.maxSkips ?? 3);
  const windowMs = Math.max(1_000, options.windowMs ?? 12_000);
  let count = 0;
  let windowStartMs = 0;

  return {
    canAutoSkip(nowMs = Date.now()): boolean {
      if (windowStartMs <= 0 || nowMs - windowStartMs > windowMs) {
        windowStartMs = nowMs;
        count = 1;
        return true;
      }
      count += 1;
      return count <= maxSkips;
    },
    reset(): void {
      count = 0;
      windowStartMs = 0;
    },
    getCount(): number {
      return count;
    },
  };
}
