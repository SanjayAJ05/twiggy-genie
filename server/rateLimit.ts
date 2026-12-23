import type { Request, Response, NextFunction } from 'express';

interface Bucket {
  count: number;
  resetAt: number;
}

export interface RateLimiterOptions {
  windowMs: number;
  max: number;
  now?: () => number;
}

export interface RateLimitCheck {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export interface RateLimiter {
  check(key: string): RateLimitCheck;
  middleware(req: Request, res: Response, next: NextFunction): void;
}

export function createRateLimiter(options: RateLimiterOptions): RateLimiter {
  const buckets = new Map<string, Bucket>();
  const nowFn = options.now ?? (() => Date.now());
  let lastPrune = nowFn();

  function prune(now: number): void {
    if (now - lastPrune < options.windowMs) {
      return;
    }
    lastPrune = now;
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= now) {
        buckets.delete(key);
      }
    }
  }

  function check(key: string): RateLimitCheck {
    const now = nowFn();
    prune(now);

    const existing = buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + options.windowMs });
      return {
        allowed: true,
        remaining: Math.max(0, options.max - 1),
        retryAfterSeconds: 0,
      };
    }

    if (existing.count >= options.max) {
      const retryAfterSeconds = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds,
      };
    }

    existing.count += 1;
    return {
      allowed: true,
      remaining: Math.max(0, options.max - existing.count),
      retryAfterSeconds: 0,
    };
  }

  function middleware(req: Request, res: Response, next: NextFunction): void {
    const key = req.ip || req.socket.remoteAddress || 'unknown';
    const result = check(key);
    if (!result.allowed) {
      res.setHeader('Retry-After', String(result.retryAfterSeconds));
      res.status(429).json({ error: 'Too many requests, please try again later.' });
      return;
    }
    next();
  }

  return { check, middleware };
}
