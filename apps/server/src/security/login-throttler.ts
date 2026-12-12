interface AttemptRecord {
  failures: number;
  lockedUntilMs: number;
  lastAttemptMs: number;
}

/**
 * Proteção adicional contra força bruta por conta+IP com lockout progressivo exponencial.
 */
export class LoginThrottler {
  private readonly records = new Map<string, AttemptRecord>();
  private readonly maxFreeFailures: number;
  private readonly baseLockoutMs: number;
  private readonly maxLockoutMs: number;

  constructor(options?: {
    maxFreeFailures?: number;
    baseLockoutMs?: number;
    maxLockoutMs?: number;
  }) {
    this.maxFreeFailures = options?.maxFreeFailures ?? 5;
    this.baseLockoutMs = options?.baseLockoutMs ?? 15_000;
    this.maxLockoutMs = options?.maxLockoutMs ?? 15 * 60_000;
  }

  private buildKey(email: string, ip: string): string {
    return `${email.toLowerCase()}|${ip}`;
  }

  checkBlocked(email: string, ip: string, nowMs = Date.now()): { blocked: boolean; retryAfterSeconds: number } {
    const record = this.records.get(this.buildKey(email, ip));
    if (!record) {
      return { blocked: false, retryAfterSeconds: 0 };
    }
    if (record.lockedUntilMs > nowMs) {
      return {
        blocked: true,
        retryAfterSeconds: Math.ceil((record.lockedUntilMs - nowMs) / 1000),
      };
    }
    return { blocked: false, retryAfterSeconds: 0 };
  }

  recordFailure(email: string, ip: string, nowMs = Date.now()): void {
    const key = this.buildKey(email, ip);
    const existing = this.records.get(key);
    const failures = (existing?.failures ?? 0) + 1;
    let lockedUntilMs = 0;

    if (failures >= this.maxFreeFailures) {
      const exponent = failures - this.maxFreeFailures;
      const delay = Math.min(this.baseLockoutMs * 2 ** exponent, this.maxLockoutMs);
      lockedUntilMs = nowMs + delay;
    }

    this.records.set(key, {
      failures,
      lockedUntilMs,
      lastAttemptMs: nowMs,
    });
  }

  recordSuccess(email: string, ip: string): void {
    this.records.delete(this.buildKey(email, ip));
  }
}
