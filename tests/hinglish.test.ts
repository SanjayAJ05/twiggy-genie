import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  addAllergiesForUser,
  buildSystemPrompt,
  extractAllergensFromStatement,
  extractRequestedQuantity,
  isAffirmativeConfirmation,
  isChooseBestOptionRequest,
  isReorderRequest,
  parsePriceLimitDirective,
  runChatTurn,
  type ChatModelAdapter,
  type ChatStreamEvent,
} from '../server/chatAgent.ts';
import type { DbClient, DbPool, DbQueryResult } from '../server/orderService.ts';

function createFakeHinglishPool(initialAllergens: string[] = ['peanut']) {
  const profile = {
    user_id: 'u1',
    city: 'Bengaluru',
    address: 'Indiranagar',
    lat: 12.97,
    lng: 77.64,
    diet: 'veg',
    allergens: [...initialAllergens],
    budget: 800,
  };
  const restaurants = new Map([
    [
      'R1',
      {
        id: 'R1',
        name: 'Spice Route',
        city: 'Bengaluru',
        cuisine: 'South Indian',
        lat: 12.975,
        lng: 77.645,
        rating: 4.5,
        open_hours: '00:00-23:59',
        is_open: true,
        price_band: 1,
      },
    ],
  ]);
  const dishes = new Map([
    [
      'D1',
      {
        id: 'D1',
        restaurant_id: 'R1',
        name: 'Masala Dosa',
        veg_type: 'veg',
        jain_friendly: true,
        spice_level: 3,
        allergens: [] as string[],
        price: 180,
        prep_minutes: 15,
        rating: 4.6,
      },
    ],
  ]);
  const cart = new Map<string, { user_id: string; restaurant_id: string; dish_id: string; quantity: number }>();
  const confirmations = new Map<string, Record<string, unknown>>();
  const orders = new Map<string, Record<string, unknown>>();
  let pending: Record<string, unknown> | null = null;
  let priceLimit: number | null = null;

  const seedPendingOrder = (confId = 'conf-1') => {
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000);
    const items = [
      {
        dish_id: 'D1',
        name: 'Masala Dosa',
        quantity: 1,
        unit_price: 180,
        line_total: 180,
        prep_minutes: 15,
      },
    ];
    // Compute matching cart hash by creating cart entry
    cart.set('u1:D1', { user_id: 'u1', restaurant_id: 'R1', dish_id: 'D1', quantity: 1 });
    confirmations.set(confId, {
      id: confId,
      user_id: 'u1',
      restaurant_id: 'R1',
      cart_snapshot: items,
      cart_hash: 'stub',
      total: 180,
      requires_extra_confirmation: false,
      extra_confirmation_reasons: [],
      expires_at: expiresAt,
      used_at: null,
    });
    pending = {
      user_id: 'u1',
      confirmation_id: confId,
      preview_payload: {
        confirmation_id: confId,
        expires_at: expiresAt.toISOString(),
        restaurant_id: 'R1',
        restaurant_name: 'Spice Route',
        items,
        total: 180,
        eta_minutes: 18,
        requires_extra_confirmation: false,
        extra_confirmation_reasons: [],
      },
      requires_extra_confirmation: false,
      extra_confirmation_reasons: [],
      awaiting_high_value_confirm: false,
      expires_at: expiresAt,
    };
  };

  async function execute<T>(rawSql: string, params: unknown[] = []): Promise<DbQueryResult<T>> {
    const sql = rawSql.replace(/\s+/g, ' ').trim();

    if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
    if (sql.startsWith('SELECT pg_advisory_xact_lock')) return { rows: [] };

    if (sql.includes('FROM profiles WHERE user_id = $1')) {
      return { rows: [{ ...profile, allergens: [...profile.allergens] } as T] };
    }
    if (sql.startsWith('UPDATE profiles SET allergens = $1')) {
      profile.allergens = [...(params[0] as string[])];
      return { rows: [] };
    }
    if (sql.includes('FROM group_order_settings WHERE user_id = $1')) return { rows: [] };
    if (sql.includes('FROM group_members WHERE user_id = $1')) return { rows: [] };

    if (sql.startsWith('INSERT INTO chat_messages')) return { rows: [] };
    if (sql.includes('FROM chat_messages WHERE user_id = $1')) return { rows: [] };

    if (sql.startsWith('DELETE FROM chat_pending_confirmations')) {
      pending = null;
      return { rows: [] };
    }
    if (sql.includes('FROM chat_pending_confirmations WHERE user_id = $1')) {
      return { rows: pending ? ([{ ...pending }] as T[]) : [] };
    }

    if (sql.includes('FROM chat_price_limits WHERE user_id = $1')) {
      return { rows: priceLimit !== null ? ([{ max_price: priceLimit }] as T[]) : [] };
    }
    if (sql.startsWith('INSERT INTO chat_price_limits')) {
      priceLimit = Number(params[1]);
      return { rows: [] };
    }
    if (sql.startsWith('DELETE FROM chat_price_limits')) {
      priceLimit = null;
      return { rows: [] };
    }

    if (sql.includes('FROM orders WHERE user_id = $1')) {
      return { rows: [...orders.values()] as T[] };
    }
    if (sql.includes('FROM cart_items c')) {
      const rows = [...cart.values()].map((c) => {
        const r = restaurants.get(c.restaurant_id)!;
        const d = dishes.get(c.dish_id)!;
        return {
          restaurant_id: c.restaurant_id,
          restaurant_name: r.name,
          dish_id: c.dish_id,
          dish_name: d.name,
          quantity: c.quantity,
          unit_price: d.price,
          prep_minutes: d.prep_minutes,
        };
      });
      return { rows: rows as T[] };
    }
    if (sql.startsWith('DELETE FROM cart_items WHERE user_id = $1')) {
      cart.clear();
      return { rows: [] };
    }
    if (sql.includes('FROM restaurants WHERE id = $1')) {
      const r = restaurants.get(String(params[0]));
      return { rows: r ? ([{ ...r }] as T[]) : [] };
    }
    if (sql.includes('FROM dishes WHERE id = ANY($1::text[])')) {
      const ids = new Set(params[0] as string[]);
      return { rows: [...dishes.values()].filter((d) => ids.has(d.id)) as T[] };
    }
    if (sql.includes('FROM order_confirmations WHERE id = $1')) {
      const c = confirmations.get(String(params[0]));
      return { rows: c ? ([{ ...c }] as T[]) : [] };
    }
    if (sql.startsWith('INSERT INTO order_confirmations')) {
      const [id, userId, restaurantId, snapshotJson, cartHash, total, reqExtra, reasons, expiresAt] =
        params as [string, string, string, string, string, number, boolean, string[], Date];
      confirmations.set(id, {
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
    if (sql.startsWith('UPDATE order_confirmations SET used_at = $1 WHERE id = $2')) {
      const c = confirmations.get(String(params[1]));
      if (c) c.used_at = params[0];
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
      const order = {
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
      orders.set(id, order);
      return { rows: [order as T] };
    }

    throw new Error(`Unhandled SQL in hinglish test pool: ${sql}`);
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

  return {
    pool,
    profile,
    orders,
    seedPendingOrder,
    getPending: () => pending,
    getPriceLimit: () => priceLimit,
  };
}

function createTextAdapter(reply: string): ChatModelAdapter {
  return {
    modelName: 'mock-hinglish',
    async runTurn(request) {
      request.onTextDelta?.(reply);
      return {
        text: reply,
        steps: [],
        functionCalls: [],
        usage: {
          inputTokens: 10,
          outputTokens: 10,
          totalTokens: 20,
        },
      };
    },
  };
}

describe('Hinglish support in Genie', () => {
  it('instructs the model to understand Hinglish and reply in Hinglish only when the user writes Hinglish', () => {
    const prompt = buildSystemPrompt({
      city: 'Bengaluru',
      diet: 'veg',
      allergens: ['peanut'],
      budget: 500,
    });
    assert.match(prompt, /kuch spicy mangao 300 ke andar/i);
    assert.match(prompt, /paneer wala kuch dikhao/i);
    assert.match(prompt, /doodh se allergy hai/i);
    assert.match(prompt, /mera usual mangao/i);
    assert.match(prompt, /reply naturally in Hinglish using English letters/i);
    assert.match(prompt, /Otherwise, reply in English/i);
  });

  it('parses Hinglish price limits and ignores non-price units', () => {
    assert.deepEqual(parsePriceLimitDirective('kuch spicy mangao 300 ke andar'), {
      kind: 'set',
      maxPrice: 300,
    });
    assert.deepEqual(parsePriceLimitDirective('300 se kam me kuch dikhao'), {
      kind: 'set',
      maxPrice: 300,
    });
    assert.deepEqual(parsePriceLimitDirective('₹250 tak dessert'), {
      kind: 'set',
      maxPrice: 250,
    });
    assert.deepEqual(parsePriceLimitDirective('400 rupaye ke neeche'), {
      kind: 'set',
      maxPrice: 400,
    });
    assert.deepEqual(parsePriceLimitDirective('200 se zyada nahi'), {
      kind: 'set',
      maxPrice: 200,
    });
    assert.deepEqual(parsePriceLimitDirective('20 min ke andar'), {
      kind: 'keep',
    });
    assert.deepEqual(parsePriceLimitDirective('koi limit nahi'), {
      kind: 'clear',
    });

    // Price limits must never be parsed as requested quantity.
    assert.equal(extractRequestedQuantity(['kuch spicy mangao 300 ke andar']), 1);
    assert.equal(extractRequestedQuantity(['300 se kam']), 1);
  });

  it('detects Hinglish allergy statements without false positives on negations or food requests', async () => {
    assert.deepEqual(
      extractAllergensFromStatement('I am allergic to peanuts, get me paneer butter masala'),
      ['peanut'],
    );
    assert.deepEqual(
      extractAllergensFromStatement('peanut allergy hai, paneer dikhao'),
      ['peanut'],
    );
    assert.deepEqual(
      extractAllergensFromStatement('mujhe doodh se allergy hai, tofu wala kuch do'),
      ['dairy'],
    );
    assert.deepEqual(
      extractAllergensFromStatement('I have a nut allergy. Any wheat free dosa?'),
      ['peanut', 'tree_nut'],
    );
    assert.deepEqual(
      extractAllergensFromStatement('mujhe kaju aur moongfali se allergy hai'),
      ['tree_nut', 'peanut'],
    );
    assert.deepEqual(extractAllergensFromStatement('doodh se allergy hai'), ['dairy']);
    assert.deepEqual(
      extractAllergensFromStatement('mujhe doodh aur moongfali se allergy hai'),
      ['dairy', 'peanut'],
    );
    assert.deepEqual(extractAllergensFromStatement('ande se allergy hai'), ['egg']);
    assert.deepEqual(extractAllergensFromStatement('jhinga se allergy hai'), ['shellfish']);
    assert.deepEqual(extractAllergensFromStatement('gehu se allergy hai'), ['gluten']);
    assert.deepEqual(extractAllergensFromStatement('badam aur kaju se allergy hai'), ['tree_nut']);
    assert.deepEqual(
      extractAllergensFromStatement('doodh suit nahi karta, paneer dikhao'),
      ['dairy'],
    );
    assert.deepEqual(
      extractAllergensFromStatement('ande, doodh pachta nahi hai'),
      ['egg', 'dairy'],
    );

    // Negations, X free requests, and ordinary food requests must return empty.
    assert.deepEqual(extractAllergensFromStatement('doodh se allergy nahi hai'), []);
    assert.deepEqual(extractAllergensFromStatement('I am not allergic to dairy'), []);
    assert.deepEqual(extractAllergensFromStatement('no peanut allergy'), []);
    assert.deepEqual(extractAllergensFromStatement('wheat free dosa dikhao'), []);
    assert.deepEqual(extractAllergensFromStatement('paneer wala kuch dikhao'), []);
    assert.deepEqual(extractAllergensFromStatement('kuch spicy mangao 300 ke andar'), []);

    // addAllergiesForUser normalizes Hinglish terms and never removes existing allergens.
    const { pool, profile } = createFakeHinglishPool(['peanut']);
    const result = await addAllergiesForUser(pool, 'u1', { allergens: ['doodh'] });
    assert.equal(result.ok, true);
    assert.deepEqual(result.added, ['dairy']);
    assert.deepEqual(profile.allergens, ['peanut', 'dairy']);
  });

  it('persists Hinglish allergy statement on the server during runChatTurn', async () => {
    const { pool, profile } = createFakeHinglishPool(['peanut']);
    const events: ChatStreamEvent[] = [];
    await runChatTurn(
      pool,
      'u1',
      'doodh se allergy hai',
      (evt) => events.push(evt),
      { model: createTextAdapter('Theek hai, maine dairy allergy add kar di hai.') },
    );
    assert.deepEqual(profile.allergens, ['peanut', 'dairy']);
  });

  it('recognizes Hinglish usual/last-order and choose-for-me requests without false positives', () => {
    assert.equal(isReorderRequest('mera usual'), 'usual');
    assert.equal(isReorderRequest('mera usual mangao'), 'usual');
    assert.equal(isReorderRequest('dobara mangao'), 'usual');
    assert.equal(isReorderRequest('wahi wala'), 'last');
    assert.equal(isReorderRequest('pichli baar wala order'), 'last');
    assert.equal(isReorderRequest('mera usual nahi chahiye'), null);
    assert.equal(isReorderRequest('wahi wala mat mangao'), null);

    assert.equal(isChooseBestOptionRequest('tum choose karo'), true);
    assert.equal(isChooseBestOptionRequest('mere liye choose karo'), true);
    assert.equal(isChooseBestOptionRequest('apne hisab se add karo'), true);
    assert.equal(isChooseBestOptionRequest('best wala add karo'), true);
    assert.equal(isChooseBestOptionRequest('choose mat karo'), false);
    assert.equal(isChooseBestOptionRequest('paneer wala kuch dikhao'), false);
    assert.equal(isChooseBestOptionRequest('kuch spicy mangao 300 ke andar'), false);
  });

  it('accepts only strict confirmations and rejects negations or modified requests', () => {
    // Accepted
    assert.equal(isAffirmativeConfirmation('yes'), true);
    assert.equal(isAffirmativeConfirmation('haan'), true);
    assert.equal(isAffirmativeConfirmation('confirm'), true);
    assert.equal(isAffirmativeConfirmation('haan kar do'), true);
    assert.equal(isAffirmativeConfirmation('Haan order kar do!'), true);
    assert.equal(isAffirmativeConfirmation('confirm kar do.'), true);

    // Rejected
    assert.equal(isAffirmativeConfirmation('haan lekin ek aur add karo'), false);
    assert.equal(isAffirmativeConfirmation('nahi'), false);
    assert.equal(isAffirmativeConfirmation('haan nahi'), false);
    assert.equal(isAffirmativeConfirmation('mat karo'), false);
    assert.equal(isAffirmativeConfirmation('ruk jao'), false);
    assert.equal(isAffirmativeConfirmation('order kar do'), false);
    assert.equal(isAffirmativeConfirmation('haan kar do lekin spicy'), false);
    assert.equal(isAffirmativeConfirmation('confirm kar do aur ek dosa'), false);
  });

  it('discards pending confirmation and never places an order on "haan lekin ek aur add karo" or "nahi"', async () => {
    for (const msg of ['haan lekin ek aur add karo', 'nahi', 'ruk jao', 'mat karo']) {
      const { pool, orders, seedPendingOrder, getPending } = createFakeHinglishPool();
      seedPendingOrder(`conf-${msg.replaceAll(' ', '-')}`);
      await runChatTurn(pool, 'u1', msg, () => {}, {
        model: createTextAdapter('Theek hai, order place nahi kiya.'),
      });
      assert.equal(orders.size, 0, `Must not place order for "${msg}"`);
      assert.equal(getPending(), null, `Pending confirmation must be cleared for "${msg}"`);
    }
  });
});
