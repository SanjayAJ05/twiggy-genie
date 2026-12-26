import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import express from 'express';
import { hashToken } from '../server/crypto.ts';
import { registerOrderRoutes } from '../server/orderRoutes.ts';
import {
  addGroupMember,
  addToCart,
  MAX_GROUP_MEMBERS,
  OrderServiceError,
  placeOrder,
  previewOrder,
  viewCart,
  type DbClient,
  type DbPool,
  type DbQueryResult,
} from '../server/orderService.ts';
import { createRateLimiter } from '../server/rateLimit.ts';
import { registerShareRoutes } from '../server/shareRoutes.ts';
import {
  addCartItemForGuest,
  createOwnerShareLink,
  enrichOwnerCartWithContributors,
  getCartForGuest,
  getMenuForGuest,
  getOwnerShareLink,
  getShareLinkInfoForGuest,
  joinGroupViaShareLink,
  removeCartItemForGuest,
  revokeOwnerShareLink,
  SHARE_LINK_TTL_MS,
  type ContributionRecord,
  type GuestSessionRecord,
  type ShareLinkRecord,
} from '../server/shareService.ts';

interface FakeProfile {
  user_id: string;
  city: string;
  address: string;
  lat: number | null;
  lng: number | null;
  diet: string;
  allergens: string[];
  budget: number;
}

interface FakeRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

interface FakeDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

interface FakeGroupMember {
  id: string;
  user_id: string;
  name: string;
  diet: string;
  allergens: string[];
  created_at: Date;
}

interface FakeCartItem {
  user_id: string;
  restaurant_id: string;
  dish_id: string;
  quantity: number;
}

interface FakeConfirmation {
  id: string;
  user_id: string;
  restaurant_id: string;
  cart_snapshot: unknown;
  cart_hash: string;
  total: number;
  requires_extra_confirmation: boolean;
  extra_confirmation_reasons: string[];
  expires_at: Date;
  used_at: Date | null;
}

interface FakeOrder {
  id: string;
  user_id: string;
  restaurant_id: string;
  restaurant_name: string;
  confirmation_id: string;
  items: unknown;
  total: number;
  eta_minutes: number;
  placed_at: Date;
  cancelled_at: Date | null;
}

interface FakeDbState {
  profiles: Map<string, FakeProfile>;
  restaurants: Map<string, FakeRestaurant>;
  dishes: Map<string, FakeDish>;
  groupMembers: Map<string, FakeGroupMember>;
  groupEnabled: Map<string, boolean>;
  cart: Map<string, FakeCartItem>;
  confirmations: Map<string, FakeConfirmation>;
  chatPending: Map<string, Record<string, unknown>>;
  orders: Map<string, FakeOrder>;
  shareLinks: Map<string, ShareLinkRecord>;
  guestSessions: Map<string, GuestSessionRecord>;
  contributions: Map<string, ContributionRecord>;
}

function createFakeShareDb(): { pool: DbPool; state: FakeDbState } {
  const state: FakeDbState = {
    profiles: new Map([
      [
        'owner-a',
        {
          user_id: 'owner-a',
          city: 'Bengaluru',
          address: 'Secret Indiranagar Flat 402',
          lat: 12.9716,
          lng: 77.6412,
          diet: 'veg',
          allergens: ['peanut'],
          budget: 1234,
        },
      ],
      [
        'owner-b',
        {
          user_id: 'owner-b',
          city: 'Mumbai',
          address: 'Bandra Private Lane',
          lat: 19.0596,
          lng: 72.8295,
          diet: 'nonveg',
          allergens: [],
          budget: 999,
        },
      ],
    ]),
    restaurants: new Map([
      [
        'R1',
        {
          id: 'R1',
          name: 'Spice Garden',
          city: 'Bengaluru',
          cuisine: 'North Indian',
          lat: 12.975,
          lng: 77.645,
          rating: 4.5,
          open_hours: '00:00-23:59',
          is_open: true,
          price_band: 2,
        },
      ],
      [
        'R2',
        {
          id: 'R2',
          name: 'Mumbai Grill',
          city: 'Mumbai',
          cuisine: 'Coastal',
          lat: 19.06,
          lng: 72.83,
          rating: 4.3,
          open_hours: '00:00-23:59',
          is_open: true,
          price_band: 2,
        },
      ],
    ]),
    dishes: new Map([
      [
        'D_CHICKEN',
        {
          id: 'D_CHICKEN',
          restaurant_id: 'R1',
          name: 'Chicken Tikka',
          veg_type: 'nonveg',
          jain_friendly: false,
          spice_level: 3,
          allergens: [],
          price: 300,
          prep_minutes: 20,
          rating: 4.6,
        },
      ],
      [
        'D_PANEER',
        {
          id: 'D_PANEER',
          restaurant_id: 'R1',
          name: 'Paneer Butter Masala',
          veg_type: 'veg',
          jain_friendly: false,
          spice_level: 2,
          allergens: ['dairy'],
          price: 260,
          prep_minutes: 18,
          rating: 4.7,
        },
      ],
      [
        'D_PEANUT',
        {
          id: 'D_PEANUT',
          restaurant_id: 'R1',
          name: 'Peanut Chaat',
          veg_type: 'veg',
          jain_friendly: true,
          spice_level: 2,
          allergens: ['peanut'],
          price: 120,
          prep_minutes: 8,
          rating: 4.1,
        },
      ],
      [
        'D_JAIN_DAL',
        {
          id: 'D_JAIN_DAL',
          restaurant_id: 'R1',
          name: 'Jain Yellow Dal',
          veg_type: 'veg',
          jain_friendly: true,
          spice_level: 1,
          allergens: [],
          price: 180,
          prep_minutes: 12,
          rating: 4.4,
        },
      ],
      [
        'D_RICE',
        {
          id: 'D_RICE',
          restaurant_id: 'R1',
          name: 'Steamed Rice',
          veg_type: 'veg',
          jain_friendly: true,
          spice_level: 0,
          allergens: [],
          price: 100,
          prep_minutes: 10,
          rating: 4.0,
        },
      ],
      [
        'D_MUMBAI_DAL',
        {
          id: 'D_MUMBAI_DAL',
          restaurant_id: 'R2',
          name: 'Mumbai Dal Fry',
          veg_type: 'veg',
          jain_friendly: true,
          spice_level: 1,
          allergens: [],
          price: 160,
          prep_minutes: 12,
          rating: 4.2,
        },
      ],
    ]),
    groupMembers: new Map(),
    groupEnabled: new Map(),
    cart: new Map(),
    confirmations: new Map(),
    chatPending: new Map(),
    orders: new Map(),
    shareLinks: new Map(),
    guestSessions: new Map(),
    contributions: new Map(),
  };

  let createdCounter = 0;

  async function execute<T>(
    rawSql: string,
    params: unknown[] = [],
  ): Promise<DbQueryResult<T>> {
    const sql = rawSql.replace(/\s+/g, ' ').trim();

    if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') {
      return { rows: [] };
    }
    if (sql.startsWith('SELECT pg_advisory_xact_lock')) {
      return { rows: [] };
    }

    if (sql.startsWith('DELETE FROM chat_pending_confirmations WHERE user_id = $1')) {
      state.chatPending.delete(String(params[0]));
      return { rows: [] };
    }

    if (sql.startsWith('UPDATE order_confirmations SET expires_at = $1 WHERE user_id = $2')) {
      const [newExpiry, userId] = params as [Date, string];
      for (const conf of state.confirmations.values()) {
        if (conf.user_id === userId && conf.used_at === null && conf.expires_at > newExpiry) {
          conf.expires_at = newExpiry;
        }
      }
      return { rows: [] };
    }

    // group_share_links
    if (sql.includes('FROM group_share_links WHERE token_hash = $1')) {
      const hash = String(params[0]);
      const found = [...state.shareLinks.values()].find((l) => l.token_hash === hash);
      return { rows: found ? ([{ ...found }] as T[]) : [] };
    }

    if (sql.includes('FROM group_share_links WHERE owner_user_id = $1 AND revoked_at IS NULL AND expires_at > $2')) {
      const [ownerId, now] = params as [string, Date];
      const matches = [...state.shareLinks.values()]
        .filter((l) => l.owner_user_id === ownerId && l.revoked_at === null && new Date(l.expires_at).getTime() > now.getTime())
        .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
      return { rows: matches.slice(0, 1).map((m) => ({ ...m })) as T[] };
    }

    if (sql.includes('SELECT id FROM group_share_links WHERE owner_user_id = $1 AND revoked_at IS NULL')) {
      const ownerId = String(params[0]);
      const matches = [...state.shareLinks.values()]
        .filter((l) => l.owner_user_id === ownerId && l.revoked_at === null)
        .map((l) => ({ id: l.id }));
      return { rows: matches as T[] };
    }

    if (sql.startsWith('UPDATE group_share_links SET revoked_at = $1 WHERE owner_user_id = $2 AND revoked_at IS NULL')) {
      const [revokedAt, ownerId] = params as [Date, string];
      for (const link of state.shareLinks.values()) {
        if (link.owner_user_id === ownerId && link.revoked_at === null) {
          link.revoked_at = revokedAt;
        }
      }
      return { rows: [] };
    }

    if (sql.startsWith('INSERT INTO group_share_links')) {
      const [id, ownerUserId, tokenHash, expiresAt, createdAt] = params as [
        string,
        string,
        string,
        Date,
        Date,
      ];
      state.shareLinks.set(id, {
        id,
        owner_user_id: ownerUserId,
        token_hash: tokenHash,
        expires_at: expiresAt,
        revoked_at: null,
        created_at: createdAt,
      });
      return { rows: [] };
    }

    // group_guest_sessions
    if (sql.includes('SELECT id FROM group_guest_sessions WHERE share_link_id = $1')) {
      const linkId = String(params[0]);
      const rows = [...state.guestSessions.values()]
        .filter((s) => s.share_link_id === linkId)
        .map((s) => ({ id: s.id }));
      return { rows: rows as T[] };
    }

    if (sql.startsWith('DELETE FROM group_guest_sessions WHERE share_link_id = $1')) {
      const linkId = String(params[0]);
      for (const [id, s] of state.guestSessions.entries()) {
        if (s.share_link_id === linkId) {
          state.guestSessions.delete(id);
        }
      }
      return { rows: [] };
    }

    if (sql.includes('FROM group_guest_sessions WHERE token_hash = $1')) {
      const hash = String(params[0]);
      const found = [...state.guestSessions.values()].find((s) => s.token_hash === hash);
      return { rows: found ? ([{ ...found }] as T[]) : [] };
    }

    if (sql.startsWith('INSERT INTO group_guest_sessions')) {
      const [id, shareLinkId, ownerUserId, memberId, tokenHash, createdAt] = params as [
        string,
        string,
        string,
        string,
        string,
        Date,
      ];
      state.guestSessions.set(id, {
        id,
        share_link_id: shareLinkId,
        owner_user_id: ownerUserId,
        member_id: memberId,
        token_hash: tokenHash,
        created_at: createdAt,
      });
      return { rows: [] };
    }

    // group_cart_contributions
    if (sql.includes('FROM group_cart_contributions WHERE owner_user_id = $1')) {
      const ownerId = String(params[0]);
      const rows = [...state.contributions.values()]
        .filter((c) => c.owner_user_id === ownerId)
        .map((c) => ({ ...c }));
      return { rows: rows as T[] };
    }

    if (sql.startsWith('INSERT INTO group_cart_contributions')) {
      const [ownerUserId, dishId, contributorId, contributorName, quantity] = params as [
        string,
        string,
        string,
        string,
        number,
        Date,
      ];
      const key = `${ownerUserId}:${dishId}:${contributorId}`;
      const existing = state.contributions.get(key);
      if (existing) {
        existing.quantity += quantity;
        existing.contributor_name = contributorName;
      } else {
        state.contributions.set(key, {
          owner_user_id: ownerUserId,
          dish_id: dishId,
          contributor_id: contributorId,
          contributor_name: contributorName,
          quantity,
        });
      }
      return { rows: [] };
    }

    if (sql.startsWith('DELETE FROM group_cart_contributions WHERE owner_user_id = $1 AND dish_id = $2 AND contributor_id = $3')) {
      const [ownerId, dishId, contributorId] = params as [string, string, string];
      state.contributions.delete(`${ownerId}:${dishId}:${contributorId}`);
      return { rows: [] };
    }

    if (sql.startsWith('DELETE FROM group_cart_contributions WHERE owner_user_id = $1 AND dish_id = $2')) {
      const [ownerId, dishId] = params as [string, string];
      for (const [k, c] of state.contributions.entries()) {
        if (c.owner_user_id === ownerId && c.dish_id === dishId) {
          state.contributions.delete(k);
        }
      }
      return { rows: [] };
    }

    if (sql.startsWith('DELETE FROM group_cart_contributions WHERE owner_user_id = $1 AND NOT')) {
      const [ownerId, activeIds] = params as [string, string[]];
      const activeSet = new Set(activeIds);
      for (const [k, c] of state.contributions.entries()) {
        if (c.owner_user_id === ownerId && !activeSet.has(c.dish_id)) {
          state.contributions.delete(k);
        }
      }
      return { rows: [] };
    }

    if (sql.startsWith('DELETE FROM group_cart_contributions WHERE owner_user_id = $1')) {
      const ownerId = String(params[0]);
      for (const [k, c] of state.contributions.entries()) {
        if (c.owner_user_id === ownerId) {
          state.contributions.delete(k);
        }
      }
      return { rows: [] };
    }

    // profiles
    if (sql.includes('FROM profiles WHERE user_id = $1')) {
      const p = state.profiles.get(String(params[0]));
      if (!p) return { rows: [] };
      if (sql.startsWith('SELECT city FROM profiles')) {
        return { rows: [{ city: p.city } as T] };
      }
      return { rows: [{ ...p, allergens: [...p.allergens] }] as T[] };
    }

    // group settings & members
    if (sql.includes('FROM group_order_settings WHERE user_id = $1')) {
      const userId = String(params[0]);
      if (!state.groupEnabled.has(userId)) return { rows: [] };
      return { rows: [{ enabled: state.groupEnabled.get(userId) === true } as T] };
    }

    if (sql.startsWith('INSERT INTO group_order_settings')) {
      state.groupEnabled.set(String(params[0]), Boolean(params[1]));
      return { rows: [] };
    }

    if (sql.includes('FROM group_members WHERE user_id = $1')) {
      const userId = String(params[0]);
      const rows = [...state.groupMembers.values()]
        .filter((m) => m.user_id === userId)
        .sort((a, b) => a.created_at.getTime() - b.created_at.getTime() || a.id.localeCompare(b.id))
        .map((m) => ({ ...m, allergens: [...m.allergens] }));
      return { rows: rows as T[] };
    }

    if (sql.startsWith('INSERT INTO group_members')) {
      createdCounter += 1;
      const [id, userId, name, diet, allergens] = params as [
        string,
        string,
        string,
        string,
        string[],
      ];
      state.groupMembers.set(id, {
        id,
        user_id: userId,
        name,
        diet,
        allergens: [...allergens],
        created_at: new Date(Date.UTC(2026, 0, 1, 10, 0, createdCounter)),
      });
      return { rows: [] };
    }

    if (sql.startsWith('DELETE FROM group_members WHERE id = $1 AND user_id = $2')) {
      const [id, userId] = params as [string, string];
      const existing = state.groupMembers.get(id);
      if (!existing || existing.user_id !== userId) return { rows: [] };
      state.groupMembers.delete(id);
      return { rows: [{ id } as T] };
    }

    // restaurants & dishes
    if (sql.includes('FROM restaurants r WHERE LOWER(r.city) = LOWER($1)')) {
      const city = String(params[0]).toLowerCase();
      const rows = [...state.restaurants.values()].filter((r) => r.city.toLowerCase() === city);
      return { rows: rows as T[] };
    }

    if (sql.includes('FROM restaurants WHERE id = $1')) {
      const r = state.restaurants.get(String(params[0]));
      return { rows: r ? ([{ ...r }] as T[]) : [] };
    }

    if (sql.includes('FROM dishes d WHERE d.restaurant_id = ANY($1::text[])')) {
      const restIds = new Set(params[0] as string[]);
      let dishes = [...state.dishes.values()].filter((d) => restIds.has(d.restaurant_id));
      if (sql.includes("d.veg_type = 'veg' AND d.jain_friendly = TRUE")) {
        dishes = dishes.filter((d) => d.veg_type === 'veg' && d.jain_friendly);
      } else if (sql.includes("d.veg_type = 'veg'")) {
        dishes = dishes.filter((d) => d.veg_type === 'veg');
      } else if (sql.includes("d.veg_type IN ('veg', 'egg')")) {
        dishes = dishes.filter((d) => d.veg_type === 'veg' || d.veg_type === 'egg');
      }
      if (sql.includes('NOT (d.allergens && $2::text[])')) {
        const excluded = new Set(params[1] as string[]);
        dishes = dishes.filter((d) => !d.allergens.some((a) => excluded.has(a)));
      }
      return { rows: dishes.map((d) => ({ ...d, allergens: [...d.allergens] })) as T[] };
    }

    if (sql.includes('FROM dishes WHERE id = ANY($1::text[])')) {
      const ids = new Set(params[0] as string[]);
      const rows = [...state.dishes.values()]
        .filter((d) => ids.has(d.id))
        .map((d) => ({ ...d, allergens: [...d.allergens] }));
      return { rows: rows as T[] };
    }

    if (sql.includes('FROM dishes WHERE id = $1')) {
      const d = state.dishes.get(String(params[0]));
      return { rows: d ? ([{ ...d, allergens: [...d.allergens] }] as T[]) : [] };
    }

    // cart
    if (sql.includes('FROM cart_items c')) {
      const userId = String(params[0]);
      const rows = [...state.cart.values()]
        .filter((c) => c.user_id === userId)
        .map((c) => {
          const r = state.restaurants.get(c.restaurant_id)!;
          const d = state.dishes.get(c.dish_id)!;
          return {
            restaurant_id: c.restaurant_id,
            restaurant_name: r.name,
            dish_id: c.dish_id,
            dish_name: d.name,
            quantity: c.quantity,
            unit_price: d.price,
            prep_minutes: d.prep_minutes,
          };
        })
        .sort((a, b) => a.dish_id.localeCompare(b.dish_id));
      return { rows: rows as T[] };
    }

    if (sql.startsWith('SELECT restaurant_id, dish_id, quantity FROM cart_items WHERE user_id = $1')) {
      const userId = String(params[0]);
      const rows = [...state.cart.values()]
        .filter((c) => c.user_id === userId)
        .map((c) => ({
          restaurant_id: c.restaurant_id,
          dish_id: c.dish_id,
          quantity: c.quantity,
        }));
      return { rows: rows as T[] };
    }

    if (sql.startsWith('SELECT quantity FROM cart_items WHERE user_id = $1 AND dish_id = $2')) {
      const item = state.cart.get(`${params[0]}:${params[1]}`);
      return { rows: item ? ([{ quantity: item.quantity }] as T[]) : [] };
    }

    if (sql.startsWith('INSERT INTO cart_items')) {
      const [userId, restaurantId, dishId, quantity] = params as [string, string, string, number];
      state.cart.set(`${userId}:${dishId}`, {
        user_id: userId,
        restaurant_id: restaurantId,
        dish_id: dishId,
        quantity,
      });
      return { rows: [] };
    }

    if (sql.startsWith('DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2')) {
      state.cart.delete(`${params[0]}:${params[1]}`);
      return { rows: [] };
    }

    if (sql.startsWith('DELETE FROM cart_items WHERE user_id = $1')) {
      const userId = String(params[0]);
      for (const [key, item] of state.cart.entries()) {
        if (item.user_id === userId) state.cart.delete(key);
      }
      return { rows: [] };
    }

    // confirmations & orders
    if (sql.startsWith('INSERT INTO order_confirmations')) {
      const [id, userId, restaurantId, snapshotJson, cartHash, total, reqExtra, reasons, expiresAt] =
        params as [string, string, string, string, string, number, boolean, string[], Date];
      state.confirmations.set(id, {
        id,
        user_id: userId,
        restaurant_id: restaurantId,
        cart_snapshot: JSON.parse(snapshotJson),
        cart_hash: cartHash,
        total,
        requires_extra_confirmation: reqExtra,
        extra_confirmation_reasons: [...reasons],
        expires_at: expiresAt,
        used_at: null,
      });
      return { rows: [] };
    }

    if (sql.includes('FROM order_confirmations WHERE id = $1')) {
      const conf = state.confirmations.get(String(params[0]));
      return { rows: conf ? ([{ ...conf }] as T[]) : [] };
    }

    if (sql.startsWith('UPDATE order_confirmations SET used_at = $1 WHERE id = $2')) {
      const conf = state.confirmations.get(String(params[1]));
      if (conf) conf.used_at = params[0] as Date;
      return { rows: [] };
    }

    if (sql.startsWith('INSERT INTO orders')) {
      const [id, userId, restId, restName, confId, itemsJson, total, eta, placedAt] = params as [
        string,
        string,
        string,
        string,
        string,
        string,
        number,
        number,
        Date,
      ];
      const order: FakeOrder = {
        id,
        user_id: userId,
        restaurant_id: restId,
        restaurant_name: restName,
        confirmation_id: confId,
        items: JSON.parse(itemsJson),
        total,
        eta_minutes: eta,
        placed_at: placedAt,
        cancelled_at: null,
      };
      state.orders.set(id, order);
      return { rows: [{ ...order } as T] };
    }

    throw new Error(`Unhandled SQL in shareGroup test fake DB: ${sql}`);
  }

  const pool: DbPool = {
    query: <T>(sql: string, params?: unknown[]) => execute<T>(sql, params),
    async connect(): Promise<DbClient> {
      return {
        query: <T>(sql: string, params?: unknown[]) => execute<T>(sql, params),
        release() {},
      };
    },
  };

  return { pool, state };
}

const T0 = new Date('2026-06-01T12:00:00Z');
const OPTS = { now: T0, enforceOpenHours: false };

describe('Shared-link group ordering', () => {
  it('stores only hashed tokens, expires after 2 hours, and allows one active link per owner', async () => {
    const { pool, state } = createFakeShareDb();

    const first = await createOwnerShareLink(pool, 'owner-a', { now: T0 });
    assert.ok(first.token.length >= 32);
    assert.equal(first.path, `/join/${first.token}`);

    // Verify DB stores SHA-256 hash, never raw token.
    const storedFirst = state.shareLinks.get(first.id);
    assert.ok(storedFirst);
    assert.equal(storedFirst.token_hash, hashToken(first.token));
    assert.notEqual(storedFirst.token_hash, first.token);
    assert.equal(new Date(storedFirst.expires_at).getTime(), T0.getTime() + SHARE_LINK_TTL_MS);

    // Guest joins first link.
    const joined = await joinGroupViaShareLink(
      pool,
      first.token,
      { name: 'Asha', diet: 'veg', allergens: ['dairy'] },
      OPTS,
    );
    const storedSession = [...state.guestSessions.values()][0];
    assert.ok(storedSession);
    assert.equal(storedSession.token_hash, hashToken(joined.guest_token));
    assert.notEqual(storedSession.token_hash, joined.guest_token);

    // Creating a second link revokes the first and deletes old guest sessions.
    const second = await createOwnerShareLink(pool, 'owner-a', {
      now: new Date(T0.getTime() + 60_000),
    });
    const ownerView = await getOwnerShareLink(pool, 'owner-a', {
      now: new Date(T0.getTime() + 60_000),
    });
    assert.equal(ownerView.active, true);
    assert.equal(ownerView.link?.id, second.id);
    assert.equal(state.guestSessions.size, 0);

    await assert.rejects(
      () => getShareLinkInfoForGuest(pool, first.token, joined.guest_token, OPTS),
      (err: unknown) => err instanceof OrderServiceError && err.status === 410 && err.code === 'SHARE_LINK_REVOKED',
    );
  });

  it('stops working immediately when link expires or is revoked', async () => {
    const { pool } = createFakeShareDb();
    const link = await createOwnerShareLink(pool, 'owner-a', { now: T0 });
    const joined = await joinGroupViaShareLink(
      pool,
      link.token,
      { name: 'Rohan', diet: 'veg', allergens: [] },
      OPTS,
    );

    // Expired link (> 2 hours)
    const afterExpiry = { now: new Date(T0.getTime() + SHARE_LINK_TTL_MS + 1000), enforceOpenHours: false };
    await assert.rejects(
      () => getShareLinkInfoForGuest(pool, link.token, joined.guest_token, afterExpiry),
      (err: unknown) => err instanceof OrderServiceError && err.status === 410 && err.code === 'SHARE_LINK_EXPIRED',
    );
    await assert.rejects(
      () => joinGroupViaShareLink(pool, link.token, { name: 'Late', diet: 'veg', allergens: [] }, afterExpiry),
      (err: unknown) => err instanceof OrderServiceError && err.status === 410 && err.code === 'SHARE_LINK_EXPIRED',
    );
    await assert.rejects(
      () => getMenuForGuest(pool, link.token, joined.guest_token, {}, afterExpiry),
      (err: unknown) => err instanceof OrderServiceError && err.status === 410 && err.code === 'SHARE_LINK_EXPIRED',
    );
    await assert.rejects(
      () => getCartForGuest(pool, link.token, joined.guest_token, afterExpiry),
      (err: unknown) => err instanceof OrderServiceError && err.status === 410 && err.code === 'SHARE_LINK_EXPIRED',
    );
    await assert.rejects(
      () => addCartItemForGuest(pool, link.token, joined.guest_token, { dish_id: 'D_RICE', quantity: 1 }, afterExpiry),
      (err: unknown) => err instanceof OrderServiceError && err.status === 410 && err.code === 'SHARE_LINK_EXPIRED',
    );
    await assert.rejects(
      () => removeCartItemForGuest(pool, link.token, joined.guest_token, 'D_RICE', afterExpiry),
      (err: unknown) => err instanceof OrderServiceError && err.status === 410 && err.code === 'SHARE_LINK_EXPIRED',
    );

    // Revoked link stops working immediately even before expiry.
    const revoked = await revokeOwnerShareLink(pool, 'owner-a', { now: new Date(T0.getTime() + 1000) });
    assert.equal(revoked.revoked, true);

    await assert.rejects(
      () => getShareLinkInfoForGuest(pool, link.token, joined.guest_token, OPTS),
      (err: unknown) => err instanceof OrderServiceError && err.status === 410 && err.code === 'SHARE_LINK_REVOKED',
    );
    await assert.rejects(
      () => addCartItemForGuest(pool, link.token, joined.guest_token, { dish_id: 'D_RICE', quantity: 1 }, OPTS),
      (err: unknown) => err instanceof OrderServiceError && err.status === 410 && err.code === 'SHARE_LINK_REVOKED',
    );
  });

  it('isolates guest sessions across links, items, and owner PII/allergies', async () => {
    const { pool } = createFakeShareDb();
    const linkA = await createOwnerShareLink(pool, 'owner-a', { now: T0 });
    const linkB = await createOwnerShareLink(pool, 'owner-b', { now: T0 });

    const guestA = await joinGroupViaShareLink(
      pool,
      linkA.token,
      { name: 'Asha', diet: 'veg', allergens: ['dairy'] },
      OPTS,
    );
    const guestA2 = await joinGroupViaShareLink(
      pool,
      linkA.token,
      { name: 'Dev', diet: 'veg', allergens: ['soy'] },
      OPTS,
    );

    // Guest A token cannot access link B.
    await assert.rejects(
      () => getMenuForGuest(pool, linkB.token, guestA.guest_token, {}, OPTS),
      (err: unknown) => err instanceof OrderServiceError && err.status === 401 && err.code === 'GUEST_SESSION_INVALID',
    );
    await assert.rejects(
      () => getCartForGuest(pool, linkB.token, guestA.guest_token, OPTS),
      (err: unknown) => err instanceof OrderServiceError && err.status === 401 && err.code === 'GUEST_SESSION_INVALID',
    );

    // Info, menu, and cart responses must never leak owner PII or other people's allergies.
    const info = await getShareLinkInfoForGuest(pool, linkA.token, guestA.guest_token, OPTS);
    const menu = await getMenuForGuest(pool, linkA.token, guestA.guest_token, {}, OPTS);
    await addToCart(pool, 'owner-a', { dish_id: 'D_RICE', quantity: 1, mode: 'add' }, OPTS);
    await addCartItemForGuest(pool, linkA.token, guestA.guest_token, { dish_id: 'D_JAIN_DAL', quantity: 1 }, OPTS);
    const cart = await getCartForGuest(pool, linkA.token, guestA.guest_token, OPTS);

    const combinedJson = JSON.stringify({ info, menu, cart });
    assert.ok(!combinedJson.includes('Secret Indiranagar'));
    assert.ok(!combinedJson.includes('1234'));
    assert.ok(!combinedJson.includes('12.9716'));
    assert.ok(!combinedJson.includes('peanut')); // owner-a's allergen
    assert.ok(!combinedJson.includes('soy')); // guestA2's allergen
    assert.ok(!combinedJson.includes('owner-a'));

    // Guest A2 cannot remove owner's item (D_RICE) or Guest A's item (D_JAIN_DAL).
    await assert.rejects(
      () => removeCartItemForGuest(pool, linkA.token, guestA2.guest_token, 'D_RICE', OPTS),
      (err: unknown) => err instanceof OrderServiceError && err.status === 403 && err.code === 'NOT_YOUR_ITEM',
    );
    await assert.rejects(
      () => removeCartItemForGuest(pool, linkA.token, guestA2.guest_token, 'D_JAIN_DAL', OPTS),
      (err: unknown) => err instanceof OrderServiceError && err.status === 403 && err.code === 'NOT_YOUR_ITEM',
    );

    // Guest A can remove their own item; owner's item remains intact.
    const afterRemove = await removeCartItemForGuest(
      pool,
      linkA.token,
      guestA.guest_token,
      'D_JAIN_DAL',
      OPTS,
    );
    assert.deepEqual(
      afterRemove.items.map((i) => i.dish_id),
      ['D_RICE'],
    );
  });

  it('prevents guests from ordering, previewing, cancelling, clearing cart, or accessing owner routes', async () => {
    const { pool } = createFakeShareDb();
    const link = await createOwnerShareLink(pool, 'owner-a', { now: T0 });
    const joined = await joinGroupViaShareLink(
      pool,
      link.token,
      { name: 'Guest', diet: 'veg', allergens: [] },
      OPTS,
    );

    const app = express();
    registerOrderRoutes(app, { getPool: () => pool });
    registerShareRoutes(app, {
      getPool: () => pool,
      getNow: () => T0,
    });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const guestHeaders = {
        'Content-Type': 'application/json',
        'X-Guest-Token': joined.guest_token,
        Cookie: `tg_guest=${encodeURIComponent(joined.guest_token)}`,
      };

      const ownerEndpoints: Array<{ method: string; path: string; body?: string }> = [
        { method: 'POST', path: '/api/orders/preview' },
        { method: 'POST', path: '/api/orders', body: JSON.stringify({ confirmation_id: 'fake' }) },
        { method: 'GET', path: '/api/orders' },
        { method: 'GET', path: '/api/orders/ord-1' },
        { method: 'POST', path: '/api/orders/ord-1/cancel' },
        { method: 'GET', path: '/api/cart' },
        { method: 'DELETE', path: '/api/cart/D_RICE' },
        { method: 'GET', path: '/api/group' },
        { method: 'GET', path: '/api/group/share' },
        { method: 'POST', path: '/api/group/share' },
        { method: 'DELETE', path: '/api/group/share' },
      ];

      for (const ep of ownerEndpoints) {
        const res = await fetch(`${baseUrl}${ep.path}`, {
          method: ep.method,
          headers: guestHeaders,
          body: ep.body,
        });
        assert.equal(res.status, 401, `Expected 401 for guest on ${ep.method} ${ep.path}`);
      }
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
    }
  });

  it('refuses unsafe dishes in guest menu and add-to-cart for everyone in the group', async () => {
    const { pool } = createFakeShareDb();
    // owner-a is veg + peanut allergic
    const link = await createOwnerShareLink(pool, 'owner-a', { now: T0 });
    const guest = await joinGroupViaShareLink(
      pool,
      link.token,
      { name: 'Priya', diet: 'jain', allergens: ['dairy'] },
      OPTS,
    );

    const menu = await getMenuForGuest(pool, link.token, guest.guest_token, {}, OPTS);
    const dishIds = menu.restaurants.flatMap((r) => r.safe_dishes.map((d) => d.id));
    assert.deepEqual(dishIds.sort(), ['D_JAIN_DAL', 'D_RICE']);

    // Chicken violates diet, Paneer violates Priya's dairy allergy, Peanut Chaat violates owner's peanut allergy.
    await assert.rejects(
      () => addCartItemForGuest(pool, link.token, guest.guest_token, { dish_id: 'D_CHICKEN', quantity: 1 }, OPTS),
      (err: unknown) => err instanceof OrderServiceError && err.code === 'DIET_VIOLATION',
    );
    await assert.rejects(
      () => addCartItemForGuest(pool, link.token, guest.guest_token, { dish_id: 'D_PANEER', quantity: 1 }, OPTS),
      (err: unknown) => err instanceof OrderServiceError && err.code === 'ALLERGEN_CONFLICT',
    );
    await assert.rejects(
      () => addCartItemForGuest(pool, link.token, guest.guest_token, { dish_id: 'D_PEANUT', quantity: 1 }, OPTS),
      (err: unknown) => err instanceof OrderServiceError && err.code === 'ALLERGEN_CONFLICT',
    );

    // Safe dish works and owner sees contributor attribution.
    await addToCart(pool, 'owner-a', { dish_id: 'D_JAIN_DAL', quantity: 1, mode: 'add' }, OPTS);
    await addCartItemForGuest(pool, link.token, guest.guest_token, { dish_id: 'D_JAIN_DAL', quantity: 2 }, OPTS);
    const rawOwnerCart = await viewCart(pool, 'owner-a');
    const enriched = await enrichOwnerCartWithContributors(pool, 'owner-a', rawOwnerCart);
    assert.equal(enriched.items[0].quantity, 3);
    assert.deepEqual(enriched.items[0].contributors, [
      { name: 'You', quantity: 1, is_owner: true },
      { name: 'Priya', quantity: 2, is_owner: false },
    ]);
  });

  it('invalidates owner preview when a guest joins, adds an item, or removes an item', async () => {
    const { pool, state } = createFakeShareDb();
    const link = await createOwnerShareLink(pool, 'owner-a', { now: T0 });

    // 1. Owner previews Paneer, then dairy-allergic guest joins.
    await addToCart(pool, 'owner-a', { dish_id: 'D_PANEER', quantity: 1, mode: 'add' }, OPTS);
    const p1 = await previewOrder(pool, 'owner-a', OPTS);
    state.chatPending.set('owner-a', { confirmation_id: p1.confirmation_id });

    const guest = await joinGroupViaShareLink(
      pool,
      link.token,
      { name: 'Kiran', diet: 'veg', allergens: ['dairy'] },
      OPTS,
    );
    assert.equal(state.chatPending.has('owner-a'), false);
    await assert.rejects(
      () => placeOrder(pool, 'owner-a', { confirmation_id: p1.confirmation_id }, OPTS),
      (err: unknown) => err instanceof OrderServiceError,
    );

    // 2. Owner clears cart, adds safe item, previews, then guest adds an item.
    await addToCart(pool, 'owner-a', { dish_id: 'D_PANEER', quantity: 0, mode: 'set' }, OPTS);
    await addToCart(pool, 'owner-a', { dish_id: 'D_RICE', quantity: 1, mode: 'add' }, OPTS);
    const p2 = await previewOrder(pool, 'owner-a', OPTS);
    state.chatPending.set('owner-a', { confirmation_id: p2.confirmation_id });

    await addCartItemForGuest(pool, link.token, guest.guest_token, { dish_id: 'D_JAIN_DAL', quantity: 1 }, OPTS);
    assert.equal(state.chatPending.has('owner-a'), false);
    await assert.rejects(
      () => placeOrder(pool, 'owner-a', { confirmation_id: p2.confirmation_id }, OPTS),
      (err: unknown) => err instanceof OrderServiceError,
    );

    // 3. Owner previews again, then guest removes their item.
    const p3 = await previewOrder(pool, 'owner-a', OPTS);
    state.chatPending.set('owner-a', { confirmation_id: p3.confirmation_id });

    await removeCartItemForGuest(pool, link.token, guest.guest_token, 'D_JAIN_DAL', OPTS);
    assert.equal(state.chatPending.has('owner-a'), false);
    await assert.rejects(
      () => placeOrder(pool, 'owner-a', { confirmation_id: p3.confirmation_id }, OPTS),
      (err: unknown) => err instanceof OrderServiceError,
    );
  });

  it('enforces max 5 group members when friends join via share link', async () => {
    const { pool } = createFakeShareDb();
    const link = await createOwnerShareLink(pool, 'owner-a', { now: T0 });

    // Add 2 members via owner, then 3 via share link -> 5 total.
    await addGroupMember(pool, 'owner-a', { name: 'M1', diet: 'veg', allergens: [] });
    await addGroupMember(pool, 'owner-a', { name: 'M2', diet: 'veg', allergens: [] });
    for (let i = 3; i <= MAX_GROUP_MEMBERS; i += 1) {
      await joinGroupViaShareLink(
        pool,
        link.token,
        { name: `M${i}`, diet: 'veg', allergens: [] },
        OPTS,
      );
    }

    // 6th member must be refused with GROUP_FULL.
    await assert.rejects(
      () =>
        joinGroupViaShareLink(
          pool,
          link.token,
          { name: 'M6', diet: 'veg', allergens: [] },
          OPTS,
        ),
      (err: unknown) => err instanceof OrderServiceError && err.status === 400 && err.code === 'GROUP_FULL',
    );
  });

  it('rate limits guest join and guest read endpoints and leaves normal ordering unchanged', async () => {
    const { pool } = createFakeShareDb();
    const link = await createOwnerShareLink(pool, 'owner-a', { now: T0 });

    const app = express();
    registerShareRoutes(app, {
      getPool: () => pool,
      getNow: () => T0,
      joinRateLimit: createRateLimiter({ windowMs: 60_000, max: 2 }),
      guestRateLimit: createRateLimiter({ windowMs: 60_000, max: 2 }),
    });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const r1 = await fetch(`${baseUrl}/api/share/${link.token}`);
      const r2 = await fetch(`${baseUrl}/api/share/${link.token}`);
      const r3 = await fetch(`${baseUrl}/api/share/${link.token}`);
      assert.equal(r1.status, 200);
      assert.equal(r2.status, 200);
      assert.equal(r3.status, 429);

      const j1 = await fetch(`${baseUrl}/api/share/${link.token}/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'J1', diet: 'veg', allergens: [] }),
      });
      const j2 = await fetch(`${baseUrl}/api/share/${link.token}/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'J2', diet: 'veg', allergens: [] }),
      });
      const j3 = await fetch(`${baseUrl}/api/share/${link.token}/join`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'J3', diet: 'veg', allergens: [] }),
      });
      assert.equal(j1.status, 201);
      assert.equal(j2.status, 201);
      assert.equal(j3.status, 429);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
    }

    // Normal ordering for owner-b (no group members / no contributions) stays unchanged.
    await addToCart(pool, 'owner-b', { dish_id: 'D_MUMBAI_DAL', quantity: 1, mode: 'add' }, OPTS);
    const bCart = await viewCart(pool, 'owner-b');
    const bEnriched = await enrichOwnerCartWithContributors(pool, 'owner-b', bCart);
    assert.deepEqual(bEnriched, bCart);
    const bPreview = await previewOrder(pool, 'owner-b', OPTS);
    const bOrder = await placeOrder(pool, 'owner-b', { confirmation_id: bPreview.confirmation_id }, OPTS);
    assert.equal(bOrder.status, 'PLACED');
  });
});
