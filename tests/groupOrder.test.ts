import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import express from 'express';
import { buildSystemPrompt } from '../server/chatAgent.ts';
import { registerOrderRoutes } from '../server/orderRoutes.ts';
import {
  addGroupMember,
  addToCart,
  combineAllergensUnion,
  combineStrictestDiet,
  getGroupOrderState,
  getMenuForUser,
  MAX_GROUP_MEMBERS,
  OrderServiceError,
  placeOrder,
  previewOrder,
  removeGroupMember,
  searchRestaurantsForUser,
  setGroupOrderEnabled,
  type DbClient,
  type DbPool,
  type DbQueryResult,
} from '../server/orderService.ts';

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
  orders: Map<string, FakeOrder>;
}

function createFakeGroupDb(): { pool: DbPool; state: FakeDbState } {
  const state: FakeDbState = {
    profiles: new Map([
      [
        'user-a',
        {
          user_id: 'user-a',
          city: 'Bengaluru',
          address: 'Indiranagar',
          lat: 12.97,
          lng: 77.64,
          diet: 'nonveg',
          allergens: ['peanut'],
          budget: 1000,
        },
      ],
      [
        'user-b',
        {
          user_id: 'user-b',
          city: 'Bengaluru',
          address: 'Koramangala',
          lat: 12.93,
          lng: 77.62,
          diet: 'jain',
          allergens: ['dairy'],
          budget: 800,
        },
      ],
    ]),
    restaurants: new Map([
      [
        'R1',
        {
          id: 'R1',
          name: 'Garden Spice',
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
        'D_EGG',
        {
          id: 'D_EGG',
          restaurant_id: 'R1',
          name: 'Egg Curry',
          veg_type: 'egg',
          jain_friendly: false,
          spice_level: 2,
          allergens: ['egg'],
          price: 220,
          prep_minutes: 15,
          rating: 4.2,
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
        'D_PEANUT_SALAD',
        {
          id: 'D_PEANUT_SALAD',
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
    ]),
    groupMembers: new Map(),
    groupEnabled: new Map(),
    cart: new Map(),
    confirmations: new Map(),
    orders: new Map(),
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

    if (sql.includes('FROM profiles WHERE user_id = $1')) {
      const p = state.profiles.get(String(params[0]));
      return { rows: p ? ([{ ...p, allergens: [...p.allergens] }] as T[]) : [] };
    }

    if (sql.includes('FROM group_order_settings WHERE user_id = $1')) {
      const userId = String(params[0]);
      if (!state.groupEnabled.has(userId)) {
        return { rows: [] };
      }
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
      if (!existing || existing.user_id !== userId) {
        return { rows: [] };
      }
      state.groupMembers.delete(id);
      return { rows: [{ id } as T] };
    }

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

    if (sql.includes('FROM dishes WHERE restaurant_id = $1')) {
      const restId = String(params[0]);
      const rows = [...state.dishes.values()]
        .filter((d) => d.restaurant_id === restId)
        .map((d) => ({ ...d, allergens: [...d.allergens] }));
      return { rows: rows as T[] };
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

    throw new Error(`Unhandled SQL in group order test fake DB: ${sql}`);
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

const FIXED_NOW = new Date('2026-01-01T12:00:00Z');
const OPTS = { now: FIXED_NOW, enforceOpenHours: false };

describe('Group order rules and API', () => {
  it('computes strictest diet in exact order: jain < veg < eggetarian < nonveg', () => {
    assert.equal(combineStrictestDiet('nonveg', ['eggetarian']), 'eggetarian');
    assert.equal(combineStrictestDiet('eggetarian', ['veg', 'nonveg']), 'veg');
    assert.equal(combineStrictestDiet('veg', ['nonveg', 'jain', 'eggetarian']), 'jain');
    // Never loosens user diet
    assert.equal(combineStrictestDiet('jain', ['nonveg', 'veg', 'eggetarian']), 'jain');
    assert.equal(combineStrictestDiet('veg', ['nonveg', 'eggetarian']), 'veg');
    assert.equal(combineStrictestDiet('eggetarian', ['nonveg']), 'eggetarian');
  });

  it('computes deduplicated union of allergens and never drops user allergens', () => {
    assert.deepEqual(
      combineAllergensUnion(['peanut', 'dairy'], [['dairy', 'gluten'], ['soy', 'peanuts']]),
      ['peanut', 'dairy', 'gluten', 'soy'],
    );
    assert.deepEqual(combineAllergensUnion(['shellfish'], [[]]), ['shellfish']);
  });

  it('never loosens user own restrictions even when group members are permissive', async () => {
    const { pool } = createFakeGroupDb();
    // user-b is jain + dairy allergic
    await addGroupMember(pool, 'user-b', {
      name: 'Friend',
      diet: 'nonveg',
      allergens: ['gluten'],
    });
    const enabled = await setGroupOrderEnabled(pool, 'user-b', { enabled: true });

    assert.equal(enabled.people_count, 2);
    assert.equal(enabled.effective_diet, 'jain');
    assert.deepEqual(enabled.effective_allergens, ['dairy', 'gluten']);

    // Chicken and Paneer must still be rejected for user-b
    await assert.rejects(
      () => addToCart(pool, 'user-b', { dish_id: 'D_CHICKEN', quantity: 1, mode: 'add' }, OPTS),
      (err: unknown) => err instanceof OrderServiceError && err.code === 'DIET_VIOLATION',
    );
    await assert.rejects(
      () => addToCart(pool, 'user-b', { dish_id: 'D_PANEER', quantity: 1, mode: 'add' }, OPTS),
      (err: unknown) => err instanceof OrderServiceError && err.code === 'ALLERGEN_CONFLICT',
    );
  });

  it('leaves behaviour unchanged when group order setting is off (default)', async () => {
    const { pool } = createFakeGroupDb();
    // Add a strict Jain + dairy-allergic member, but leave switch OFF
    const state = await addGroupMember(pool, 'user-a', {
      name: 'Asha',
      diet: 'jain',
      allergens: ['dairy'],
    });
    assert.equal(state.enabled, false);
    assert.equal(state.people_count, 1);
    assert.equal(state.effective_diet, 'nonveg');
    assert.deepEqual(state.effective_allergens, ['peanut']);

    const search = await searchRestaurantsForUser(pool, 'user-a', {}, OPTS);
    const searchDishIds = search.restaurants.flatMap((r) => r.safe_dishes.map((d) => d.id));
    assert.ok(searchDishIds.includes('D_CHICKEN'));
    assert.ok(searchDishIds.includes('D_PANEER'));
    assert.ok(!searchDishIds.includes('D_PEANUT_SALAD')); // user-a's own allergy still enforced

    const menu = await getMenuForUser(pool, 'user-a', { restaurant_id: 'R1' }, OPTS);
    assert.ok(menu.dishes.some((d) => d.id === 'D_CHICKEN'));
    assert.ok(menu.dishes.some((d) => d.id === 'D_PANEER'));

    await addToCart(pool, 'user-a', { dish_id: 'D_CHICKEN', quantity: 1, mode: 'add' }, OPTS);
    const preview = await previewOrder(pool, 'user-a', OPTS);
    const order = await placeOrder(pool, 'user-a', { confirmation_id: preview.confirmation_id }, OPTS);
    assert.equal(order.status, 'PLACED');
  });

  it('enforces tightened group rules on search, get_menu, add_to_cart, preview_order, and place_order', async () => {
    const { pool } = createFakeGroupDb();
    await addGroupMember(pool, 'user-a', {
      name: 'Asha',
      diet: 'jain',
      allergens: ['dairy'],
    });
    await setGroupOrderEnabled(pool, 'user-a', { enabled: true });

    // search: only Jain Yellow Dal is safe (user peanut + member dairy + member jain)
    const search = await searchRestaurantsForUser(pool, 'user-a', {}, OPTS);
    const searchDishIds = search.restaurants.flatMap((r) => r.safe_dishes.map((d) => d.id));
    assert.deepEqual(searchDishIds, ['D_JAIN_DAL']);

    // get_menu: only Jain Yellow Dal is marked allowed (others marked disallowed with reasons)
    const menu = await getMenuForUser(pool, 'user-a', { restaurant_id: 'R1' }, OPTS);
    assert.deepEqual(
      menu.dishes.filter((d) => d.allowed).map((d) => d.id),
      ['D_JAIN_DAL'],
    );
    assert.ok(
      menu.dishes
        .filter((d) => d.id !== 'D_JAIN_DAL')
        .every((d) => !d.allowed && d.reasons.length > 0),
    );

    // add_to_cart: rejects nonveg, egg, dairy, and user peanut
    await assert.rejects(
      () => addToCart(pool, 'user-a', { dish_id: 'D_CHICKEN', quantity: 1, mode: 'add' }, OPTS),
      (err: unknown) => err instanceof OrderServiceError && err.code === 'DIET_VIOLATION',
    );
    await assert.rejects(
      () => addToCart(pool, 'user-a', { dish_id: 'D_EGG', quantity: 1, mode: 'add' }, OPTS),
      (err: unknown) => err instanceof OrderServiceError && err.code === 'DIET_VIOLATION',
    );
    await assert.rejects(
      () => addToCart(pool, 'user-a', { dish_id: 'D_PANEER', quantity: 1, mode: 'add' }, OPTS),
      (err: unknown) => err instanceof OrderServiceError && err.code === 'ALLERGEN_CONFLICT',
    );
    await assert.rejects(
      () => addToCart(pool, 'user-a', { dish_id: 'D_PEANUT_SALAD', quantity: 1, mode: 'add' }, OPTS),
      (err: unknown) => err instanceof OrderServiceError && err.code === 'ALLERGEN_CONFLICT',
    );

    // Safe dish can still be added, previewed, and placed
    await addToCart(pool, 'user-a', { dish_id: 'D_JAIN_DAL', quantity: 2, mode: 'add' }, OPTS);
    const preview = await previewOrder(pool, 'user-a', OPTS);
    const order = await placeOrder(pool, 'user-a', { confirmation_id: preview.confirmation_id }, OPTS);
    assert.equal(order.total, 360);
    assert.equal(order.status, 'PLACED');
  });

  it('rejects placing an order if group changes after preview and cart is no longer safe', async () => {
    const { pool } = createFakeGroupDb();
    // 1. User-a previews Paneer Butter Masala while group order is OFF
    await addToCart(pool, 'user-a', { dish_id: 'D_PANEER', quantity: 1, mode: 'add' }, OPTS);
    const preview1 = await previewOrder(pool, 'user-a', OPTS);

    // Add dairy-allergic member and turn group order ON
    await addGroupMember(pool, 'user-a', {
      name: 'Rohan',
      diet: 'veg',
      allergens: ['dairy'],
    });
    await setGroupOrderEnabled(pool, 'user-a', { enabled: true });

    // Placing existing preview must now be rejected
    await assert.rejects(
      () => placeOrder(pool, 'user-a', { confirmation_id: preview1.confirmation_id }, OPTS),
      (err: unknown) => err instanceof OrderServiceError && err.code === 'ALLERGEN_CONFLICT',
    );
    // And re-previewing must also be rejected
    await assert.rejects(
      () => previewOrder(pool, 'user-a', OPTS),
      (err: unknown) => err instanceof OrderServiceError && err.code === 'ALLERGEN_CONFLICT',
    );

    // 2. Also test adding a stricter member while group order is ALREADY ON
    await addToCart(pool, 'user-a', { dish_id: 'D_JAIN_DAL', quantity: 1, mode: 'set' }, OPTS);
    await addToCart(pool, 'user-a', { dish_id: 'D_JAIN_DAL', quantity: 0, mode: 'set' }, OPTS);
    // Remove dairy member, add veg member so Paneer is safe again
    const st = await getGroupOrderState(pool, 'user-a');
    await removeGroupMember(pool, 'user-a', st.members[0].id);
    await addToCart(pool, 'user-a', { dish_id: 'D_PANEER', quantity: 1, mode: 'add' }, OPTS);
    const preview2 = await previewOrder(pool, 'user-a', OPTS);

    // Now add a Jain member while group order is ON
    await addGroupMember(pool, 'user-a', {
      name: 'Meera',
      diet: 'jain',
      allergens: [],
    });

    await assert.rejects(
      () => placeOrder(pool, 'user-a', { confirmation_id: preview2.confirmation_id }, OPTS),
      (err: unknown) => err instanceof OrderServiceError && err.code === 'DIET_VIOLATION',
    );
  });

  it('enforces max 5 group members per user', async () => {
    const { pool } = createFakeGroupDb();
    for (let i = 1; i <= MAX_GROUP_MEMBERS; i += 1) {
      const state = await addGroupMember(pool, 'user-a', {
        name: `Member ${i}`,
        diet: 'veg',
        allergens: [],
      });
      assert.equal(state.members.length, i);
    }

    await assert.rejects(
      () =>
        addGroupMember(pool, 'user-a', {
          name: 'Member 6',
          diet: 'veg',
          allergens: [],
        }),
      (err: unknown) => err instanceof OrderServiceError && err.code === 'GROUP_FULL',
    );
  });

  it('isolates group state per user and rejects unauthenticated requests on HTTP routes', async () => {
    const { pool } = createFakeGroupDb();
    const added = await addGroupMember(pool, 'user-a', {
      name: 'Alice Guest',
      diet: 'jain',
      allergens: ['dairy'],
    });
    const memberId = added.members[0].id;
    await setGroupOrderEnabled(pool, 'user-a', { enabled: true });

    // Service-level isolation
    const userBState = await getGroupOrderState(pool, 'user-b');
    assert.equal(userBState.enabled, false);
    assert.equal(userBState.members.length, 0);
    await assert.rejects(
      () => removeGroupMember(pool, 'user-b', memberId),
      (err: unknown) => err instanceof OrderServiceError && err.code === 'GROUP_MEMBER_NOT_FOUND',
    );

    // HTTP unauthenticated requests return 401
    const app = express();
    registerOrderRoutes(app, { getPool: () => pool });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const resGet = await fetch(`${baseUrl}/api/group`);
      assert.equal(resGet.status, 401);

      const resPost = await fetch(`${baseUrl}/api/group/members`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Eve', diet: 'veg', allergens: [] }),
      });
      assert.equal(resPost.status, 401);

      const resDel = await fetch(`${baseUrl}/api/group/members/${memberId}`, {
        method: 'DELETE',
      });
      assert.equal(resDel.status, 401);

      const resPut = await fetch(`${baseUrl}/api/group/settings`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true }),
      });
      assert.equal(resPut.status, 401);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
    }
  });

  it('includes group status in buildSystemPrompt only when group order is active', () => {
    const offPrompt = buildSystemPrompt({
      city: 'Bengaluru',
      diet: 'veg',
      allergens: ['peanut'],
      budget: 500,
    });
    assert.ok(!offPrompt.includes('Group order is ON'));

    const onPrompt = buildSystemPrompt({
      city: 'Bengaluru',
      diet: 'jain',
      allergens: ['peanut', 'dairy'],
      budget: 500,
      groupPeopleCount: 3,
    });
    assert.ok(onPrompt.includes('Group order is ON for 3 people'));
  });
});
