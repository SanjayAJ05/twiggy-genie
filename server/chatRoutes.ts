import express, { type Express, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireSameOrigin, requireSession } from './authRoutes.ts';
import {
  confirmPendingOrder,
  diagnoseGeminiModel,
  getChatHistory,
  runChatTurn,
  type ChatStreamEvent,
} from './chatAgent.ts';
import { getDbPool } from './db.ts';

export const SSE_PADDING_BYTES = 2048;
export const SSE_HEARTBEAT_MS = 10_000;

interface SessionUser {
  id: string;
  email: string;
}

const chatInputSchema = z.object({
  message: z.string().trim().min(1).max(2000),
});

export interface SseWriterLike {
  setHeader(name: string, value: string): unknown;
  flushHeaders?(): void;
  write(chunk: string): unknown;
  readonly writableEnded: boolean;
}

export function setupSse(
  res: SseWriterLike,
  options?: { heartbeatMs?: number },
): {
  emit: (event: ChatStreamEvent) => void;
  closeHeartbeat: () => void;
} {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  // Write an immediate first chunk (>2 KB) so proxies flush headers & events without buffering.
  res.write(`: connected ${' '.repeat(SSE_PADDING_BYTES)}\n\n`);

  const heartbeatMs = options?.heartbeatMs ?? SSE_HEARTBEAT_MS;
  const heartbeat = setInterval(() => {
    if (res.writableEnded) {
      clearInterval(heartbeat);
      return;
    }
    res.write(': ping\n\n');
  }, heartbeatMs);
  heartbeat.unref?.();

  const closeHeartbeat = () => {
    clearInterval(heartbeat);
  };

  const emit = (payload: ChatStreamEvent) => {
    if (res.writableEnded) {
      return;
    }
    res.write(`event: ${payload.event}\n`);
    res.write(`data: ${JSON.stringify(payload.data)}\n\n`);
  };

  return { emit, closeHeartbeat };
}

export function registerChatRoutes(app: Express): void {
  const jsonParser = express.json({ limit: '100kb' });

  app.get('/api/chat/diagnose', requireSession, async (_req: Request, res: Response) => {
    const result = await diagnoseGeminiModel();
    const httpStatus = result.ok
      ? 200
      : result.error?.status === 503
        ? 503
        : result.error?.status === 504
          ? 504
          : 502;
    res.status(httpStatus).json(result);
  });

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

      const disconnectController = new AbortController();
      const { emit, closeHeartbeat } = setupSse(res);
      res.on('close', () => {
        closeHeartbeat();
        if (!res.writableEnded && !disconnectController.signal.aborted) {
          disconnectController.abort(new Error('Client disconnected'));
        }
      });

      try {
        await runChatTurn(pool, user.id, parsed.data.message, emit, {
          signal: disconnectController.signal,
        });
      } finally {
        closeHeartbeat();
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

      const disconnectController = new AbortController();
      const { emit, closeHeartbeat } = setupSse(res);
      res.on('close', () => {
        closeHeartbeat();
        if (!res.writableEnded && !disconnectController.signal.aborted) {
          disconnectController.abort(new Error('Client disconnected'));
        }
      });

      try {
        await confirmPendingOrder(pool, user.id, emit, {
          signal: disconnectController.signal,
        });
      } finally {
        closeHeartbeat();
        if (!res.writableEnded) {
          res.end();
        }
      }
    },
  );
}

