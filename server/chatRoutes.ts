import express, { type Express, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireSameOrigin, requireSession } from './authRoutes.ts';
import {
  confirmPendingOrder,
  getChatHistory,
  runChatTurn,
  type ChatStreamEvent,
} from './chatAgent.ts';
import { getDbPool } from './db.ts';

interface SessionUser {
  id: string;
  email: string;
}

const chatInputSchema = z.object({
  message: z.string().trim().min(1).max(2000),
});

function setupSse(res: Response): (event: ChatStreamEvent) => void {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  return (payload: ChatStreamEvent) => {
    if (res.writableEnded) {
      return;
    }
    res.write(`event: ${payload.event}\n`);
    res.write(`data: ${JSON.stringify(payload.data)}\n\n`);
  };
}

export function registerChatRoutes(app: Express): void {
  const jsonParser = express.json({ limit: '100kb' });

  app.get('/api/chat/history', requireSession, async (_req: Request, res: Response) => {
    const user = res.locals.sessionUser as SessionUser;
    const pool = getDbPool();
    if (!pool) {
      res.status(503).json({ error: 'Database not configured' });
      return;
    }

    try {
      const history = await getChatHistory(pool, user.id);
      res.status(200).json(history);
    } catch (error) {
      console.error(
        'Chat history fetch failed:',
        error instanceof Error ? error.message : 'Unknown error',
      );
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  app.post(
    '/api/chat',
    requireSameOrigin,
    requireSession,
    jsonParser,
    async (req: Request, res: Response) => {
      const parsed = chatInputSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'Invalid chat message',
          details: parsed.error.issues.map((i) => ({
            path: i.path.join('.'),
            message: i.message,
          })),
        });
        return;
      }

      const user = res.locals.sessionUser as SessionUser;
      const pool = getDbPool();
      if (!pool) {
        res.status(503).json({ error: 'Database not configured' });
        return;
      }

      const emit = setupSse(res);
      try {
        await runChatTurn(pool, user.id, parsed.data.message, emit);
      } finally {
        if (!res.writableEnded) {
          res.end();
        }
      }
    },
  );

  app.post(
    '/api/chat/confirm',
    requireSameOrigin,
    requireSession,
    async (_req: Request, res: Response) => {
      const user = res.locals.sessionUser as SessionUser;
      const pool = getDbPool();
      if (!pool) {
        res.status(503).json({ error: 'Database not configured' });
        return;
      }

      const emit = setupSse(res);
      try {
        await confirmPendingOrder(pool, user.id, emit);
      } finally {
        if (!res.writableEnded) {
          res.end();
        }
      }
    },
  );
}
