import express, { type Express, type Request, type Response } from 'express';
import { requireSameOrigin, requireSession } from './authRoutes.ts';
import { getDbPool } from './db.ts';
import { OrderServiceError, type DbPool } from './orderService.ts';
import { createRateLimiter, type RateLimiter } from './rateLimit.ts';
import {
  addCartItemForGuest,
  createOwnerShareLink,
  getCartForGuest,
  getMenuForGuest,
  getOwnerShareLink,
  getShareLinkInfoForGuest,
  joinGroupViaShareLink,
  removeCartItemForGuest,
  revokeOwnerShareLink,
  SHARE_LINK_TTL_MS,
} from './shareService.ts';

export const GUEST_COOKIE_NAME = 'tg_guest';
const GUEST_COOKIE_MAX_AGE_SECONDS = Math.floor(SHARE_LINK_TTL_MS / 1000);

interface SessionUser {
  id: string;
  email: string;
}

function parseCookies(cookieHeader: string | undefined): Map<string, string> {
  const cookies = new Map<string, string>();
  if (!cookieHeader) {
    return cookies;
  }
  for (const part of cookieHeader.split(';')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const name = part.slice(0, eqIndex).trim();
    const rawValue = part.slice(eqIndex + 1).trim();
    if (!name) {
      continue;
    }
    try {
      cookies.set(name, decodeURIComponent(rawValue));
    } catch {
      cookies.set(name, rawValue);
    }
  }
  return cookies;
}

function extractGuestToken(req: Request): string | null {
  const headerValue = req.headers['x-guest-token'];
  const rawHeader = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  if (typeof rawHeader === 'string' && rawHeader.trim().length > 0) {
    return rawHeader.trim();
  }
  const cookies = parseCookies(req.headers.cookie);
  const cookieVal = cookies.get(GUEST_COOKIE_NAME);
  return cookieVal && cookieVal.trim().length > 0 ? cookieVal.trim() : null;
}

function setGuestCookie(res: Response, token: string): void {
  const encoded = encodeURIComponent(token);
  res.append(
    'Set-Cookie',
    `${GUEST_COOKIE_NAME}=${encoded}; Path=/api/share; Max-Age=${GUEST_COOKIE_MAX_AGE_SECONDS}; HttpOnly; Secure; SameSite=None; Partitioned`,
  );
}

function parseMenuQuery(query: Request['query']):
  | { ok: true; filters: Record<string, unknown> }
  | { ok: false; error: string } {
  const filters: Record<string, unknown> = {};

  if (typeof query.dish_query === 'string' && query.dish_query.trim().length > 0) {
    filters.dish_query = query.dish_query.trim();
  }
  if (typeof query.cuisine === 'string' && query.cuisine.trim().length > 0) {
    filters.cuisine = query.cuisine.trim();
  }
  if (typeof query.max_price === 'string' && query.max_price.trim().length > 0) {
    const parsed = Number(query.max_price.trim());
    if (!Number.isFinite(parsed) || parsed < 0) {
      return { ok: false, error: 'max_price must be a valid non-negative number.' };
    }
    filters.max_price = parsed;
  }
  if (typeof query.min_spice === 'string' && query.min_spice.trim().length > 0) {
    const parsed = Number(query.min_spice.trim());
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 5) {
      return { ok: false, error: 'min_spice must be an integer between 0 and 5.' };
    }
    filters.min_spice = parsed;
  }
  if (typeof query.veg === 'string' && query.veg.trim().length > 0) {
    const normalized = query.veg.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1') {
      filters.veg = true;
    } else if (normalized === 'false' || normalized === '0') {
      filters.veg = false;
    } else {
      return { ok: false, error: 'veg must be true or false.' };
    }
  }

  return { ok: true, filters };
}

function handleShareError(res: Response, label: string, error: unknown): void {
  if (error instanceof OrderServiceError) {
    res.status(error.status).json({
      code: error.code,
      error: error.message,
      reasons: error.reasons,
    });
    return;
  }
  console.error(
    `${label} failed:`,
    error instanceof Error ? error.message : 'Unknown error',
  );
  res.status(500).json({
    code: 'INTERNAL_ERROR',
    error: 'Internal server error',
    reasons: [],
  });
}

export function registerShareRoutes(
  app: Express,
  routeOptions?: {
    getPool?: () => DbPool | null;
    joinRateLimit?: RateLimiter;
    guestRateLimit?: RateLimiter;
    getNow?: () => Date;
  },
): void {
  const jsonParser = express.json({ limit: '50kb' });
  const resolvePool = routeOptions?.getPool ?? getDbPool;
  const serviceOptions = routeOptions?.getNow ? () => ({ now: routeOptions.getNow!() }) : () => undefined;

  const joinLimiter =
    routeOptions?.joinRateLimit ??
    createRateLimiter({
      windowMs: 15 * 60 * 1000,
      max: 15,
    });
  const guestLimiter =
    routeOptions?.guestRateLimit ??
    createRateLimiter({
      windowMs: 15 * 60 * 1000,
      max: 60,
    });

  // Owner endpoints (session-authenticated)
  app.get('/api/group/share', requireSession, async (_req: Request, res: Response) => {
    const user = res.locals.sessionUser as SessionUser;
    const pool = resolvePool();
    if (!pool) {
      res.status(503).json({ code: 'DB_UNAVAILABLE', error: 'Database not configured', reasons: [] });
      return;
    }

    try {
      const view = await getOwnerShareLink(pool, user.id, serviceOptions());
      res.status(200).json(view);
    } catch (error) {
      handleShareError(res, 'Get share link', error);
    }
  });

  app.post(
    '/api/group/share',
    requireSameOrigin,
    requireSession,
    async (_req: Request, res: Response) => {
      const user = res.locals.sessionUser as SessionUser;
      const pool = resolvePool();
      if (!pool) {
        res.status(503).json({ code: 'DB_UNAVAILABLE', error: 'Database not configured', reasons: [] });
        return;
      }

      try {
        const created = await createOwnerShareLink(pool, user.id, serviceOptions());
        res.status(201).json(created);
      } catch (error) {
        handleShareError(res, 'Create share link', error);
      }
    },
  );

  app.delete(
    '/api/group/share',
    requireSameOrigin,
    requireSession,
    async (_req: Request, res: Response) => {
      const user = res.locals.sessionUser as SessionUser;
      const pool = resolvePool();
      if (!pool) {
        res.status(503).json({ code: 'DB_UNAVAILABLE', error: 'Database not configured', reasons: [] });
        return;
      }

      try {
        const result = await revokeOwnerShareLink(pool, user.id, serviceOptions());
        res.status(200).json(result);
      } catch (error) {
        handleShareError(res, 'Revoke share link', error);
      }
    },
  );

  // Guest endpoints (link-scoped, rate-limited, no owner account required)
  app.get(
    '/api/share/:token',
    (req, res, next) => guestLimiter.middleware(req, res, next),
    async (req: Request, res: Response) => {
      const pool = resolvePool();
      if (!pool) {
        res.status(503).json({ code: 'DB_UNAVAILABLE', error: 'Database not configured', reasons: [] });
        return;
      }

      try {
        const info = await getShareLinkInfoForGuest(
          pool,
          String(req.params.token ?? ''),
          extractGuestToken(req),
          serviceOptions(),
        );
        res.status(200).json(info);
      } catch (error) {
        handleShareError(res, 'Get share link info', error);
      }
    },
  );

  app.post(
    '/api/share/:token/join',
    (req, res, next) => joinLimiter.middleware(req, res, next),
    requireSameOrigin,
    jsonParser,
    async (req: Request, res: Response) => {
      const pool = resolvePool();
      if (!pool) {
        res.status(503).json({ code: 'DB_UNAVAILABLE', error: 'Database not configured', reasons: [] });
        return;
      }

      try {
        const joined = await joinGroupViaShareLink(
          pool,
          String(req.params.token ?? ''),
          req.body,
          serviceOptions(),
        );
        setGuestCookie(res, joined.guest_token);
        res.status(201).json(joined);
      } catch (error) {
        handleShareError(res, 'Join group share link', error);
      }
    },
  );

  app.get(
    '/api/share/:token/menu',
    (req, res, next) => guestLimiter.middleware(req, res, next),
    async (req: Request, res: Response) => {
      const pool = resolvePool();
      if (!pool) {
        res.status(503).json({ code: 'DB_UNAVAILABLE', error: 'Database not configured', reasons: [] });
        return;
      }

      const parsedQuery = parseMenuQuery(req.query);
      if (!parsedQuery.ok) {
        res.status(400).json({ code: 'INVALID_INPUT', error: parsedQuery.error, reasons: [] });
        return;
      }

      try {
        const menu = await getMenuForGuest(
          pool,
          String(req.params.token ?? ''),
          extractGuestToken(req),
          parsedQuery.filters,
          serviceOptions(),
        );
        res.status(200).json(menu);
      } catch (error) {
        handleShareError(res, 'Get guest menu', error);
      }
    },
  );

  app.get(
    '/api/share/:token/cart',
    (req, res, next) => guestLimiter.middleware(req, res, next),
    async (req: Request, res: Response) => {
      const pool = resolvePool();
      if (!pool) {
        res.status(503).json({ code: 'DB_UNAVAILABLE', error: 'Database not configured', reasons: [] });
        return;
      }

      try {
        const cart = await getCartForGuest(
          pool,
          String(req.params.token ?? ''),
          extractGuestToken(req),
          serviceOptions(),
        );
        res.status(200).json(cart);
      } catch (error) {
        handleShareError(res, 'Get guest cart', error);
      }
    },
  );

  app.post(
    '/api/share/:token/cart',
    (req, res, next) => guestLimiter.middleware(req, res, next),
    requireSameOrigin,
    jsonParser,
    async (req: Request, res: Response) => {
      const pool = resolvePool();
      if (!pool) {
        res.status(503).json({ code: 'DB_UNAVAILABLE', error: 'Database not configured', reasons: [] });
        return;
      }

      try {
        const cart = await addCartItemForGuest(
          pool,
          String(req.params.token ?? ''),
          extractGuestToken(req),
          req.body,
          serviceOptions(),
        );
        res.status(200).json(cart);
      } catch (error) {
        handleShareError(res, 'Add guest cart item', error);
      }
    },
  );

  app.delete(
    '/api/share/:token/cart/:dishId',
    (req, res, next) => guestLimiter.middleware(req, res, next),
    requireSameOrigin,
    async (req: Request, res: Response) => {
      const pool = resolvePool();
      if (!pool) {
        res.status(503).json({ code: 'DB_UNAVAILABLE', error: 'Database not configured', reasons: [] });
        return;
      }

      try {
        const cart = await removeCartItemForGuest(
          pool,
          String(req.params.token ?? ''),
          extractGuestToken(req),
          String(req.params.dishId ?? ''),
          serviceOptions(),
        );
        res.status(200).json(cart);
      } catch (error) {
        handleShareError(res, 'Remove guest cart item', error);
      }
    },
  );
}
