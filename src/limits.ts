export function envInt(name: string, fallback: number): number {
  const n = Number(process.env[name]);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

/** Fixed-window per-key request limiter, held in memory. */
export class RateLimiter {
  private hits = new Map<string, { count: number; resetAt: number }>();
  constructor(private max: number, private windowMs: number, private now = Date.now) {}

  /** Returns 0 if allowed, otherwise seconds until the window resets. */
  take(key: string): number {
    const t = this.now();
    if (this.hits.size > 10000) for (const [k, v] of this.hits) if (v.resetAt <= t) this.hits.delete(k);
    let h = this.hits.get(key);
    if (!h || h.resetAt <= t) {
      h = { count: 0, resetAt: t + this.windowMs };
      this.hits.set(key, h);
    }
    if (h.count >= this.max) return Math.ceil((h.resetAt - t) / 1000);
    h.count++;
    return 0;
  }
}

/** Counts model calls per UTC day. */
export class DailyBudget {
  private day = '';
  private used = 0;
  constructor(private max: number, private now = Date.now) {}

  take(): boolean {
    const day = new Date(this.now()).toISOString().slice(0, 10);
    if (day !== this.day) { this.day = day; this.used = 0; }
    if (this.used >= this.max) return false;
    this.used++;
    return true;
  }
}
