import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import express from 'express';
import { registerOrderRoutes, startOrderStatusStream } from '../server/orderRoutes.ts';
import type { DbPool, DbQueryResult } from '../server/orderService.ts';

interface FakeOrderRow {
  id: string;
  user_id: string;
  restaurant_id: string;
  restaurant_name: string;
  items: Array<{
    dish_id: string;
    name: string;
    quantity: number;
    unit_price: number;
    line_total: number;
    prep_minutes: number;
  }>;
  total: number;
  eta_minutes: number;
  placed_at: Date;
  cancelled_at: Date | null;
}

function createFakeOrderPool(orders: FakeOrderRow[], shouldFail?: () => boolean): DbPool {
  return {
    async query<T = Record<string, unknown>>(
      sql: string,
      params: unknown[] = [],
    ): Promise<DbQueryResult<T>> {
      if (shouldFail?.()) {
        throw new Error('simulated database outage');
      }
      if (sql.includes('FROM orders') && sql.includes('WHERE user_id = $1')) {
        const userId = String(params[0]);
        const rows = orders
          .filter((o) => o.user_id === userId)
          .sort((a, b) => b.placed_at.getTime() - a.placed_at.getTime());
        return { rows: rows as T[] };
      }
      throw new Error(`Unexpected SQL in fake order stream pool: ${sql}`);
    },
    async connect() {
      throw new Error('connect() not expected in order stream tests');
    },
  };
}

function createMockSseResponse() {
  const headers = new Map<string, string>();
  const chunks: string[] = [];
  const closeListeners: Array<() => void> = [];
  const res = {
    writableEnded: false,
    setHeader(name: string, value: string) {
      headers.set(name.toLowerCase(), value);
    },
    flushHeaders() {},
    write(chunk: string) {
      chunks.push(chunk);
      return true;
    },
    on(event: string, listener: () => void) {
      if (event === 'close') {
        closeListeners.push(listener);
      }
    },
    emitClose() {
      this.writableEnded = true;
      for (const listener of closeListeners) {
        listener();
      }
    },
  };
  return { res, headers, chunks };
}

function parseSseEvents(raw: string): Array<{ event: string; data: unknown }> {
  const events: Array<{ event: string; data: unknown }> = [];
  for (const block of raw.split('\n\n')) {
    let eventName = 'message';
    const dataLines: string[] = [];
    for (const line of block.split('\n')) {
      if (!line || line.startsWith(':')) continue;
      if (line.startsWith('event:')) eventName = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
    }
    if (dataLines.length > 0) {
      events.push({ event: eventName, data: JSON.parse(dataLines.join('\n')) });
    }
  }
  return events;
}

describe('GET /api/orders/stream live order tracking', () => {
  it('returns 401 for unauthenticated requests', async () => {
    const app = express();
    const pool = createFakeOrderPool([]);
    registerOrderRoutes(app, { getPool: () => pool });

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');

    try {
      const response = await fetch(`http://127.0.0.1:${addr.port}/api/orders/stream`);
      assert.equal(response.status, 401);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
    }
  });

  it('never sends another user orders in snapshot or status change events', async () => {
    const baseTime = new Date('2026-01-01T10:00:00Z');
    let currentTime = new Date(baseTime.getTime());

    const orders: FakeOrderRow[] = [
      {
        id: 'order-u1',
        user_id: 'user-1',
        restaurant_id: 'R1',
        restaurant_name: 'Chaat House 49',
        items: [{ dish_id: 'D1', name: 'Masala Dosa', quantity: 1, unit_price: 200, line_total: 200, prep_minutes: 15 }],
        total: 200,
        eta_minutes: 20,
        placed_at: baseTime,
        cancelled_at: null,
      },
      {
        id: 'order-u2',
        user_id: 'user-2',
        restaurant_id: 'R2',
        restaurant_name: 'Secret Kitchen',
        items: [{ dish_id: 'D2', name: 'Paneer Tikka', quantity: 1, unit_price: 350, line_total: 350, prep_minutes: 20 }],
        total: 350,
        eta_minutes: 25,
        placed_at: baseTime,
        cancelled_at: null,
      },
    ];

    const pool = createFakeOrderPool(orders);
    const { res, chunks } = createMockSseResponse();

    const controller = startOrderStatusStream(res, pool, 'user-1', {
      pollIntervalMs: 60_000,
      heartbeatMs: 60_000,
      getNow: () => currentTime,
    });

    try {
      // Wait for initial snapshot poll.
      await new Promise((resolve) => setTimeout(resolve, 20));

      // Advance clock so both users' orders transition to ACCEPTED and then PREPARING.
      currentTime = new Date(baseTime.getTime() + 45_000);
      await controller.pollOnce();

      currentTime = new Date(baseTime.getTime() + 90_000);
      await controller.pollOnce();

      const raw = chunks.join('');
      assert.doesNotMatch(raw, /order-u2/);
      assert.doesNotMatch(raw, /Secret Kitchen/);

      const events = parseSseEvents(raw);
      assert.equal(events.length, 3);
      assert.equal(events[0]!.event, 'snapshot');
      const snap = events[0]!.data as { orders: Array<{ order_id: string; status: string }> };
      assert.deepEqual(
        snap.orders.map((o) => ({ id: o.order_id, status: o.status })),
        [{ id: 'order-u1', status: 'PLACED' }],
      );
      assert.equal((events[1]!.data as { order: { order_id: string; status: string } }).order.order_id, 'order-u1');
      assert.equal((events[2]!.data as { order: { order_id: string; status: string } }).order.order_id, 'order-u1');
    } finally {
      res.emitClose();
      controller.close();
    }
  });

  it('sends an order_status event only when status changes, survives DB errors, sends heartbeats, and clears timers on disconnect', async () => {
    const baseTime = new Date('2026-01-01T10:00:00Z');
    let currentTime = new Date(baseTime.getTime());
    let failDb = false;
    let dbErrorCount = 0;

    const orders: FakeOrderRow[] = [
      {
        id: 'order-1',
        user_id: 'user-1',
        restaurant_id: 'R1',
        restaurant_name: 'Chaat House 49',
        items: [{ dish_id: 'D1', name: 'Bhel Puri', quantity: 1, unit_price: 120, line_total: 120, prep_minutes: 10 }],
        total: 120,
        eta_minutes: 15,
        placed_at: baseTime,
        cancelled_at: null,
      },
    ];

    const pool = createFakeOrderPool(orders, () => failDb);
    const { res, headers, chunks } = createMockSseResponse();

    const controller = startOrderStatusStream(res, pool, 'user-1', {
      pollIntervalMs: 60_000,
      heartbeatMs: 25,
      getNow: () => currentTime,
      onError: () => {
        dbErrorCount += 1;
      },
    });

    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(headers.get('content-type'), 'text/event-stream; charset=utf-8');
    assert.ok(chunks.join('').includes(': ping'), 'expected heartbeat comment');

    // Polling again with no status change must NOT send any order_status event.
    currentTime = new Date(baseTime.getTime() + 10_000);
    await controller.pollOnce();
    currentTime = new Date(baseTime.getTime() + 20_000);
    await controller.pollOnce();

    let events = parseSseEvents(chunks.join(''));
    assert.equal(events.length, 1);
    assert.equal(events[0]!.event, 'snapshot');

    // Simulate transient DB error — must not throw or crash.
    failDb = true;
    await controller.pollOnce();
    assert.equal(dbErrorCount, 1);
    failDb = false;

    // Advance to 65s -> transitions from PLACED to PREPARING (1 event only).
    currentTime = new Date(baseTime.getTime() + 65_000);
    await controller.pollOnce();
    // Poll again at 75s -> still PREPARING (no second event).
    currentTime = new Date(baseTime.getTime() + 75_000);
    await controller.pollOnce();

    events = parseSseEvents(chunks.join(''));
    assert.equal(events.length, 2);
    assert.equal(events[1]!.event, 'order_status');
    assert.deepEqual(
      {
        id: (events[1]!.data as { order: { order_id: string; status: string } }).order.order_id,
        status: (events[1]!.data as { order: { order_id: string; status: string } }).order.status,
      },
      { id: 'order-1', status: 'PREPARING' },
    );

    // Disconnect clears timers: no more heartbeats or events after close.
    res.emitClose();
    const countAfterClose = chunks.length;
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(chunks.length, countAfterClose);
  });
});
