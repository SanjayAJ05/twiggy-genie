import express, { type Express, type Request, type Response } from 'express';
import { requireSameOrigin, requireSession } from './authRoutes.ts';
import { getDbPool } from './db.ts';
import {
  addToCart,
  cancelOrder,
  listOrders,
  OrderServiceError,
  placeOrder,
  previewOrder,
  trackOrder,
  viewCart,
} from './orderService.ts';

interface SessionUser {
  id: string;
  email: string;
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

export function registerOrderRoutes(app: Express): void {
  const jsonParser = express.json({ limit: '100kb' });

  app.get('/api/cart', requireSession, async (_req: Request, res: Response) => {
    const user = res.locals.sessionUser as SessionUser;
    const pool = getDbPool();
    if (!pool) {
      res.status(503).json({ code: 'DB_UNAVAILABLE', error: 'Database not configured', reasons: [] });
      return;
    }

    try {
      const cart = await viewCart(pool, user.id);
      res.status(200).json(cart);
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
      const pool = getDbPool();
      if (!pool) {
        res.status(503).json({ code: 'DB_UNAVAILABLE', error: 'Database not configured', reasons: [] });
        return;
      }

      try {
        const cart = await addToCart(pool, user.id, req.body);
        res.status(200).json(cart);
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
      const pool = getDbPool();
      if (!pool) {
        res.status(503).json({ code: 'DB_UNAVAILABLE', error: 'Database not configured', reasons: [] });
        return;
      }

      try {
        const cart = await addToCart(pool, user.id, {
          dish_id: req.params.dishId,
          quantity: 0,
          mode: 'set',
        });
        res.status(200).json(cart);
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
      const pool = getDbPool();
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
      const pool = getDbPool();
      if (!pool) {
        res.status(503).json({ code: 'DB_UNAVAILABLE', error: 'Database not configured', reasons: [] });
        return;
      }

      try {
        const order = await placeOrder(pool, user.id, req.body);
        res.status(201).json(order);
      } catch (error) {
        handleRouteError(res, 'Place order', error);
      }
    },
  );

  app.get('/api/orders', requireSession, async (_req: Request, res: Response) => {
    const user = res.locals.sessionUser as SessionUser;
    const pool = getDbPool();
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

  app.get('/api/orders/:id', requireSession, async (req: Request, res: Response) => {
    const user = res.locals.sessionUser as SessionUser;
    const pool = getDbPool();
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
}
