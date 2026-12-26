import express, { type Express, type Request, type Response } from 'express';
import { requireSameOrigin, requireSession } from './authRoutes.ts';
import { getDbPool } from './db.ts';
import {
  addGroupMember,
  addToCart,
  cancelOrder,
  getGroupOrderState,
  listOrders,
  OrderServiceError,
  placeOrder,
  previewOrder,
  removeGroupMember,
  setGroupOrderEnabled,
  trackOrder,
  viewCart,
  type DbPool,
  type OrderStatus,
  type OrderView,
} from './orderService.ts';
import {
  clearOwnerContributions,
  enrichOwnerCartWithContributors,
  pruneOwnerContributions,
} from './shareService.ts';

export const ORDER_STREAM_POLL_MS = 3_000;
export const ORDER_STREAM_HEARTBEAT_MS = 15_000;
export const ORDER_STREAM_PADDING_BYTES = 2048;

interface SessionUser {
  id: string;
  email: string;
}

export interface OrderStreamWriterLike {
  setHeader(name: string, value: string): unknown;
  flushHeaders?(): void;
  write(chunk: string): unknown;
  on(event: string, listener: () => void): unknown;
  readonly writableEnded: boolean;
}

export interface OrderStreamOptions {
  pollIntervalMs?: number;
  heartbeatMs?: number;
  getNow?: () => Date;
  onError?: (error: unknown) => void;
}

export interface OrderStreamController {
  close: () => void;
  pollOnce: () => Promise<void>;
}

function safeWrite(
  res: OrderStreamWriterLike,
  chunk: string,
  onFailure: () => void,
): boolean {
  if (res.writableEnded) {
    onFailure();
    return false;
  }
  try {
    res.write(chunk);
    return true;
  } catch {
    onFailure();
    return false;
  }
}

export function startOrderStatusStream(
  res: OrderStreamWriterLike,
  pool: DbPool,
  userId: string,
  options?: OrderStreamOptions,
): OrderStreamController {
  const pollIntervalMs = options?.pollIntervalMs ?? ORDER_STREAM_POLL_MS;
  const heartbeatMs = options?.heartbeatMs ?? ORDER_STREAM_HEARTBEAT_MS;
  const getNow = options?.getNow ?? (() => new Date());

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  let closed = false;
  let initialized = false;
  let pollInFlight = false;
  const lastStatusByOrder = new Map<string, OrderStatus>();

  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  const close = () => {
    if (closed) {
      return;
    }
    closed = true;
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  };

  safeWrite(res, `: connected ${' '.repeat(ORDER_STREAM_PADDING_BYTES)}\n\n`, close);

  const emitEvent = (event: string, data: Record<string, unknown>) => {
    if (closed) {
      return;
    }
    safeWrite(res, `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`, close);
  };

  const pollOnce = async () => {
    if (closed || res.writableEnded || pollInFlight) {
      return;
    }
    pollInFlight = true;
    try {
      const { orders } = await listOrders(pool, userId, { now: getNow() });
      if (closed || res.writableEnded) {
        return;
      }
      if (!initialized) {
        initialized = true;
        for (const order of orders) {
          lastStatusByOrder.set(order.order_id, order.status);
        }
        emitEvent('snapshot', { orders });
        return;
      }
      for (const order of orders) {
        const prevStatus = lastStatusByOrder.get(order.order_id);
        if (prevStatus !== order.status) {
          lastStatusByOrder.set(order.order_id, order.status);
          emitEvent('order_status', { order: order as OrderView });
        }
      }
    } catch (error) {
      if (options?.onError) {
        options.onError(error);
      } else {
        console.error(
          'Order status stream poll failed:',
          error instanceof Error ? error.message : 'Unknown error',
        );
      }
    } finally {
      pollInFlight = false;
    }
  };

  heartbeatTimer = setInterval(() => {
    if (closed || res.writableEnded) {
      close();
      return;
    }
    safeWrite(res, ': ping\n\n', close);
  }, heartbeatMs);
  heartbeatTimer.unref?.();

  pollTimer = setInterval(() => {
    void pollOnce();
  }, pollIntervalMs);
  pollTimer.unref?.();

  res.on('close', close);
  void pollOnce();

  return { close, pollOnce };
}

function handleRouteError(res: Response, label: string, error: unknown): void {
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

export function registerOrderRoutes(
  app: Express,
  routeOptions?: {
    getPool?: () => DbPool | null;
    streamOptions?: OrderStreamOptions;
  },
): void {
  const jsonParser = express.json({ limit: '100kb' });
  const resolvePool = routeOptions?.getPool ?? getDbPool;

  app.get('/api/cart', requireSession, async (_req: Request, res: Response) => {
    const user = res.locals.sessionUser as SessionUser;
    const pool = resolvePool();
    if (!pool) {
      res.status(503).json({ code: 'DB_UNAVAILABLE', error: 'Database not configured', reasons: [] });
      return;
    }

    try {
      const cart = await viewCart(pool, user.id);
      const enriched = await enrichOwnerCartWithContributors(pool, user.id, cart);
      res.status(200).json(enriched);
    } catch (error) {
      handleRouteError(res, 'View cart', error);
    }
  });

  app.post(
    '/api/cart',
    requireSameOrigin,
    requireSession,
    jsonParser,
    async (req: Request, res: Response) => {
      const user = res.locals.sessionUser as SessionUser;
      const pool = resolvePool();
      if (!pool) {
        res.status(503).json({ code: 'DB_UNAVAILABLE', error: 'Database not configured', reasons: [] });
        return;
      }

      try {
        const cart = await addToCart(pool, user.id, req.body);
        await pruneOwnerContributions(
          pool,
          user.id,
          cart.items.map((item) => item.dish_id),
        );
        const enriched = await enrichOwnerCartWithContributors(pool, user.id, cart);
        res.status(200).json(enriched);
      } catch (error) {
        handleRouteError(res, 'Add to cart', error);
      }
    },
  );

  app.delete(
    '/api/cart/:dishId',
    requireSameOrigin,
    requireSession,
    async (req: Request, res: Response) => {
      const user = res.locals.sessionUser as SessionUser;
      const pool = resolvePool();
      if (!pool) {
        res.status(503).json({ code: 'DB_UNAVAILABLE', error: 'Database not configured', reasons: [] });
        return;
      }

      try {
        const dishId = String(req.params.dishId ?? '');
        const cart = await addToCart(pool, user.id, {
          dish_id: dishId,
          quantity: 0,
          mode: 'set',
        });
        await clearOwnerContributions(pool, user.id, dishId);
        const enriched = await enrichOwnerCartWithContributors(pool, user.id, cart);
        res.status(200).json(enriched);
      } catch (error) {
        handleRouteError(res, 'Remove cart item', error);
      }
    },
  );

  app.post(
    '/api/orders/preview',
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
        const preview = await previewOrder(pool, user.id);
        res.status(200).json(preview);
      } catch (error) {
        handleRouteError(res, 'Preview order', error);
      }
    },
  );

  app.post(
    '/api/orders',
    requireSameOrigin,
    requireSession,
    jsonParser,
    async (req: Request, res: Response) => {
      const user = res.locals.sessionUser as SessionUser;
      const pool = resolvePool();
      if (!pool) {
        res.status(503).json({ code: 'DB_UNAVAILABLE', error: 'Database not configured', reasons: [] });
        return;
      }

      try {
        const order = await placeOrder(pool, user.id, req.body);
        await clearOwnerContributions(pool, user.id);
        res.status(201).json(order);
      } catch (error) {
        handleRouteError(res, 'Place order', error);
      }
    },
  );

  app.get('/api/orders', requireSession, async (_req: Request, res: Response) => {
    const user = res.locals.sessionUser as SessionUser;
    const pool = resolvePool();
    if (!pool) {
      res.status(503).json({ code: 'DB_UNAVAILABLE', error: 'Database not configured', reasons: [] });
      return;
    }

    try {
      const result = await listOrders(pool, user.id);
      res.status(200).json(result);
    } catch (error) {
      handleRouteError(res, 'List orders', error);
    }
  });

  app.get('/api/orders/stream', requireSession, (req: Request, res: Response) => {
    const user = res.locals.sessionUser as SessionUser;
    const pool = resolvePool();
    if (!pool) {
      res.status(503).json({ code: 'DB_UNAVAILABLE', error: 'Database not configured', reasons: [] });
      return;
    }

    const controller = startOrderStatusStream(res, pool, user.id, routeOptions?.streamOptions);
    req.on('close', () => {
      controller.close();
    });
  });

  app.get('/api/orders/:id', requireSession, async (req: Request, res: Response) => {
    const user = res.locals.sessionUser as SessionUser;
    const pool = resolvePool();
    if (!pool) {
      res.status(503).json({ code: 'DB_UNAVAILABLE', error: 'Database not configured', reasons: [] });
      return;
    }

    try {
      const order = await trackOrder(pool, user.id, { order_id: req.params.id });
      res.status(200).json(order);
    } catch (error) {
      handleRouteError(res, 'Track order', error);
    }
  });

  app.post(
    '/api/orders/:id/cancel',
    requireSameOrigin,
    requireSession,
    async (req: Request, res: Response) => {
      const user = res.locals.sessionUser as SessionUser;
      const pool = getDbPool();
      if (!pool) {
        res.status(503).json({ code: 'DB_UNAVAILABLE', error: 'Database not configured', reasons: [] });
        return;
      }

      try {
        const order = await cancelOrder(pool, user.id, { order_id: req.params.id });
        res.status(200).json(order);
      } catch (error) {
        handleRouteError(res, 'Cancel order', error);
      }
    },
  );

  app.get('/api/group', requireSession, async (_req: Request, res: Response) => {
    const user = res.locals.sessionUser as SessionUser;
    const pool = resolvePool();
    if (!pool) {
      res.status(503).json({ code: 'DB_UNAVAILABLE', error: 'Database not configured', reasons: [] });
      return;
    }

    try {
      const state = await getGroupOrderState(pool, user.id);
      res.status(200).json(state);
    } catch (error) {
      handleRouteError(res, 'Get group order', error);
    }
  });

  app.post(
    '/api/group/members',
    requireSameOrigin,
    requireSession,
    jsonParser,
    async (req: Request, res: Response) => {
      const user = res.locals.sessionUser as SessionUser;
      const pool = resolvePool();
      if (!pool) {
        res.status(503).json({ code: 'DB_UNAVAILABLE', error: 'Database not configured', reasons: [] });
        return;
      }

      try {
        const state = await addGroupMember(pool, user.id, req.body);
        res.status(201).json(state);
      } catch (error) {
        handleRouteError(res, 'Add group member', error);
      }
    },
  );

  app.delete(
    '/api/group/members/:id',
    requireSameOrigin,
    requireSession,
    async (req: Request, res: Response) => {
      const user = res.locals.sessionUser as SessionUser;
      const pool = resolvePool();
      if (!pool) {
        res.status(503).json({ code: 'DB_UNAVAILABLE', error: 'Database not configured', reasons: [] });
        return;
      }

      try {
        const state = await removeGroupMember(pool, user.id, String(req.params.id ?? ''));
        res.status(200).json(state);
      } catch (error) {
        handleRouteError(res, 'Remove group member', error);
      }
    },
  );

  app.put(
    '/api/group/settings',
    requireSameOrigin,
    requireSession,
    jsonParser,
    async (req: Request, res: Response) => {
      const user = res.locals.sessionUser as SessionUser;
      const pool = resolvePool();
      if (!pool) {
        res.status(503).json({ code: 'DB_UNAVAILABLE', error: 'Database not configured', reasons: [] });
        return;
      }

      try {
        const state = await setGroupOrderEnabled(pool, user.id, req.body);
        res.status(200).json(state);
      } catch (error) {
        handleRouteError(res, 'Update group order settings', error);
      }
    },
  );
}
