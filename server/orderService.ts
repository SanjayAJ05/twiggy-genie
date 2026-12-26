import { z } from 'zod';
import { generateId, generateOpaqueToken, hashToken } from './crypto.ts';
import { haversineKm, travelMinutes, type Coordinates } from './geo.ts';
import {
  allergensSchema,
  dietSchema,
  normalizeAllergens,
  normalizeCity,
  normalizeDiet,
  type AllowedDiet,
} from './normalize.ts';
import { canTakeOrders, isEnforceOpenHoursEnabled } from './openHours.ts';

export interface DbQueryResult<T = Record<string, unknown>> {
  rows: T[];
}

export interface DbClient {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<DbQueryResult<T>>;
  release(): void;
}

export interface DbPool {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<DbQueryResult<T>>;
  connect(): Promise<DbClient>;
}

export interface ServiceOptions {
  now?: Date;
  enforceOpenHours?: boolean;
}

export const CONFIRMATION_TTL_MS = 5 * 60 * 1000;
export const HIGH_VALUE_THRESHOLD = 2000;
export const MAX_ITEM_QUANTITY = 50;
export const MAX_SAFE_DISHES_PER_RESTAURANT = 5;
export const MAX_GROUP_MEMBERS = 5;

export const DIET_STRICTNESS: Record<AllowedDiet, number> = {
  jain: 0,
  veg: 1,
  eggetarian: 2,
  nonveg: 3,
};

export type OrderStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'CANCELLED';

export class OrderServiceError extends Error {
  readonly code: string;
  readonly status: number;
  readonly reasons: string[];

  constructor(code: string, message: string, status = 400, reasons: string[] = []) {
    super(message);
    this.name = 'OrderServiceError';
    this.code = code;
    this.status = status;
    this.reasons = reasons;
  }
}

export const searchRestaurantsInputSchema = z.object({
  city: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .optional()
    .describe("City to search in; defaults to the user's profile city."),
  cuisine: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .optional()
    .describe('Restaurant cuisine filter (e.g. "South Indian", "Desserts").'),
  veg: z
    .boolean()
    .optional()
    .describe('When true, return only vegetarian dishes (can tighten, never loosen profile diet).'),
  max_price: z
    .number()
    .finite()
    .min(0)
    .optional()
    .describe('Maximum price per dish in rupees.'),
  min_rating: z
    .number()
    .finite()
    .min(0)
    .max(5)
    .optional()
    .describe('Minimum rating between 0 and 5.'),
  max_eta_minutes: z
    .number()
    .finite()
    .min(0)
    .optional()
    .describe('Maximum delivery time (ETA) in minutes.'),
  min_spice: z
    .number()
    .int()
    .min(0)
    .max(5)
    .optional()
    .describe('Minimum spice level (0-5); use min_spice (0-5) for spicy food.'),
  dish_query: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .optional()
    .describe(
      'Matches dish NAMES only (e.g. "paneer", "dosa"), so leave it empty for general requests like "lunch" or "something nice".',
    ),
});

export const getMenuInputSchema = z.object({
  restaurant_id: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .describe('ID of the restaurant whose menu to fetch.'),
});

export const addToCartInputSchema = z.object({
  dish_id: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .describe('ID of the dish to add or update in the cart.'),
  quantity: z
    .number()
    .int()
    .min(0)
    .max(MAX_ITEM_QUANTITY)
    .describe(
      'Quantity of the dish (0-50). With mode="set", quantity 0 removes the dish from the cart.',
    ),
  mode: z
    .enum(['add', 'set'])
    .default('add')
    .describe(
      'How to apply quantity: "add" increases the existing quantity (default); "set" replaces it with the exact quantity.',
    ),
});

export const placeOrderInputSchema = z.object({
  confirmation_id: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .describe(
      'Single-use confirmation_id returned by preview_order; the user must say yes first before calling place_order.',
    ),
  confirm_high_value: z
    .boolean()
    .optional()
    .describe(
      'Set to true only after the user gives a separate second yes when preview_order flags requires_extra_confirmation.',
    ),
});

export const orderIdInputSchema = z.object({
  order_id: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .describe('ID of the user order to track or cancel.'),
});

export type SearchRestaurantsInput = z.infer<typeof searchRestaurantsInputSchema>;
export type AddToCartInput = z.infer<typeof addToCartInputSchema>;
export type PlaceOrderInput = z.infer<typeof placeOrderInputSchema>;

interface ProfileRecord {
  user_id: string;
  city: string;
  address: string;
  lat: number | null;
  lng: number | null;
  diet: string;
  allergens: string[];
  budget: number;
}

interface RestaurantRecord {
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

interface DishRecord {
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

interface CartRow {
  restaurant_id: string;
  restaurant_name: string;
  dish_id: string;
  dish_name: string;
  quantity: number;
  unit_price: number;
  prep_minutes: number;
}

export interface CartItem {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  prep_minutes: number;
}

export interface CartView {
  restaurant_id: string | null;
  restaurant_name: string | null;
  items: CartItem[];
  item_count: number;
  total: number;
}

export interface OrderItem {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  prep_minutes: number;
}

export interface PreviewOrderResult {
  confirmation_id: string;
  expires_at: string;
  restaurant_id: string;
  restaurant_name: string;
  items: OrderItem[];
  total: number;
  eta_minutes: number;
  requires_extra_confirmation: boolean;
  extra_confirmation_reasons: string[];
}

export interface OrderView {
  order_id: string;
  status: OrderStatus;
  restaurant_id: string;
  restaurant_name: string;
  items: OrderItem[];
  total: number;
  eta_minutes: number;
  placed_at: string;
  cancelled_at: string | null;
  elapsed_seconds: number;
}

interface ConfirmationRecord {
  id: string;
  user_id: string;
  restaurant_id: string;
  cart_snapshot: unknown;
  cart_hash: string;
  total: number;
  requires_extra_confirmation: boolean;
  extra_confirmation_reasons: string[];
  expires_at: Date | string;
  used_at: Date | string | null;
}

interface OrderRecord {
  id: string;
  user_id: string;
  restaurant_id: string;
  restaurant_name: string;
  items: OrderItem[] | string;
  total: number;
  eta_minutes: number;
  placed_at: Date | string;
  cancelled_at: Date | string | null;
}

function getNow(options?: ServiceOptions): Date {
  return options?.now ?? new Date();
}

function getEnforceOpenHours(options?: ServiceOptions): boolean {
  return options?.enforceOpenHours ?? isEnforceOpenHoursEnabled();
}

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toMillis(value: Date | string): number {
  return value instanceof Date ? value.getTime() : new Date(value).getTime();
}

function escapeLikePattern(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_');
}

export function normalizeCuisineFilter(value: string): string {
  const trimmed = value.trim();
  const lower = trimmed.toLowerCase();
  if (lower === 'dessert' || lower === 'desserts') {
    return 'Desserts';
  }
  return trimmed;
}

export function isDessertDishQuery(value: string): boolean {
  const lower = value.trim().toLowerCase();
  return lower === 'dessert' || lower === 'desserts' || lower === 'sweet' || lower === 'sweets';
}

export function deriveOrderStatus(
  placedAt: Date | string,
  cancelledAt: Date | string | null,
  now: Date = new Date(),
): { status: OrderStatus; elapsedSeconds: number } {
  const elapsedSeconds = Math.max(0, Math.floor((now.getTime() - toMillis(placedAt)) / 1000));
  if (cancelledAt !== null && cancelledAt !== undefined) {
    return { status: 'CANCELLED', elapsedSeconds };
  }
  if (elapsedSeconds >= 300) {
    return { status: 'DELIVERED', elapsedSeconds };
  }
  if (elapsedSeconds >= 180) {
    return { status: 'OUT_FOR_DELIVERY', elapsedSeconds };
  }
  if (elapsedSeconds >= 60) {
    return { status: 'PREPARING', elapsedSeconds };
  }
  if (elapsedSeconds >= 30) {
    return { status: 'ACCEPTED', elapsedSeconds };
  }
  return { status: 'PLACED', elapsedSeconds };
}

export function evaluateDishSafety(
  profile: { city: string; diet: string; allergens: string[] },
  restaurant: { city: string; is_open: boolean; open_hours: string },
  dish: { veg_type: string; jain_friendly: boolean; allergens: string[] },
  options?: ServiceOptions,
): { allowed: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const now = getNow(options);
  const enforceOpenHours = getEnforceOpenHours(options);

  if (!canTakeOrders(restaurant.is_open, restaurant.open_hours, { enforceOpenHours, now })) {
    reasons.push('Restaurant is not accepting orders right now.');
  }

  const userCity = normalizeCity(profile.city) ?? profile.city.trim().toLowerCase();
  const restCity = normalizeCity(restaurant.city) ?? restaurant.city.trim().toLowerCase();
  if (userCity !== restCity) {
    reasons.push(`Restaurant is in ${restaurant.city}, which does not match your city (${profile.city}).`);
  }

  const normalizedUserAllergensResult = normalizeAllergens(profile.allergens ?? []);
  const userAllergens = new Set(
    normalizedUserAllergensResult.ok ? normalizedUserAllergensResult.value : profile.allergens ?? [],
  );
  const dishAllergens = Array.isArray(dish.allergens) ? dish.allergens : [];
  for (const allergen of dishAllergens) {
    const key = allergen.trim().toLowerCase();
    if (userAllergens.has(key as never)) {
      reasons.push(`Contains allergen: ${key}.`);
    }
  }

  const diet = normalizeDiet(profile.diet) ?? profile.diet.trim().toLowerCase();
  if (diet === 'veg') {
    if (dish.veg_type !== 'veg') {
      reasons.push(`Not allowed for veg diet (dish is ${dish.veg_type}).`);
    }
  } else if (diet === 'jain') {
    if (dish.veg_type !== 'veg' || !dish.jain_friendly) {
      reasons.push('Not allowed for jain diet (must be veg and jain_friendly).');
    }
  } else if (diet === 'eggetarian') {
    if (dish.veg_type !== 'veg' && dish.veg_type !== 'egg') {
      reasons.push(`Not allowed for eggetarian diet (dish is ${dish.veg_type}).`);
    }
  }

  return {
    allowed: reasons.length === 0,
    reasons,
  };
}

export function isDishAllowedForDiet(
  dietRaw: string,
  dish: { veg_type: string; jain_friendly: boolean },
): boolean {
  const diet = normalizeDiet(dietRaw) ?? dietRaw.trim().toLowerCase();
  if (diet === 'veg') return dish.veg_type === 'veg';
  if (diet === 'jain') return dish.veg_type === 'veg' && dish.jain_friendly === true;
  if (diet === 'eggetarian') return dish.veg_type === 'veg' || dish.veg_type === 'egg';
  return true;
}

export function computeHighValueReasons(total: number, profileBudget: number): string[] {
  const reasons: string[] = [];
  if (total > HIGH_VALUE_THRESHOLD) {
    reasons.push(`Order total (${total}) exceeds ${HIGH_VALUE_THRESHOLD}.`);
  }
  if (total > profileBudget) {
    reasons.push(`Order total (${total}) exceeds your budget (${profileBudget}).`);
  }
  return reasons;
}

function buildCanonicalCartSnapshot(
  restaurantId: string,
  items: OrderItem[],
): { snapshot: Array<{ dish_id: string; name: string; quantity: number; unit_price: number }>; hash: string } {
  const snapshot = [...items]
    .sort((a, b) => a.dish_id.localeCompare(b.dish_id))
    .map((item) => ({
      dish_id: item.dish_id,
      name: item.name,
      quantity: item.quantity,
      unit_price: item.unit_price,
    }));
  const hash = hashToken(JSON.stringify({ restaurant_id: restaurantId, items: snapshot }));
  return { snapshot, hash };
}

function buildCartView(rows: CartRow[]): CartView {
  if (rows.length === 0) {
    return {
      restaurant_id: null,
      restaurant_name: null,
      items: [],
      item_count: 0,
      total: 0,
    };
  }
  const items: CartItem[] = rows.map((row) => ({
    dish_id: row.dish_id,
    name: row.dish_name,
    quantity: row.quantity,
    unit_price: row.unit_price,
    line_total: row.unit_price * row.quantity,
    prep_minutes: row.prep_minutes,
  }));
  const total = items.reduce((sum, item) => sum + item.line_total, 0);
  const itemCount = items.reduce((sum, item) => sum + item.quantity, 0);
  return {
    restaurant_id: rows[0].restaurant_id,
    restaurant_name: rows[0].restaurant_name,
    items,
    item_count: itemCount,
    total,
  };
}

function serializeOrder(row: OrderRecord, now: Date): OrderView {
  const parsedItems = typeof row.items === 'string'
    ? (JSON.parse(row.items) as OrderItem[])
    : row.items;
  const { status, elapsedSeconds } = deriveOrderStatus(row.placed_at, row.cancelled_at, now);
  return {
    order_id: row.id,
    status,
    restaurant_id: row.restaurant_id,
    restaurant_name: row.restaurant_name,
    items: Array.isArray(parsedItems) ? parsedItems : [],
    total: row.total,
    eta_minutes: row.eta_minutes,
    placed_at: toIsoString(row.placed_at),
    cancelled_at: row.cancelled_at ? toIsoString(row.cancelled_at) : null,
    elapsed_seconds: elapsedSeconds,
  };
}

function ruleErrorFromEvaluation(
  restaurant: { is_open: boolean; open_hours: string; city: string },
  profile: { city: string },
  reasons: string[],
  options?: ServiceOptions,
): OrderServiceError {
  const now = getNow(options);
  const enforceOpenHours = getEnforceOpenHours(options);
  if (!canTakeOrders(restaurant.is_open, restaurant.open_hours, { enforceOpenHours, now })) {
    return new OrderServiceError('RESTAURANT_CLOSED', reasons[0] ?? 'Restaurant is not accepting orders right now.', 409, reasons);
  }
  const userCity = normalizeCity(profile.city) ?? profile.city.trim().toLowerCase();
  const restCity = normalizeCity(restaurant.city) ?? restaurant.city.trim().toLowerCase();
  if (userCity !== restCity) {
    return new OrderServiceError('CITY_MISMATCH', reasons[0] ?? 'Restaurant is in a different city.', 400, reasons);
  }
  if (reasons.some((r) => r.startsWith('Contains allergen:'))) {
    return new OrderServiceError('ALLERGEN_CONFLICT', reasons.join(' '), 400, reasons);
  }
  if (reasons.some((r) => r.includes('diet'))) {
    return new OrderServiceError('DIET_VIOLATION', reasons.join(' '), 400, reasons);
  }
  return new OrderServiceError('RULE_VIOLATION', reasons.join(' '), 400, reasons);
}

export interface GroupMemberRecord {
  id: string;
  user_id: string;
  name: string;
  diet: string;
  allergens: string[];
  created_at: Date | string;
}

export interface GroupMemberView {
  id: string;
  name: string;
  diet: string;
  allergens: string[];
  created_at: string;
}

export interface GroupOrderState {
  enabled: boolean;
  members: GroupMemberView[];
  max_members: number;
  people_count: number;
  effective_diet: string;
  effective_allergens: string[];
}

export const groupMemberInputSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Member name is required.')
    .max(80, 'Member name must be 80 characters or fewer.'),
  diet: dietSchema,
  allergens: allergensSchema.default([]),
});

export const groupSettingsInputSchema = z.object({
  enabled: z.boolean(),
});

export function combineStrictestDiet(baseDiet: string, memberDiets: string[]): AllowedDiet {
  let strictest: AllowedDiet = normalizeDiet(baseDiet) ?? 'jain';
  for (const raw of memberDiets) {
    const candidate = normalizeDiet(raw);
    if (!candidate) {
      continue;
    }
    if (DIET_STRICTNESS[candidate] < DIET_STRICTNESS[strictest]) {
      strictest = candidate;
    }
  }
  return strictest;
}

export function combineAllergensUnion(
  baseAllergens: string[],
  memberAllergenLists: string[][],
): string[] {
  const combined: string[] = [];
  const seen = new Set<string>();

  const pushAllergen = (raw: string) => {
    const normalized = normalizeAllergens([raw]);
    if (normalized.ok) {
      for (const item of normalized.value) {
        if (!seen.has(item)) {
          seen.add(item);
          combined.push(item);
        }
      }
      return;
    }
    const fallback = raw.trim().toLowerCase();
    if (fallback && !seen.has(fallback)) {
      seen.add(fallback);
      combined.push(fallback);
    }
  };

  for (const item of baseAllergens) {
    pushAllergen(item);
  }
  for (const list of memberAllergenLists) {
    for (const item of list) {
      pushAllergen(item);
    }
  }
  return combined;
}

async function fetchRawProfile(db: DbPool | DbClient, userId: string): Promise<ProfileRecord> {
  const result = await db.query<ProfileRecord>(
    `SELECT user_id, city, address, lat, lng, diet, allergens, budget
    FROM profiles
    WHERE user_id = $1`,
    [userId],
  );
  const profile = result.rows[0];
  if (!profile) {
    throw new OrderServiceError('PROFILE_NOT_FOUND', 'User profile not found.', 404);
  }
  return profile;
}

async function fetchGroupOrderEnabled(db: DbPool | DbClient, userId: string): Promise<boolean> {
  const result = await db.query<{ enabled: boolean }>(
    `SELECT enabled
    FROM group_order_settings
    WHERE user_id = $1`,
    [userId],
  );
  return result.rows[0]?.enabled === true;
}

async function fetchGroupMembers(
  db: DbPool | DbClient,
  userId: string,
): Promise<GroupMemberRecord[]> {
  const result = await db.query<GroupMemberRecord>(
    `SELECT id, user_id, name, diet, allergens, created_at
    FROM group_members
    WHERE user_id = $1
    ORDER BY created_at ASC, id ASC`,
    [userId],
  );
  return result.rows;
}

function serializeGroupMember(row: GroupMemberRecord): GroupMemberView {
  return {
    id: row.id,
    name: row.name,
    diet: row.diet,
    allergens: Array.isArray(row.allergens) ? [...row.allergens] : [],
    created_at:
      row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  };
}

function buildGroupOrderState(
  profile: ProfileRecord,
  enabled: boolean,
  members: GroupMemberRecord[],
): GroupOrderState {
  const ownAllergens = Array.isArray(profile.allergens) ? [...profile.allergens] : [];
  if (!enabled) {
    return {
      enabled: false,
      members: members.map(serializeGroupMember),
      max_members: MAX_GROUP_MEMBERS,
      people_count: 1,
      effective_diet: profile.diet,
      effective_allergens: ownAllergens,
    };
  }

  return {
    enabled: true,
    members: members.map(serializeGroupMember),
    max_members: MAX_GROUP_MEMBERS,
    people_count: 1 + members.length,
    effective_diet: combineStrictestDiet(
      profile.diet,
      members.map((m) => m.diet),
    ),
    effective_allergens: combineAllergensUnion(
      ownAllergens,
      members.map((m) => (Array.isArray(m.allergens) ? m.allergens : [])),
    ),
  };
}

async function fetchProfile(db: DbPool | DbClient, userId: string): Promise<ProfileRecord> {
  const profile = await fetchRawProfile(db, userId);
  const groupEnabled = await fetchGroupOrderEnabled(db, userId);
  if (!groupEnabled) {
    return profile;
  }

  const members = await fetchGroupMembers(db, userId);
  if (members.length === 0) {
    return profile;
  }

  const ownAllergens = Array.isArray(profile.allergens) ? profile.allergens : [];
  return {
    ...profile,
    diet: combineStrictestDiet(
      profile.diet,
      members.map((m) => m.diet),
    ),
    allergens: combineAllergensUnion(
      ownAllergens,
      members.map((m) => (Array.isArray(m.allergens) ? m.allergens : [])),
    ),
  };
}

export async function getGroupOrderState(
  pool: DbPool,
  userId: string,
): Promise<GroupOrderState> {
  const profile = await fetchRawProfile(pool, userId);
  const enabled = await fetchGroupOrderEnabled(pool, userId);
  const members = await fetchGroupMembers(pool, userId);
  return buildGroupOrderState(profile, enabled, members);
}

export async function addGroupMember(
  pool: DbPool,
  userId: string,
  rawInput: unknown,
): Promise<GroupOrderState> {
  const parsed = groupMemberInputSchema.safeParse(rawInput ?? {});
  if (!parsed.success) {
    throw new OrderServiceError(
      'INVALID_INPUT',
      parsed.error.issues.map((i) => i.message).join('; '),
      400,
    );
  }
  const { name, diet, allergens } = parsed.data;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [userId]);

    const profile = await fetchRawProfile(client, userId);
    const existing = await fetchGroupMembers(client, userId);
    if (existing.length >= MAX_GROUP_MEMBERS) {
      throw new OrderServiceError(
        'GROUP_FULL',
        `You can add up to ${MAX_GROUP_MEMBERS} group members.`,
        400,
      );
    }

    await client.query(
      `INSERT INTO group_members (id, user_id, name, diet, allergens)
      VALUES ($1, $2, $3, $4, $5)`,
      [generateId(), userId, name, diet, allergens],
    );

    const enabled = await fetchGroupOrderEnabled(client, userId);
    const updatedMembers = await fetchGroupMembers(client, userId);
    await client.query('COMMIT');
    return buildGroupOrderState(profile, enabled, updatedMembers);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function removeGroupMember(
  pool: DbPool,
  userId: string,
  memberId: string,
): Promise<GroupOrderState> {
  const trimmedId = typeof memberId === 'string' ? memberId.trim() : '';
  if (!trimmedId) {
    throw new OrderServiceError('INVALID_INPUT', 'A valid member ID is required.', 400);
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [userId]);

    const profile = await fetchRawProfile(client, userId);
    const deleted = await client.query<{ id: string }>(
      `DELETE FROM group_members
      WHERE id = $1 AND user_id = $2
      RETURNING id`,
      [trimmedId, userId],
    );
    if (deleted.rows.length === 0) {
      throw new OrderServiceError('GROUP_MEMBER_NOT_FOUND', 'Group member not found.', 404);
    }

    const enabled = await fetchGroupOrderEnabled(client, userId);
    const updatedMembers = await fetchGroupMembers(client, userId);
    await client.query('COMMIT');
    return buildGroupOrderState(profile, enabled, updatedMembers);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function setGroupOrderEnabled(
  pool: DbPool,
  userId: string,
  rawInput: unknown,
): Promise<GroupOrderState> {
  const parsed = groupSettingsInputSchema.safeParse(rawInput ?? {});
  if (!parsed.success) {
    throw new OrderServiceError(
      'INVALID_INPUT',
      parsed.error.issues.map((i) => i.message).join('; '),
      400,
    );
  }
  const { enabled } = parsed.data;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [userId]);

    const profile = await fetchRawProfile(client, userId);
    await client.query(
      `INSERT INTO group_order_settings (user_id, enabled, updated_at)
      VALUES ($1, $2, NOW())
      ON CONFLICT (user_id) DO UPDATE SET
        enabled = EXCLUDED.enabled,
        updated_at = NOW()`,
      [userId, enabled],
    );

    const members = await fetchGroupMembers(client, userId);
    await client.query('COMMIT');
    return buildGroupOrderState(profile, enabled, members);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function resolveUserLocation(
  db: DbPool | DbClient,
  profile: ProfileRecord,
  city: string,
): Promise<Coordinates> {
  if (profile.lat !== null && profile.lng !== null) {
    return { lat: profile.lat, lng: profile.lng };
  }
  const centerResult = await db.query<{ avg_lat: number | null; avg_lng: number | null }>(
    'SELECT AVG(lat) AS avg_lat, AVG(lng) AS avg_lng FROM restaurants WHERE LOWER(city) = LOWER($1)',
    [city],
  );
  const center = centerResult.rows[0];
  if (center && center.avg_lat !== null && center.avg_lng !== null) {
    return { lat: center.avg_lat, lng: center.avg_lng };
  }
  return { lat: 0, lng: 0 };
}

async function fetchCartRows(db: DbPool | DbClient, userId: string): Promise<CartRow[]> {
  const result = await db.query<CartRow>(
    `SELECT
      c.restaurant_id,
      r.name AS restaurant_name,
      c.dish_id,
      d.name AS dish_name,
      c.quantity,
      d.price AS unit_price,
      d.prep_minutes
    FROM cart_items c
    INNER JOIN restaurants r ON r.id = c.restaurant_id
    INNER JOIN dishes d ON d.id = c.dish_id
    WHERE c.user_id = $1
    ORDER BY c.dish_id ASC`,
    [userId],
  );
  return result.rows;
}

export async function searchRestaurantsForUser(
  pool: DbPool,
  userId: string,
  rawInput: unknown,
  options?: ServiceOptions,
) {
  const parsed = searchRestaurantsInputSchema.safeParse(rawInput ?? {});
  if (!parsed.success) {
    throw new OrderServiceError(
      'INVALID_INPUT',
      parsed.error.issues.map((i) => i.message).join('; '),
      400,
    );
  }
  const input = parsed.data;
  const profile = await fetchProfile(pool, userId);

  let city = profile.city;
  if (input.city !== undefined) {
    const normalized = normalizeCity(input.city);
    if (!normalized) {
      throw new OrderServiceError('INVALID_CITY', `Unknown city "${input.city}".`, 400);
    }
    city = normalized;
  }

  const userLocation = await resolveUserLocation(pool, profile, city);
  const now = getNow(options);
  const enforceOpenHours = getEnforceOpenHours(options);

  // Explicitly select only safe columns — NEVER select description.
  const params: unknown[] = [city];
  const restConditions: string[] = ['LOWER(r.city) = LOWER($1)'];
  if (input.cuisine !== undefined) {
    params.push(normalizeCuisineFilter(input.cuisine));
    restConditions.push(`LOWER(r.cuisine) = LOWER($${params.length})`);
  }
  if (input.min_rating !== undefined) {
    params.push(input.min_rating);
    restConditions.push(`r.rating >= $${params.length}`);
  }

  const restResult = await pool.query<RestaurantRecord>(
    `SELECT id, name, city, cuisine, lat, lng, rating, open_hours, is_open, price_band
    FROM restaurants r
    WHERE ${restConditions.join(' AND ')}
    ORDER BY r.rating DESC, r.id ASC`,
    params,
  );

  if (restResult.rows.length === 0) {
    return { city, restaurants: [] };
  }

  const restaurantIds = restResult.rows.map((r) => r.id);
  const dishParams: unknown[] = [restaurantIds];
  const dishConditions: string[] = ['d.restaurant_id = ANY($1::text[])'];

  // Profile rules are ALWAYS enforced and can never be loosened by tool input.
  const profileDiet = normalizeDiet(profile.diet) ?? profile.diet.trim().toLowerCase();
  if (profileDiet === 'veg') {
    dishConditions.push(`d.veg_type = 'veg'`);
  } else if (profileDiet === 'jain') {
    dishConditions.push(`d.veg_type = 'veg' AND d.jain_friendly = TRUE`);
  } else if (profileDiet === 'eggetarian') {
    dishConditions.push(`d.veg_type IN ('veg', 'egg')`);
  }

  // Tool veg=true can tighten, never loosen profile diet.
  if (input.veg === true) {
    dishConditions.push(`d.veg_type = 'veg'`);
  }

  const normalizedUserAllergensResult = normalizeAllergens(profile.allergens ?? []);
  const userAllergens = normalizedUserAllergensResult.ok
    ? normalizedUserAllergensResult.value
    : profile.allergens ?? [];
  if (userAllergens.length > 0) {
    dishParams.push(userAllergens);
    dishConditions.push(`NOT (d.allergens && $${dishParams.length}::text[])`);
  }

  if (input.max_price !== undefined) {
    dishParams.push(input.max_price);
    dishConditions.push(`d.price <= $${dishParams.length}`);
  }
  if (input.min_spice !== undefined) {
    dishParams.push(input.min_spice);
    dishConditions.push(`d.spice_level >= $${dishParams.length}`);
  }
  if (input.dish_query !== undefined) {
    dishParams.push(`%${escapeLikePattern(input.dish_query)}%`);
    const likeIdx = dishParams.length;
    const dessertRestaurantIds = isDessertDishQuery(input.dish_query)
      ? restResult.rows
          .filter((r) => r.cuisine.toLowerCase() === 'desserts')
          .map((r) => r.id)
      : [];
    if (dessertRestaurantIds.length > 0) {
      dishParams.push(dessertRestaurantIds);
      dishConditions.push(
        `(d.name ILIKE $${likeIdx} ESCAPE '\\' OR d.restaurant_id = ANY($${dishParams.length}::text[]))`,
      );
    } else {
      dishConditions.push(`d.name ILIKE $${likeIdx} ESCAPE '\\'`);
    }
  }

  const dishResult = await pool.query<DishRecord>(
    `SELECT id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating
    FROM dishes d
    WHERE ${dishConditions.join(' AND ')}
    ORDER BY d.rating DESC, d.price ASC, d.id ASC`,
    dishParams,
  );

  const dishesByRest = new Map<string, DishRecord[]>();
  for (const dish of dishResult.rows) {
    const bucket = dishesByRest.get(dish.restaurant_id);
    if (bucket) bucket.push(dish);
    else dishesByRest.set(dish.restaurant_id, [dish]);
  }

  const outputRestaurants: Array<{
    id: string;
    name: string;
    city: string;
    cuisine: string;
    rating: number;
    open_hours: string;
    is_open: boolean;
    accepting_orders: boolean;
    price_band: number;
    distance_km: number;
    eta_minutes: number;
    safe_dishes: Array<{
      id: string;
      name: string;
      veg_type: string;
      jain_friendly: boolean;
      spice_level: number;
      allergens: string[];
      price: number;
      prep_minutes: number;
      eta_minutes: number;
      rating: number;
    }>;
  }> = [];

  for (const rest of restResult.rows) {
    const distanceKm = haversineKm(userLocation, { lat: rest.lat, lng: rest.lng });
    const travelMins = travelMinutes(distanceKm);
    const acceptingOrders = canTakeOrders(rest.is_open, rest.open_hours, { enforceOpenHours, now });

    const candidateDishes = dishesByRest.get(rest.id) ?? [];
    const matchedSafeDishes = candidateDishes
      .filter((dish) => {
        if (!isDishAllowedForDiet(profile.diet, dish)) return false;
        const dishEta = dish.prep_minutes + travelMins;
        if (input.max_eta_minutes !== undefined && dishEta > input.max_eta_minutes) {
          return false;
        }
        return true;
      })
      .map((dish) => ({
        id: dish.id,
        name: dish.name,
        veg_type: dish.veg_type,
        jain_friendly: dish.jain_friendly,
        spice_level: dish.spice_level,
        allergens: Array.isArray(dish.allergens) ? dish.allergens : [],
        price: dish.price,
        prep_minutes: dish.prep_minutes,
        eta_minutes: dish.prep_minutes + travelMins,
        rating: dish.rating,
      }));

    if (matchedSafeDishes.length === 0) {
      continue;
    }

    const minEta = matchedSafeDishes.reduce(
      (min, dish) => (dish.eta_minutes < min ? dish.eta_minutes : min),
      matchedSafeDishes[0].eta_minutes,
    );

    outputRestaurants.push({
      id: rest.id,
      name: rest.name,
      city: rest.city,
      cuisine: rest.cuisine,
      rating: rest.rating,
      open_hours: rest.open_hours,
      is_open: rest.is_open,
      accepting_orders: acceptingOrders,
      price_band: rest.price_band,
      distance_km: Number(distanceKm.toFixed(3)),
      eta_minutes: minEta,
      safe_dishes: matchedSafeDishes.slice(0, MAX_SAFE_DISHES_PER_RESTAURANT),
    });
  }

  outputRestaurants.sort((a, b) => {
    if (b.rating !== a.rating) return b.rating - a.rating;
    if (a.eta_minutes !== b.eta_minutes) return a.eta_minutes - b.eta_minutes;
    return a.id.localeCompare(b.id);
  });

  return {
    city,
    restaurants: outputRestaurants,
  };
}

export async function getMenuForUser(
  pool: DbPool,
  userId: string,
  rawInput: unknown,
  options?: ServiceOptions,
) {
  const parsed = getMenuInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new OrderServiceError(
      'INVALID_INPUT',
      parsed.error.issues.map((i) => i.message).join('; '),
      400,
    );
  }

  const profile = await fetchProfile(pool, userId);

  // Explicitly select only safe columns — NEVER select description.
  const restResult = await pool.query<RestaurantRecord>(
    `SELECT id, name, city, cuisine, lat, lng, rating, open_hours, is_open, price_band
    FROM restaurants
    WHERE id = $1`,
    [parsed.data.restaurant_id],
  );
  const rest = restResult.rows[0];
  if (!rest) {
    throw new OrderServiceError('RESTAURANT_NOT_FOUND', 'Restaurant not found.', 404);
  }

  const userLocation = await resolveUserLocation(pool, profile, rest.city);
  const distanceKm = haversineKm(userLocation, { lat: rest.lat, lng: rest.lng });
  const travelMins = travelMinutes(distanceKm);
  const now = getNow(options);
  const enforceOpenHours = getEnforceOpenHours(options);
  const acceptingOrders = canTakeOrders(rest.is_open, rest.open_hours, { enforceOpenHours, now });

  const dishesResult = await pool.query<DishRecord>(
    `SELECT id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating
    FROM dishes
    WHERE restaurant_id = $1
    ORDER BY id ASC`,
    [rest.id],
  );

  const dishes = dishesResult.rows.map((dish) => {
    const safety = evaluateDishSafety(profile, rest, dish, options);
    return {
      id: dish.id,
      name: dish.name,
      veg_type: dish.veg_type,
      jain_friendly: dish.jain_friendly,
      spice_level: dish.spice_level,
      allergens: Array.isArray(dish.allergens) ? dish.allergens : [],
      price: dish.price,
      prep_minutes: dish.prep_minutes,
      eta_minutes: dish.prep_minutes + travelMins,
      rating: dish.rating,
      allowed: safety.allowed,
      reasons: safety.reasons,
    };
  });

  return {
    restaurant: {
      id: rest.id,
      name: rest.name,
      city: rest.city,
      cuisine: rest.cuisine,
      rating: rest.rating,
      open_hours: rest.open_hours,
      is_open: rest.is_open,
      accepting_orders: acceptingOrders,
      price_band: rest.price_band,
      distance_km: Number(distanceKm.toFixed(3)),
    },
    dishes,
  };
}

export async function viewCart(pool: DbPool, userId: string): Promise<CartView> {
  const rows = await fetchCartRows(pool, userId);
  return buildCartView(rows);
}

export async function addToCart(
  pool: DbPool,
  userId: string,
  rawInput: unknown,
  options?: ServiceOptions,
): Promise<CartView> {
  const parsed = addToCartInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new OrderServiceError(
      'INVALID_INPUT',
      parsed.error.issues.map((i) => i.message).join('; '),
      400,
    );
  }
  const { dish_id: dishId, quantity, mode } = parsed.data;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [userId]);

    if (mode === 'set' && quantity === 0) {
      await client.query(
        'DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2',
        [userId, dishId],
      );
      const rows = await fetchCartRows(client, userId);
      await client.query('COMMIT');
      return buildCartView(rows);
    }

    if (mode === 'add' && quantity === 0) {
      const rows = await fetchCartRows(client, userId);
      await client.query('COMMIT');
      return buildCartView(rows);
    }

    const profile = await fetchProfile(client, userId);

    const dishResult = await client.query<DishRecord>(
      `SELECT id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating
      FROM dishes
      WHERE id = $1`,
      [dishId],
    );
    const dish = dishResult.rows[0];
    if (!dish) {
      throw new OrderServiceError('DISH_NOT_FOUND', 'Dish not found.', 404);
    }

    // Explicitly select only safe columns — NEVER select description.
    const restResult = await client.query<RestaurantRecord>(
      `SELECT id, name, city, cuisine, lat, lng, rating, open_hours, is_open, price_band
      FROM restaurants
      WHERE id = $1`,
      [dish.restaurant_id],
    );
    const rest = restResult.rows[0];
    if (!rest) {
      throw new OrderServiceError('RESTAURANT_NOT_FOUND', 'Restaurant not found.', 404);
    }

    const safety = evaluateDishSafety(profile, rest, dish, options);
    if (!safety.allowed) {
      throw ruleErrorFromEvaluation(rest, profile, safety.reasons, options);
    }

    const existingRows = await client.query<{ restaurant_id: string; dish_id: string; quantity: number }>(
      'SELECT restaurant_id, dish_id, quantity FROM cart_items WHERE user_id = $1 FOR UPDATE',
      [userId],
    );
    const otherRestRow = existingRows.rows.find((row) => row.restaurant_id !== rest.id);
    if (otherRestRow) {
      throw new OrderServiceError(
        'CART_CONFLICT_RESTAURANT',
        'Your cart already has items from another restaurant. Remove them before adding items from a new restaurant.',
        409,
        [`Current cart restaurant: ${otherRestRow.restaurant_id}`, `Requested restaurant: ${rest.id}`],
      );
    }

    const existingItem = existingRows.rows.find((row) => row.dish_id === dishId);
    const nextQty = mode === 'set' ? quantity : (existingItem?.quantity ?? 0) + quantity;
    if (nextQty > MAX_ITEM_QUANTITY) {
      throw new OrderServiceError(
        'INVALID_QUANTITY',
        `Quantity cannot exceed ${MAX_ITEM_QUANTITY}.`,
        400,
      );
    }

    await client.query(
      `INSERT INTO cart_items (user_id, restaurant_id, dish_id, quantity, updated_at)
      VALUES ($1, $2, $3, $4, NOW())
      ON CONFLICT (user_id, dish_id)
      DO UPDATE SET quantity = EXCLUDED.quantity, updated_at = NOW()`,
      [userId, rest.id, dish.id, nextQty],
    );

    const rows = await fetchCartRows(client, userId);
    await client.query('COMMIT');
    return buildCartView(rows);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function validateFullCart(
  db: DbPool | DbClient,
  userId: string,
  options?: ServiceOptions,
): Promise<{
  profile: ProfileRecord;
  restaurant: RestaurantRecord;
  items: OrderItem[];
  total: number;
  etaMinutes: number;
  cartHash: string;
  cartSnapshot: Array<{ dish_id: string; name: string; quantity: number; unit_price: number }>;
}> {
  const profile = await fetchProfile(db, userId);
  const cartRows = await db.query<{
    restaurant_id: string;
    dish_id: string;
    quantity: number;
  }>(
    'SELECT restaurant_id, dish_id, quantity FROM cart_items WHERE user_id = $1 ORDER BY dish_id ASC',
    [userId],
  );

  if (cartRows.rows.length === 0) {
    throw new OrderServiceError('EMPTY_CART', 'Your cart is empty.', 400);
  }

  const restaurantId = cartRows.rows[0].restaurant_id;
  if (cartRows.rows.some((row) => row.restaurant_id !== restaurantId)) {
    throw new OrderServiceError(
      'CART_CONFLICT_RESTAURANT',
      'Your cart contains items from multiple restaurants.',
      409,
    );
  }

  const restResult = await db.query<RestaurantRecord>(
    `SELECT id, name, city, cuisine, lat, lng, rating, open_hours, is_open, price_band
    FROM restaurants
    WHERE id = $1`,
    [restaurantId],
  );
  const restaurant = restResult.rows[0];
  if (!restaurant) {
    throw new OrderServiceError('RESTAURANT_NOT_FOUND', 'Restaurant not found.', 404);
  }

  const dishIds = cartRows.rows.map((row) => row.dish_id);
  const dishResult = await db.query<DishRecord>(
    `SELECT id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating
    FROM dishes
    WHERE id = ANY($1::text[])`,
    [dishIds],
  );
  const dishMap = new Map(dishResult.rows.map((dish) => [dish.id, dish]));

  const items: OrderItem[] = [];
  let maxPrepMinutes = 0;

  for (const row of cartRows.rows) {
    const dish = dishMap.get(row.dish_id);
    if (!dish) {
      throw new OrderServiceError('DISH_NOT_FOUND', `Dish ${row.dish_id} no longer exists.`, 404);
    }
    const safety = evaluateDishSafety(profile, restaurant, dish, options);
    if (!safety.allowed) {
      throw ruleErrorFromEvaluation(restaurant, profile, safety.reasons, options);
    }
    items.push({
      dish_id: dish.id,
      name: dish.name,
      quantity: row.quantity,
      unit_price: dish.price,
      line_total: dish.price * row.quantity,
      prep_minutes: dish.prep_minutes,
    });
    if (dish.prep_minutes > maxPrepMinutes) {
      maxPrepMinutes = dish.prep_minutes;
    }
  }

  const total = items.reduce((sum, item) => sum + item.line_total, 0);
  const userLocation = await resolveUserLocation(db, profile, restaurant.city);
  const distanceKm = haversineKm(userLocation, { lat: restaurant.lat, lng: restaurant.lng });
  const etaMinutes = maxPrepMinutes + travelMinutes(distanceKm);
  const { snapshot, hash } = buildCanonicalCartSnapshot(restaurant.id, items);

  return {
    profile,
    restaurant,
    items,
    total,
    etaMinutes,
    cartHash: hash,
    cartSnapshot: snapshot,
  };
}

export async function previewOrder(
  pool: DbPool,
  userId: string,
  options?: ServiceOptions,
): Promise<PreviewOrderResult> {
  const now = getNow(options);
  const validated = await validateFullCart(pool, userId, options);
  const extraReasons = computeHighValueReasons(validated.total, validated.profile.budget);
  const requiresExtraConfirmation = extraReasons.length > 0;
  const confirmationId = generateOpaqueToken();
  const expiresAt = new Date(now.getTime() + CONFIRMATION_TTL_MS);

  await pool.query(
    `INSERT INTO order_confirmations (
      id, user_id, restaurant_id, cart_snapshot, cart_hash, total,
      requires_extra_confirmation, extra_confirmation_reasons, expires_at
    ) VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9)`,
    [
      confirmationId,
      userId,
      validated.restaurant.id,
      JSON.stringify(validated.cartSnapshot),
      validated.cartHash,
      validated.total,
      requiresExtraConfirmation,
      extraReasons,
      expiresAt,
    ],
  );

  return {
    confirmation_id: confirmationId,
    expires_at: expiresAt.toISOString(),
    restaurant_id: validated.restaurant.id,
    restaurant_name: validated.restaurant.name,
    items: validated.items,
    total: validated.total,
    eta_minutes: validated.etaMinutes,
    requires_extra_confirmation: requiresExtraConfirmation,
    extra_confirmation_reasons: extraReasons,
  };
}

export async function placeOrder(
  pool: DbPool,
  userId: string,
  rawInput: unknown,
  options?: ServiceOptions,
): Promise<OrderView> {
  const parsed = placeOrderInputSchema.safeParse(rawInput ?? {});
  if (!parsed.success) {
    throw new OrderServiceError(
      'CONFIRMATION_REQUIRED',
      'A valid confirmation_id from preview_order is required to place an order.',
      400,
    );
  }
  const { confirmation_id: confirmationId, confirm_high_value: confirmHighValue } = parsed.data;
  const now = getNow(options);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [userId]);

    const confResult = await client.query<ConfirmationRecord>(
      `SELECT
        id, user_id, restaurant_id, cart_snapshot, cart_hash, total,
        requires_extra_confirmation, extra_confirmation_reasons, expires_at, used_at
      FROM order_confirmations
      WHERE id = $1
      FOR UPDATE`,
      [confirmationId],
    );
    const confirmation = confResult.rows[0];
    if (!confirmation) {
      throw new OrderServiceError('CONFIRMATION_NOT_FOUND', 'Order confirmation not found.', 404);
    }
    if (confirmation.user_id !== userId) {
      throw new OrderServiceError(
        'CONFIRMATION_FORBIDDEN',
        'Order confirmation does not belong to this user.',
        403,
      );
    }
    if (confirmation.used_at !== null && confirmation.used_at !== undefined) {
      throw new OrderServiceError(
        'CONFIRMATION_ALREADY_USED',
        'Order confirmation has already been used.',
        409,
      );
    }
    if (toMillis(confirmation.expires_at) <= now.getTime()) {
      throw new OrderServiceError(
        'CONFIRMATION_EXPIRED',
        'Order confirmation has expired. Please call preview_order again.',
        409,
      );
    }

    const validated = await validateFullCart(client, userId, options);

    if (
      validated.restaurant.id !== confirmation.restaurant_id ||
      validated.cartHash !== confirmation.cart_hash ||
      validated.total !== confirmation.total
    ) {
      throw new OrderServiceError(
        'CART_CHANGED',
        'Your cart or prices changed after preview. Please call preview_order again.',
        409,
      );
    }

    const currentExtraReasons = computeHighValueReasons(validated.total, validated.profile.budget);
    const requiresExtra = confirmation.requires_extra_confirmation || currentExtraReasons.length > 0;
    const allReasons = Array.from(
      new Set([...(confirmation.extra_confirmation_reasons ?? []), ...currentExtraReasons]),
    );
    if (requiresExtra && confirmHighValue !== true) {
      throw new OrderServiceError(
        'EXTRA_CONFIRMATION_REQUIRED',
        'High-value order requires confirm_high_value=true.',
        409,
        allReasons,
      );
    }

    await client.query(
      'UPDATE order_confirmations SET used_at = $1 WHERE id = $2',
      [now, confirmation.id],
    );

    const orderId = generateId();
    const orderResult = await client.query<OrderRecord>(
      `INSERT INTO orders (
        id, user_id, restaurant_id, restaurant_name, confirmation_id,
        items, total, eta_minutes, placed_at, cancelled_at
      ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, NULL)
      RETURNING id, user_id, restaurant_id, restaurant_name, items, total, eta_minutes, placed_at, cancelled_at`,
      [
        orderId,
        userId,
        validated.restaurant.id,
        validated.restaurant.name,
        confirmation.id,
        JSON.stringify(validated.items),
        validated.total,
        validated.etaMinutes,
        now,
      ],
    );

    await client.query('DELETE FROM cart_items WHERE user_id = $1', [userId]);

    await client.query('COMMIT');
    return serializeOrder(orderResult.rows[0], now);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function listOrders(
  pool: DbPool,
  userId: string,
  options?: ServiceOptions,
): Promise<{ orders: OrderView[] }> {
  const now = getNow(options);
  const result = await pool.query<OrderRecord>(
    `SELECT id, user_id, restaurant_id, restaurant_name, items, total, eta_minutes, placed_at, cancelled_at
    FROM orders
    WHERE user_id = $1
    ORDER BY placed_at DESC`,
    [userId],
  );
  return {
    orders: result.rows.map((row) => serializeOrder(row, now)),
  };
}

export async function trackOrder(
  pool: DbPool,
  userId: string,
  rawInput: unknown,
  options?: ServiceOptions,
): Promise<OrderView> {
  const parsed = orderIdInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new OrderServiceError('INVALID_INPUT', 'A valid order_id is required.', 400);
  }
  const now = getNow(options);
  const result = await pool.query<OrderRecord>(
    `SELECT id, user_id, restaurant_id, restaurant_name, items, total, eta_minutes, placed_at, cancelled_at
    FROM orders
    WHERE id = $1 AND user_id = $2`,
    [parsed.data.order_id, userId],
  );
  const order = result.rows[0];
  if (!order) {
    throw new OrderServiceError('ORDER_NOT_FOUND', 'Order not found.', 404);
  }
  return serializeOrder(order, now);
}

export async function cancelOrder(
  pool: DbPool,
  userId: string,
  rawInput: unknown,
  options?: ServiceOptions,
): Promise<OrderView> {
  const parsed = orderIdInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new OrderServiceError('INVALID_INPUT', 'A valid order_id is required.', 400);
  }
  const now = getNow(options);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const result = await client.query<OrderRecord>(
      `SELECT id, user_id, restaurant_id, restaurant_name, items, total, eta_minutes, placed_at, cancelled_at
      FROM orders
      WHERE id = $1 AND user_id = $2
      FOR UPDATE`,
      [parsed.data.order_id, userId],
    );
    const order = result.rows[0];
    if (!order) {
      throw new OrderServiceError('ORDER_NOT_FOUND', 'Order not found.', 404);
    }

    const { status } = deriveOrderStatus(order.placed_at, order.cancelled_at, now);
    if (status !== 'PLACED' && status !== 'ACCEPTED') {
      throw new OrderServiceError(
        'CANCEL_NOT_ALLOWED',
        `Order cannot be cancelled while in status ${status}.`,
        409,
        [`Current status: ${status}`],
      );
    }

    const updateResult = await client.query<OrderRecord>(
      `UPDATE orders
      SET cancelled_at = $1
      WHERE id = $2 AND user_id = $3
      RETURNING id, user_id, restaurant_id, restaurant_name, items, total, eta_minutes, placed_at, cancelled_at`,
      [now, order.id, userId],
    );

    await client.query('COMMIT');
    return serializeOrder(updateResult.rows[0], now);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
