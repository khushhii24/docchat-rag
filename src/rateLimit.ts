// Fixed-window counter: each key gets `max` requests per window, then waits for
// the window to end. Kept in memory, so a restart clears it. max = 0 turns it off.
export class RateLimiter {
  private windows = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private max: number,
    private windowMs: number,
    private now: () => number = Date.now,
  ) {}

  /** Counts the request and returns 0 if it's allowed, otherwise the seconds to wait. */
  hit(key: string): number {
    if (this.max <= 0) return 0;
    const now = this.now();
    const current = this.windows.get(key);
    if (!current || current.resetAt <= now) {
      this.dropExpired(now);
      this.windows.set(key, { count: 1, resetAt: now + this.windowMs });
      return 0;
    }
    if (current.count >= this.max) return Math.ceil((current.resetAt - now) / 1000);
    current.count++;
    return 0;
  }

  // so old visitors don't pile up in memory
  private dropExpired(now: number) {
    for (const [key, w] of this.windows) if (w.resetAt <= now) this.windows.delete(key);
  }
}
