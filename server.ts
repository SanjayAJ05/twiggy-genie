import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { registerAuthRoutes, requireApiToken } from './server/authRoutes.ts';
import { closeDbPool, getDbPool } from './server/db.ts';
import { registerSearchRoutes } from './server/routes.ts';
import { ensureSchemaAndSeed } from './server/seed.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT) || 3000;
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

const pingInputSchema = {
  message: z.string().optional().describe('Optional message to echo back.'),
};

const pingOutputSchema = {
  ok: z.boolean(),
  reply: z.string(),
  user_id: z.string(),
  timestamp: z.string(),
};

function createMcpServer(userId: string): McpServer {
  const server = new McpServer({
    name: 'twiggy-genie',
    version: '1.0.0',
  });

  server.registerTool(
    'ping',
    {
      title: 'Ping',
      description: 'Check connectivity to the Twiggy Genie MCP server.',
      inputSchema: pingInputSchema,
      outputSchema: pingOutputSchema,
    },
    async ({ message }) => {
      const output = {
        ok: true,
        reply: message ? `pong: ${message}` : 'pong',
        user_id: userId,
        timestamp: new Date().toISOString(),
      };
      return {
        content: [{ type: 'text', text: JSON.stringify(output) }],
        structuredContent: output,
      };
    },
  );

  return server;
}

function sendMethodNotAllowed(_req: Request, res: Response): void {
  res.status(405).json({
    jsonrpc: '2.0',
    error: {
      code: -32000,
      message: 'Method not allowed.',
    },
    id: null,
  });
}

async function startServer(): Promise<void> {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.get('/api/health', async (_req: Request, res: Response) => {
    const pool = getDbPool();
    if (!pool) {
      res.status(503).json({ ok: false, db: false, error: 'Database not configured' });
      return;
    }

    try {
      await pool.query('select 1');
      res.status(200).json({ ok: true, db: true });
    } catch (error) {
      console.error(
        'Database health check failed:',
        error instanceof Error ? error.message : 'Unknown error',
      );
      res.status(500).json({ ok: false, db: false });
    }
  });

  registerAuthRoutes(app);
  registerSearchRoutes(app);

  app.use('/mcp', requireApiToken);

  app.post(
    '/mcp',
    express.json({ limit: '1mb' }),
    async (req: Request, res: Response) => {
      const userId = String(res.locals.userId ?? '');
      const server = createMcpServer(userId);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });

      res.on('close', () => {
        void transport.close();
        void server.close();
      });

      try {
        await server.connect(transport);
        await transport.handleRequest(req, res, req.body);
      } catch (error) {
        console.error(
          'MCP request error:',
          error instanceof Error ? error.message : 'Unknown error',
        );
        if (!res.headersSent) {
          res.status(500).json({
            jsonrpc: '2.0',
            error: {
              code: -32603,
              message: 'Internal server error',
            },
            id: null,
          });
        }
      }
    },
  );

  app.get('/mcp', sendMethodNotAllowed);
  app.delete('/mcp', sendMethodNotAllowed);

  app.use(
    (err: unknown, req: Request, res: Response, next: NextFunction): void => {
      if (
        err &&
        typeof err === 'object' &&
        'status' in err &&
        err.status === 400 &&
        req.path === '/mcp'
      ) {
        res.status(400).json({
          jsonrpc: '2.0',
          error: {
            code: -32700,
            message: 'Parse error: Invalid JSON',
          },
          id: null,
        });
        return;
      }
      next(err);
    },
  );

  if (IS_PRODUCTION) {
    const distDir = path.resolve(__dirname, 'dist');
    const indexHtml = path.join(distDir, 'index.html');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
    }
    app.get('*', (req: Request, res: Response) => {
      if (req.path.startsWith('/api/') || req.path === '/mcp') {
        res.status(404).json({ error: 'Not found' });
        return;
      }
      if (!fs.existsSync(indexHtml)) {
        res.status(404).send('Build output not found');
        return;
      }
      res.sendFile(indexHtml);
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const pool = getDbPool();
  if (pool) {
    try {
      const seedResult = await ensureSchemaAndSeed(pool);
      if (seedResult.seeded) {
        console.log(
          `Seeded ${seedResult.restaurantsCount} restaurants and ${seedResult.dishesCount} dishes`,
        );
      }
    } catch (error) {
      console.error(
        'Database initialization failed:',
        error instanceof Error ? error.message : 'Unknown error',
      );
    }
  }

  const httpServer = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Twiggy Genie server listening on port ${PORT}`);
  });

  const shutdown = (): void => {
    httpServer.close(() => {
      void closeDbPool().finally(() => process.exit(0));
    });
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

startServer().catch((error) => {
  console.error(
    'Failed to start server:',
    error instanceof Error ? error.message : 'Unknown error',
  );
  process.exit(1);
});
