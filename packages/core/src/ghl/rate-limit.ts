/** Tracks HighLevel's X-RateLimit-* headers. Docs: https://marketplace.gohighlevel.com/docs/other/rate-limits/ */
export interface RateState {
  burstRemaining?: number;
  burstMax?: number;
  intervalMs: number;
  dailyRemaining?: number;
  dailyResetMs?: number;
  seenAt: number;
}

export class RateLimiter {
  state: RateState = { intervalMs: 10_000, seenAt: 0 };

  observe(headers: Headers, nowMs: number): void {
    const n = (name: string): number | undefined => {
      const v = headers.get(name);
      if (v === null || v === "") return undefined;
      const num = Number(v);
      return Number.isFinite(num) ? num : undefined;
    };
    const next: RateState = { ...this.state, seenAt: nowMs };
    next.burstRemaining = n("x-ratelimit-remaining") ?? next.burstRemaining;
    next.burstMax = n("x-ratelimit-max") ?? next.burstMax;
    next.intervalMs = n("x-ratelimit-interval-milliseconds") ?? next.intervalMs;
    next.dailyRemaining = n("x-ratelimit-daily-remaining") ?? next.dailyRemaining;
    next.dailyResetMs = n("x-ratelimit-daily-reset") ?? next.dailyResetMs;
    this.state = next;
  }

  /** Milliseconds to wait before the next request so the burst window is not exceeded. */
  waitBeforeNext(nowMs: number, reserve = 2): number {
    const { burstRemaining, intervalMs, seenAt } = this.state;
    if (burstRemaining === undefined || burstRemaining > reserve) return 0;
    // No header reports the time left in the window, so be conservative and wait the remainder
    // of one full interval measured from the last response.
    return Math.max(0, seenAt + intervalMs - nowMs);
  }

  dailyExhausted(): boolean {
    return this.state.dailyRemaining === 0;
  }
}
