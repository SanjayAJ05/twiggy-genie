import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';
import { z } from 'zod';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DATA_DIR = path.resolve(__dirname, '..', 'data');

// Fixed 64-bit advisory lock key for transactional startup seeding.
const SEED_LOCK_ID = '729104618203';
const RESTAURANT_BATCH_SIZE = 100;
const DISH_BATCH_SIZE = 500;

const restaurantSeedSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  city: z.string().min(1),
  cuisine: z.string().min(1),
  description: z.string(),
  lat: z.number().finite(),
  lng: z.number().finite(),
  rating: z.number().finite(),
  open_hours: z.string().min(1),
  is_open: z.boolean(),
  price_band: z.number().int(),
});

const dishSeedSchema = z.object({
  id: z.string().min(1),
  restaurant_id: z.string().min(1),
  name: z.string().min(1),
  veg_type: z.enum(['veg', 'nonveg', 'egg']),
  jain_friendly: z.boolean(),
  spice_level: z.number().int(),
  allergens: z.array(z.string()),
  price: z.number().int(),
  prep_minutes: z.number().int(),
  rating: z.number().finite(),
});

export type SeedRestaurant = z.infer<typeof restaurantSeedSchema>;
export type SeedDish = z.infer<typeof dishSeedSchema>;

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS restaurants (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    city TEXT NOT NULL,
    cuisine TEXT NOT NULL,
    description TEXT NOT NULL,
    lat DOUBLE PRECISION NOT NULL,
    lng DOUBLE PRECISION NOT NULL,
    rating DOUBLE PRECISION NOT NULL,
    open_hours TEXT NOT NULL,
    is_open BOOLEAN NOT NULL,
    price_band INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_restaurants_city_lower
    ON restaurants (LOWER(city));

  CREATE TABLE IF NOT EXISTS dishes (
    id TEXT PRIMARY KEY,
    restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    veg_type TEXT NOT NULL,
    jain_friendly BOOLEAN NOT NULL,
    spice_level INTEGER NOT NULL,
    allergens TEXT[] NOT NULL DEFAULT '{}',
    price INTEGER NOT NULL,
    prep_minutes INTEGER NOT NULL,
    rating DOUBLE PRECISION NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_dishes_restaurant_id
    ON dishes (restaurant_id);

  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    is_eval BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE TABLE IF NOT EXISTS profiles (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    city TEXT NOT NULL,
    address TEXT NOT NULL DEFAULT '',
    lat DOUBLE PRECISION,
    lng DOUBLE PRECISION,
    diet TEXT NOT NULL,
    allergens TEXT[] NOT NULL DEFAULT '{}',
    budget INTEGER NOT NULL DEFAULT 500,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE INDEX IF NOT EXISTS idx_sessions_user_id
    ON sessions (user_id);

  CREATE INDEX IF NOT EXISTS idx_sessions_expires_at
    ON sessions (expires_at);

  CREATE TABLE IF NOT EXISTS api_tokens (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL DEFAULT 'MCP Token',
    token_hash TEXT NOT NULL UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    revoked_at TIMESTAMPTZ,
    last_used_at TIMESTAMPTZ
  );

  CREATE INDEX IF NOT EXISTS idx_api_tokens_user_id
    ON api_tokens (user_id);

  CREATE TABLE IF NOT EXISTS cart_items (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
    dish_id TEXT NOT NULL REFERENCES dishes(id) ON DELETE CASCADE,
    quantity INTEGER NOT NULL CHECK (quantity > 0 AND quantity <= 50),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, dish_id)
  );

  CREATE INDEX IF NOT EXISTS idx_cart_items_user_id
    ON cart_items (user_id);

  CREATE TABLE IF NOT EXISTS order_confirmations (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
    cart_snapshot JSONB NOT NULL,
    cart_hash TEXT NOT NULL,
    total INTEGER NOT NULL,
    requires_extra_confirmation BOOLEAN NOT NULL,
    extra_confirmation_reasons TEXT[] NOT NULL DEFAULT '{}',
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE INDEX IF NOT EXISTS idx_order_confirmations_user_id
    ON order_confirmations (user_id);

  CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
    restaurant_name TEXT NOT NULL,
    confirmation_id TEXT NOT NULL UNIQUE REFERENCES order_confirmations(id),
    items JSONB NOT NULL,
    total INTEGER NOT NULL,
    eta_minutes INTEGER NOT NULL,
    placed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    cancelled_at TIMESTAMPTZ
  );

  CREATE INDEX IF NOT EXISTS idx_orders_user_placed_at
    ON orders (user_id, placed_at DESC);

  CREATE TABLE IF NOT EXISTS chat_messages (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    content TEXT NOT NULL,
    model TEXT NOT NULL DEFAULT '',
    tool_calls JSONB NOT NULL DEFAULT '[]',
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    total_tokens INTEGER NOT NULL DEFAULT 0,
    latency_ms INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  ALTER TABLE chat_messages
    ADD COLUMN IF NOT EXISTS model TEXT NOT NULL DEFAULT '';

  CREATE INDEX IF NOT EXISTS idx_chat_messages_user_created_at
    ON chat_messages (user_id, created_at ASC);

  CREATE TABLE IF NOT EXISTS chat_pending_confirmations (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    confirmation_id TEXT NOT NULL REFERENCES order_confirmations(id) ON DELETE CASCADE,
    preview_payload JSONB NOT NULL,
    requires_extra_confirmation BOOLEAN NOT NULL DEFAULT FALSE,
    extra_confirmation_reasons TEXT[] NOT NULL DEFAULT '{}',
    awaiting_high_value_confirm BOOLEAN NOT NULL DEFAULT FALSE,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE TABLE IF NOT EXISTS chat_price_limits (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    max_price INTEGER NOT NULL CHECK (max_price > 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE TABLE IF NOT EXISTS group_members (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    diet TEXT NOT NULL,
    allergens TEXT[] NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE INDEX IF NOT EXISTS idx_group_members_user_id
    ON group_members (user_id, created_at ASC);

  CREATE TABLE IF NOT EXISTS group_order_settings (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    enabled BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE TABLE IF NOT EXISTS group_share_links (
    id TEXT PRIMARY KEY,
    owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE INDEX IF NOT EXISTS idx_group_share_links_owner
    ON group_share_links (owner_user_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS group_guest_sessions (
    id TEXT PRIMARY KEY,
    share_link_id TEXT NOT NULL REFERENCES group_share_links(id) ON DELETE CASCADE,
    owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    member_id TEXT NOT NULL REFERENCES group_members(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );

  CREATE INDEX IF NOT EXISTS idx_group_guest_sessions_link
    ON group_guest_sessions (share_link_id);

  CREATE TABLE IF NOT EXISTS group_cart_contributions (
    owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    dish_id TEXT NOT NULL REFERENCES dishes(id) ON DELETE CASCADE,
    contributor_id TEXT NOT NULL,
    contributor_name TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity > 0 AND quantity <= 50),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (owner_user_id, dish_id, contributor_id)
  );
`;

async function loadSeedData(): Promise<{
  restaurants: SeedRestaurant[];
  dishes: SeedDish[];
}> {
  const [rawRestaurants, rawDishes] = await Promise.all([
    fs.readFile(path.join(DATA_DIR, 'restaurants.json'), 'utf8'),
    fs.readFile(path.join(DATA_DIR, 'dishes.json'), 'utf8'),
  ]);

  const restaurants = z.array(restaurantSeedSchema).parse(JSON.parse(rawRestaurants));
  const dishes = z.array(dishSeedSchema).parse(JSON.parse(rawDishes));
  return { restaurants, dishes };
}

async function insertRestaurantsBatch(
  client: pg.PoolClient,
  rows: SeedRestaurant[],
): Promise<void> {
  const values: unknown[] = [];
  const placeholders: string[] = [];

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const offset = i * 11;
    placeholders.push(
      `($${offset + 1}, $${offset + 2}, $${offset + 3}, $${offset + 4}, $${offset + 5}, $${offset + 6}, $${offset + 7}, $${offset + 8}, $${offset + 9}, $${offset + 10}, $${offset + 11})`,
    );
    values.push(
      row.id,
      row.name,
      row.city,
      row.cuisine,
      row.description,
      row.lat,
      row.lng,
      row.rating,
      row.open_hours,
      row.is_open,
      row.price_band,
    );
  }

  await client.query(
    `INSERT INTO restaurants (
      id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band
    ) VALUES ${placeholders.join(', ')}
    ON CONFLICT (id) DO NOTHING`,
    values,
  );
}

async function insertDishesBatch(
  client: pg.PoolClient,
  rows: SeedDish[],
): Promise<void> {
  const values: unknown[] = [];
  const placeholders: string[] = [];

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const offset = i * 10;
    placeholders.push(
      `($${offset + 1}, $${offset + 2}, $${offset + 3}, $${offset + 4}, $${offset + 5}, $${offset + 6}, $${offset + 7}, $${offset + 8}, $${offset + 9}, $${offset + 10})`,
    );
    values.push(
      row.id,
      row.restaurant_id,
      row.name,
      row.veg_type,
      row.jain_friendly,
      row.spice_level,
      row.allergens,
      row.price,
      row.prep_minutes,
      row.rating,
    );
  }

  await client.query(
    `INSERT INTO dishes (
      id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating
    ) VALUES ${placeholders.join(', ')}
    ON CONFLICT (id) DO NOTHING`,
    values,
  );
}

export async function ensureSchemaAndSeed(
  pool: pg.Pool,
): Promise<{ seeded: boolean; restaurantsCount: number; dishesCount: number }> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1::bigint)', [SEED_LOCK_ID]);
    await client.query(SCHEMA_SQL);

    const restaurantCountResult = await client.query<{ count: number }>(
      'SELECT COUNT(*)::int AS count FROM restaurants',
    );
    const dishCountResult = await client.query<{ count: number }>(
      'SELECT COUNT(*)::int AS count FROM dishes',
    );
    const existingRestaurants = restaurantCountResult.rows[0]?.count ?? 0;
    const existingDishes = dishCountResult.rows[0]?.count ?? 0;

    if (existingRestaurants > 0 || existingDishes > 0) {
      await client.query('COMMIT');
      return {
        seeded: false,
        restaurantsCount: existingRestaurants,
        dishesCount: existingDishes,
      };
    }

    const { restaurants, dishes } = await loadSeedData();

    for (let i = 0; i < restaurants.length; i += RESTAURANT_BATCH_SIZE) {
      await insertRestaurantsBatch(client, restaurants.slice(i, i + RESTAURANT_BATCH_SIZE));
    }

    for (let i = 0; i < dishes.length; i += DISH_BATCH_SIZE) {
      await insertDishesBatch(client, dishes.slice(i, i + DISH_BATCH_SIZE));
    }

    await client.query('COMMIT');
    return {
      seeded: true,
      restaurantsCount: restaurants.length,
      dishesCount: dishes.length,
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
