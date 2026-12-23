import type { Express, Request, Response } from 'express';
import { getDbPool } from './db.ts';
import {
  getRestaurantMenu,
  menuQuerySchema,
  restaurantIdParamSchema,
  restaurantQuerySchema,
  searchRestaurants,
} from './search.ts';

export function registerSearchRoutes(app: Express): void {
  app.get('/api/restaurants', async (req: Request, res: Response) => {
    const parsed = restaurantQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid query parameters',
        details: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      });
      return;
    }

    const pool = getDbPool();
    if (!pool) {
      res.status(503).json({ error: 'Database not configured' });
      return;
    }

    try {
      const result = await searchRestaurants(pool, parsed.data);
      res.status(200).json(result);
    } catch (error) {
      console.error(
        'Restaurant search failed:',
        error instanceof Error ? error.message : 'Unknown error',
      );
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  app.get('/api/restaurants/:id/menu', async (req: Request, res: Response) => {
    const parsedId = restaurantIdParamSchema.safeParse(req.params.id);
    if (!parsedId.success) {
      res.status(400).json({ error: 'Invalid restaurant id' });
      return;
    }

    const parsedQuery = menuQuerySchema.safeParse(req.query);
    if (!parsedQuery.success) {
      res.status(400).json({
        error: 'Invalid query parameters',
        details: parsedQuery.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      });
      return;
    }

    const pool = getDbPool();
    if (!pool) {
      res.status(503).json({ error: 'Database not configured' });
      return;
    }

    try {
      const result = await getRestaurantMenu(pool, parsedId.data, parsedQuery.data);
      if (!result) {
        res.status(404).json({ error: 'Restaurant not found' });
        return;
      }
      res.status(200).json(result);
    } catch (error) {
      console.error(
        'Restaurant menu lookup failed:',
        error instanceof Error ? error.message : 'Unknown error',
      );
      res.status(500).json({ error: 'Internal server error' });
    }
  });
}
