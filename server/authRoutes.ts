import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import type pg from 'pg';
import {
  generateId,
  generateOpaqueToken,
  hashPassword,
  hashToken,
  safeEqualHex,
  verifyPassword,
} from './crypto.ts';
import { getDbPool } from './db.ts';
import {
  createTokenInputSchema,
  evalTokenInputSchema,
  loginInputSchema,
  profileInputSchema,
  signupInputSchema,
} from './normalize.ts';
import { createRateLimiter } from './rateLimit.ts';

export const SESSION_COOKIE_NAME = 'tg_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const authRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
});

const evalTokenRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 120,
});

const SESSION_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: 'lax' as const,
  path: '/',
};

interface ProfileRow {
  city: string;
  address: string;
  lat: number | null;
  lng: number | null;
  diet: string;
  allergens: string[];
  budget: number;
  updated_at: Date | string;
}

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

function getSessionTokenFromCookie(req: Request): string | null {
  const cookies = parseCookies(req.headers.cookie);
  const value = cookies.get(SESSION_COOKIE_NAME);
  return value && value.length > 0 ? value : null;
}

function isSameOriginIfPresent(req: Request): boolean {
  const originHeader = req.headers.origin;
  if (!originHeader) {
    return true;
  }
  let originHost: string;
  try {
    originHost = new URL(originHeader).host.toLowerCase();
  } catch {
    return false;
  }

  const forwardedHost = req.headers['x-forwarded-host'];
  const expectedHostRaw = Array.isArray(forwardedHost)
    ? forwardedHost[0]
    : forwardedHost?.split(',')[0] ?? req.headers.host;

  if (!expectedHostRaw) {
    return false;
  }
  return originHost === expectedHostRaw.trim().toLowerCase();
}

export function requireSameOrigin(req: Request, res: Response, next: NextFunction): void {
  if (!isSameOriginIfPresent(req)) {
    res.status(403).json({ error: 'Cross-origin request forbidden' });
    return;
  }
  next();
}

function serializeProfile(row: ProfileRow) {
  return {
    city: row.city,
    address: row.address,
    lat: row.lat,
    lng: row.lng,
    diet: row.diet,
    allergens: Array.isArray(row.allergens) ? row.allergens : [],
    budget: row.budget,
    updated_at: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at,
  };
}

function formatZodIssues(issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>) {
  return issues.map((issue) => ({
    path: issue.path.map(String).join('.'),
    message: issue.message,
  }));
}

async function createSessionForUser(
  clientOrPool: pg.Pool | pg.PoolClient,
  userId: string,
): Promise<string> {
  const rawToken = generateOpaqueToken();
  const sessionId = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  await clientOrPool.query(
    'INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, $3)',
    [sessionId, userId, expiresAt],
  );
  return rawToken;
}

async function fetchUserAndProfile(
  pool: pg.Pool,
  userId: string,
): Promise<{ user: SessionUser; profile: ProfileRow } | null> {
  const result = await pool.query<
    ProfileRow & { user_id: string; email: string }
  >(
    `SELECT
      u.id AS user_id,
      u.email,
      p.city,
      p.address,
      p.lat,
      p.lng,
      p.diet,
      p.allergens,
      p.budget,
      p.updated_at
    FROM users u
    INNER JOIN profiles p ON p.user_id = u.id
    WHERE u.id = $1`,
    [userId],
  );
  const row = result.rows[0];
  if (!row) {
    return null;
  }
  return {
    user: { id: row.user_id, email: row.email },
    profile: row,
  };
}

export async function requireSession(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const rawToken = getSessionTokenFromCookie(req);
  if (!rawToken) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  const pool = getDbPool();
  if (!pool) {
    res.status(503).json({ error: 'Database not configured' });
    return;
  }

  try {
    const sessionId = hashToken(rawToken);
    const result = await pool.query<{ user_id: string; email: string }>(
      `SELECT u.id AS user_id, u.email
      FROM sessions s
      INNER JOIN users u ON u.id = s.user_id
      WHERE s.id = $1 AND s.expires_at > NOW()`,
      [sessionId],
    );
    const row = result.rows[0];
    if (!row) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    res.locals.sessionUser = { id: row.user_id, email: row.email } satisfies SessionUser;
    next();
  } catch (error) {
    console.error(
      'Session lookup failed:',
      error instanceof Error ? error.message : 'Unknown error',
    );
    res.status(500).json({ error: 'Internal server error' });
  }
}

export async function requireApiToken(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const authHeader = req.headers.authorization;
  if (!authHeader) {
    res.setHeader('WWW-Authenticate', 'Bearer');
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }

  const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
  if (!match) {
    res.setHeader('WWW-Authenticate', 'Bearer');
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }

  const pool = getDbPool();
  if (!pool) {
    res.setHeader('WWW-Authenticate', 'Bearer');
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }

  const providedHash = hashToken(match[1]);
  try {
    const result = await pool.query<{ id: string; user_id: string; token_hash: string }>(
      `SELECT id, user_id, token_hash
      FROM api_tokens
      WHERE token_hash = $1 AND revoked_at IS NULL`,
      [providedHash],
    );
    const row = result.rows[0];
    if (!row || !safeEqualHex(row.token_hash, providedHash)) {
      res.setHeader('WWW-Authenticate', 'Bearer');
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    res.locals.userId = row.user_id;
    void pool.query(
      'UPDATE api_tokens SET last_used_at = NOW() WHERE id = $1',
      [row.id],
    ).catch(() => {});
    next();
  } catch (error) {
    console.error(
      'API token verification failed:',
      error instanceof Error ? error.message : 'Unknown error',
    );
    res.setHeader('WWW-Authenticate', 'Bearer');
    res.status(401).json({ error: 'Unauthorized' });
  }
}

export async function authenticateSessionOrBearer(
  pool: Pick<pg.Pool, 'query'>,
  headers: { authorization?: string; cookie?: string; origin?: string; host?: string; 'x-forwarded-host'?: string | string[] },
): Promise<
  | { ok: true; user: SessionUser; authMethod: 'bearer' | 'cookie' }
  | { ok: false; status: 401 | 403; error: string; wwwAuthenticate?: boolean }
> {
  const authHeader = headers.authorization;
  if (authHeader !== undefined) {
    const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
    if (!match) {
      return { ok: false, status: 401, error: 'Unauthorized', wwwAuthenticate: true };
    }
    const providedHash = hashToken(match[1]);
    const result = await pool.query<{
      id: string;
      user_id: string;
      email: string;
      token_hash: string;
    }>(
      `SELECT t.id, t.user_id, u.email, t.token_hash
      FROM api_tokens t
      INNER JOIN users u ON u.id = t.user_id
      WHERE t.token_hash = $1 AND t.revoked_at IS NULL`,
      [providedHash],
    );
    const row = result.rows[0];
    if (!row || !safeEqualHex(row.token_hash, providedHash)) {
      return { ok: false, status: 401, error: 'Unauthorized', wwwAuthenticate: true };
    }
    void pool
      .query('UPDATE api_tokens SET last_used_at = NOW() WHERE id = $1', [row.id])
      .catch(() => {});
    return {
      ok: true,
      user: { id: row.user_id, email: row.email },
      authMethod: 'bearer',
    };
  }

  // Cookie authentication path: always enforce same-origin check.
  const fakeReq = { headers } as Request;
  if (!isSameOriginIfPresent(fakeReq)) {
    return { ok: false, status: 403, error: 'Cross-origin request forbidden' };
  }

  const rawToken = getSessionTokenFromCookie(fakeReq);
  if (!rawToken) {
    return { ok: false, status: 401, error: 'Authentication required' };
  }

  const sessionId = hashToken(rawToken);
  const result = await pool.query<{ user_id: string; email: string }>(
    `SELECT u.id AS user_id, u.email
    FROM sessions s
    INNER JOIN users u ON u.id = s.user_id
    WHERE s.id = $1 AND s.expires_at > NOW()`,
    [sessionId],
  );
  const row = result.rows[0];
  if (!row) {
    return { ok: false, status: 401, error: 'Authentication required' };
  }
  return {
    ok: true,
    user: { id: row.user_id, email: row.email },
    authMethod: 'cookie',
  };
}

export async function requireSessionOrApiToken(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const pool = getDbPool();
  if (!pool) {
    res.status(503).json({ error: 'Database not configured' });
    return;
  }

  try {
    const auth = await authenticateSessionOrBearer(pool, {
      authorization: req.headers.authorization,
      cookie: req.headers.cookie,
      origin: req.headers.origin,
      host: req.headers.host,
      'x-forwarded-host': req.headers['x-forwarded-host'],
    });
    if (!auth.ok) {
      if (auth.wwwAuthenticate) {
        res.setHeader('WWW-Authenticate', 'Bearer');
      }
      res.status(auth.status).json({ error: auth.error });
      return;
    }
    res.locals.sessionUser = auth.user;
    res.locals.authMethod = auth.authMethod;
    next();
  } catch (error) {
    console.error(
      'Auth check failed:',
      error instanceof Error ? error.message : 'Unknown error',
    );
    res.status(500).json({ error: 'Internal server error' });
  }
}

let dummyPasswordHashPromise: Promise<string> | null = null;
function getDummyPasswordHash(): Promise<string> {
  if (!dummyPasswordHashPromise) {
    dummyPasswordHashPromise = hashPassword(generateOpaqueToken());
  }
  return dummyPasswordHashPromise;
}

export function registerAuthRoutes(app: Express): void {
  const jsonParser = express.json({ limit: '100kb' });

  app.post(
    '/api/auth/signup',
    requireSameOrigin,
    authRateLimiter.middleware,
    jsonParser,
    async (req: Request, res: Response) => {
      const parsed = signupInputSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Invalid signup input',
          details: formatZodIssues(parsed.error.issues),
        });
        return;
      }

      const pool = getDbPool();
      if (!pool) {
        res.status(503).json({ error: 'Database not configured' });
        return;
      }

      const userId = generateId();
      const { email, password } = parsed.data;
      const city = parsed.data.city ?? 'Bengaluru';
      const address = parsed.data.address ?? '';
      const diet = parsed.data.diet ?? 'veg';
      const allergens = parsed.data.allergens ?? [];
      const budget = parsed.data.budget ?? 500;

      const client = await pool.connect();
      try {
        const passwordHash = await hashPassword(password);
        await client.query('BEGIN');

        await client.query(
          `INSERT INTO users (id, email, password_hash, is_eval)
          VALUES ($1, $2, $3, FALSE)`,
          [userId, email, passwordHash],
        );

        const profileResult = await client.query<ProfileRow>(
          `INSERT INTO profiles (user_id, city, address, lat, lng, diet, allergens, budget)
          VALUES ($1, $2, $3, NULL, NULL, $4, $5, $6)
          RETURNING city, address, lat, lng, diet, allergens, budget, updated_at`,
          [userId, city, address, diet, allergens, budget],
        );

        const sessionToken = await createSessionForUser(client, userId);
        await client.query('COMMIT');

        res.cookie(SESSION_COOKIE_NAME, sessionToken, {
          ...SESSION_COOKIE_OPTIONS,
          maxAge: SESSION_TTL_MS,
        });
        res.status(201).json({
          user: { id: userId, email },
          profile: serializeProfile(profileResult.rows[0]),
        });
      } catch (error) {
        await client.query('ROLLBACK');
        const pgCode =
          error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
        if (pgCode === '23505') {
          res.status(409).json({ error: 'An account with that email already exists' });
          return;
        }
        console.error(
          'Signup failed:',
          error instanceof Error ? error.message : 'Unknown error',
        );
        res.status(500).json({ error: 'Internal server error' });
      } finally {
        client.release();
      }
    },
  );

  app.post(
    '/api/auth/login',
    requireSameOrigin,
    authRateLimiter.middleware,
    jsonParser,
    async (req: Request, res: Response) => {
      const parsed = loginInputSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Invalid login input',
          details: formatZodIssues(parsed.error.issues),
        });
        return;
      }

      const pool = getDbPool();
      if (!pool) {
        res.status(503).json({ error: 'Database not configured' });
        return;
      }

      try {
        const result = await pool.query<{
          id: string;
          email: string;
          password_hash: string;
          is_eval: boolean;
        }>(
          'SELECT id, email, password_hash, is_eval FROM users WHERE email = $1',
          [parsed.data.email],
        );
        const user = result.rows[0];
        if (!user || user.is_eval) {
          await verifyPassword(parsed.data.password, await getDummyPasswordHash());
          res.status(401).json({ error: 'Invalid email or password' });
          return;
        }

        const valid = await verifyPassword(parsed.data.password, user.password_hash);
        if (!valid) {
          res.status(401).json({ error: 'Invalid email or password' });
          return;
        }

        const sessionToken = await createSessionForUser(pool, user.id);
        const full = await fetchUserAndProfile(pool, user.id);
        if (!full) {
          res.status(500).json({ error: 'Internal server error' });
          return;
        }

        res.cookie(SESSION_COOKIE_NAME, sessionToken, {
          ...SESSION_COOKIE_OPTIONS,
          maxAge: SESSION_TTL_MS,
        });
        res.status(200).json({
          user: full.user,
          profile: serializeProfile(full.profile),
        });
      } catch (error) {
        console.error(
          'Login failed:',
          error instanceof Error ? error.message : 'Unknown error',
        );
        res.status(500).json({ error: 'Internal server error' });
      }
    },
  );

  app.post('/api/auth/logout', requireSameOrigin, async (req: Request, res: Response) => {
    const rawToken = getSessionTokenFromCookie(req);
    const pool = getDbPool();
    if (rawToken && pool) {
      try {
        await pool.query('DELETE FROM sessions WHERE id = $1', [hashToken(rawToken)]);
      } catch (error) {
        console.error(
          'Logout session cleanup failed:',
          error instanceof Error ? error.message : 'Unknown error',
        );
      }
    }
    res.clearCookie(SESSION_COOKIE_NAME, SESSION_COOKIE_OPTIONS);
    res.status(200).json({ ok: true });
  });

  app.get('/api/profile', requireSession, async (_req: Request, res: Response) => {
    const sessionUser = res.locals.sessionUser as SessionUser;
    const pool = getDbPool();
    if (!pool) {
      res.status(503).json({ error: 'Database not configured' });
      return;
    }

    try {
      const full = await fetchUserAndProfile(pool, sessionUser.id);
      if (!full) {
        res.status(404).json({ error: 'Profile not found' });
        return;
      }
      res.status(200).json({
        user: full.user,
        profile: serializeProfile(full.profile),
      });
    } catch (error) {
      console.error(
        'Profile fetch failed:',
        error instanceof Error ? error.message : 'Unknown error',
      );
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  app.put(
    '/api/profile',
    requireSameOrigin,
    requireSession,
    jsonParser,
    async (req: Request, res: Response) => {
      const sessionUser = res.locals.sessionUser as SessionUser;
      const parsed = profileInputSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Invalid profile input',
          details: formatZodIssues(parsed.error.issues),
        });
        return;
      }

      const pool = getDbPool();
      if (!pool) {
        res.status(503).json({ error: 'Database not configured' });
        return;
      }

      const { city, address, lat, lng, diet, allergens, budget } = parsed.data;
      try {
        const result = await pool.query<ProfileRow>(
          `UPDATE profiles
          SET city = $1,
              address = $2,
              lat = $3,
              lng = $4,
              diet = $5,
              allergens = $6,
              budget = $7,
              updated_at = NOW()
          WHERE user_id = $8
          RETURNING city, address, lat, lng, diet, allergens, budget, updated_at`,
          [city, address, lat ?? null, lng ?? null, diet, allergens, budget, sessionUser.id],
        );

        const row = result.rows[0];
        if (!row) {
          res.status(404).json({ error: 'Profile not found' });
          return;
        }
        res.status(200).json({
          user: sessionUser,
          profile: serializeProfile(row),
        });
      } catch (error) {
        console.error(
          'Profile update failed:',
          error instanceof Error ? error.message : 'Unknown error',
        );
        res.status(500).json({ error: 'Internal server error' });
      }
    },
  );

  app.post(
    '/api/tokens',
    requireSameOrigin,
    requireSession,
    jsonParser,
    async (req: Request, res: Response) => {
      const sessionUser = res.locals.sessionUser as SessionUser;
      const parsed = createTokenInputSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({
          error: 'Invalid token request',
          details: formatZodIssues(parsed.error.issues),
        });
        return;
      }

      const pool = getDbPool();
      if (!pool) {
        res.status(503).json({ error: 'Database not configured' });
        return;
      }

      const tokenId = generateId();
      const rawToken = generateOpaqueToken();
      const tokenHash = hashToken(rawToken);

      try {
        const result = await pool.query<{
          id: string;
          name: string;
          created_at: Date | string;
        }>(
          `INSERT INTO api_tokens (id, user_id, name, token_hash)
          VALUES ($1, $2, $3, $4)
          RETURNING id, name, created_at`,
          [tokenId, sessionUser.id, parsed.data.name, tokenHash],
        );
        const row = result.rows[0];
        res.status(201).json({
          id: row.id,
          name: row.name,
          token: rawToken,
          created_at: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
        });
      } catch (error) {
        console.error(
          'API token creation failed:',
          error instanceof Error ? error.message : 'Unknown error',
        );
        res.status(500).json({ error: 'Internal server error' });
      }
    },
  );

  app.get('/api/tokens', requireSession, async (_req: Request, res: Response) => {
    const sessionUser = res.locals.sessionUser as SessionUser;
    const pool = getDbPool();
    if (!pool) {
      res.status(503).json({ error: 'Database not configured' });
      return;
    }

    try {
      const result = await pool.query<{
        id: string;
        name: string;
        created_at: Date | string;
        last_used_at: Date | string | null;
        revoked_at: Date | string | null;
      }>(
        `SELECT id, name, created_at, last_used_at, revoked_at
        FROM api_tokens
        WHERE user_id = $1
        ORDER BY created_at DESC`,
        [sessionUser.id],
      );
      res.status(200).json({ tokens: result.rows });
    } catch (error) {
      console.error(
        'API token list failed:',
        error instanceof Error ? error.message : 'Unknown error',
      );
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  app.post(
    '/api/eval/token',
    evalTokenRateLimiter.middleware,
    jsonParser,
    async (req: Request, res: Response) => {
      const parsed = evalTokenInputSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Invalid eval token input',
          details: formatZodIssues(parsed.error.issues),
        });
        return;
      }

      const pool = getDbPool();
      if (!pool) {
        res.status(503).json({ error: 'Database not configured' });
        return;
      }

      const userId = generateId();
      const email = `eval-${userId}@twiggy-genie.local`;
      const rawToken = generateOpaqueToken();
      const tokenHash = hashToken(rawToken);
      const tokenId = generateId();
      const { diet, allergens, city, budget } = parsed.data;

      const client = await pool.connect();
      try {
        const unusablePasswordHash = await hashPassword(generateOpaqueToken());
        await client.query('BEGIN');

        await client.query(
          `INSERT INTO users (id, email, password_hash, is_eval)
          VALUES ($1, $2, $3, TRUE)`,
          [userId, email, unusablePasswordHash],
        );

        await client.query(
          `INSERT INTO profiles (user_id, city, address, lat, lng, diet, allergens, budget)
          VALUES ($1, $2, '', NULL, NULL, $3, $4, $5)`,
          [userId, city, diet, allergens, budget],
        );

        await client.query(
          `INSERT INTO api_tokens (id, user_id, name, token_hash)
          VALUES ($1, $2, 'Eval Token', $3)`,
          [tokenId, userId, tokenHash],
        );

        await client.query('COMMIT');
        res.status(201).json({ token: rawToken });
      } catch (error) {
        await client.query('ROLLBACK');
        console.error(
          'Eval token creation failed:',
          error instanceof Error ? error.message : 'Unknown error',
        );
        res.status(500).json({ error: 'Internal server error' });
      } finally {
        client.release();
      }
    },
  );

  // Return clean JSON on malformed JSON bodies under /api/.
  app.use((err: unknown, req: Request, res: Response, next: NextFunction): void => {
    if (
      err &&
      typeof err === 'object' &&
      'status' in err &&
      err.status === 400 &&
      req.path.startsWith('/api/')
    ) {
      res.status(400).json({ error: 'Invalid JSON body' });
      return;
    }
    next(err);
  });
}
