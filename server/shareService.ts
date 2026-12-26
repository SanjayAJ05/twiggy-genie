import { z } from 'zod';
import { generateId, generateOpaqueToken, hashToken } from './crypto.ts';
import {
  addGroupMember,
  addToCart,
  getGroupOrderState,
  MAX_GROUP_MEMBERS,
  MAX_ITEM_QUANTITY,
  OrderServiceError,
  searchRestaurantsForUser,
  setGroupOrderEnabled,
  viewCart,
  type CartItem,
  type CartView,
  type DbClient,
  type DbPool,
  type ServiceOptions,
} from './orderService.ts';

export const SHARE_LINK_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
export const OWNER_CONTRIBUTOR_ID = 'owner';

export interface ShareLinkRecord {
  id: string;
  owner_user_id: string;
  token_hash: string;
  expires_at: Date | string;
  revoked_at: Date | string | null;
  created_at: Date | string;
}

export interface GuestSessionRecord {
  id: string;
  share_link_id: string;
  owner_user_id: string;
  member_id: string;
  token_hash: string;
  created_at: Date | string;
}

export interface ContributionRecord {
  owner_user_id: string;
  dish_id: string;
  contributor_id: string;
  contributor_name: string;
  quantity: number;
}

export interface OwnerShareLinkView {
  active: boolean;
  link: {
    id: string;
    expires_at: string;
    created_at: string;
    guest_count: number;
  } | null;
}

export interface CreatedShareLinkView {
  id: string;
  token: string;
  path: string;
  expires_at: string;
  created_at: string;
  guest_count: number;
}

export interface GuestProfileView {
  id: string;
  name: string;
  diet: string;
  allergens: string[];
}

export interface GuestShareInfoView {
  valid: true;
  expires_at: string;
  city: string;
  member_count: number;
  max_members: number;
  joined: boolean;
  guest: GuestProfileView | null;
}

export interface GuestCartContributor {
  name: string;
  quantity: number;
  is_you: boolean;
}

export interface GuestCartItemView {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  own_quantity: number;
  can_remove: boolean;
  contributors: GuestCartContributor[];
}

export interface GuestCartView {
  restaurant_id: string | null;
  restaurant_name: string | null;
  items: GuestCartItemView[];
  item_count: number;
  total: number;
}

export interface OwnerCartContributor {
  name: string;
  quantity: number;
  is_owner: boolean;
}

export interface EnrichedOwnerCartItem extends CartItem {
  contributors?: OwnerCartContributor[];
}

export interface EnrichedOwnerCartView extends Omit<CartView, 'items'> {
  items: EnrichedOwnerCartItem[];
}

export interface GuestDishView {
  id: string;
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  price: number;
  eta_minutes: number;
  rating: number;
}

export interface GuestRestaurantView {
  id: string;
  name: string;
  cuisine: string;
  rating: number;
  eta_minutes: number;
  accepting_orders: boolean;
  safe_dishes: GuestDishView[];
}

export interface GuestMenuView {
  city: string;
  restaurants: GuestRestaurantView[];
}

export const guestAddItemSchema = z.object({
  dish_id: z.string().trim().min(1, 'dish_id is required.').max(64),
  quantity: z.number().int().min(1, 'Quantity must be at least 1.').max(MAX_ITEM_QUANTITY),
});

export const guestMenuFilterSchema = z.object({
  dish_query: z.string().trim().min(1).max(100).optional(),
  cuisine: z.string().trim().min(1).max(100).optional(),
  max_price: z.number().finite().min(0).max(100000).optional(),
  min_spice: z.number().int().min(0).max(5).optional(),
  veg: z.boolean().optional(),
});

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function toMillis(value: Date | string): number {
  return value instanceof Date ? value.getTime() : Date.parse(String(value));
}

function getNow(options?: ServiceOptions): Date {
  return options?.now ?? new Date();
}

function isLinkTokenFormatValid(token: string): boolean {
  return typeof token === 'string' && token.length >= 20 && token.length <= 200 && /^[A-Za-z0-9_-]+$/.test(token);
}

async function invalidateOwnerPreviews(db: DbPool | DbClient, ownerUserId: string, now: Date): Promise<void> {
  await db.query('DELETE FROM chat_pending_confirmations WHERE user_id = $1', [ownerUserId]);
  await db.query(
    `UPDATE order_confirmations
    SET expires_at = $1
    WHERE user_id = $2 AND used_at IS NULL AND expires_at > $1`,
    [now, ownerUserId],
  );
}

async function findActiveLinkByRawToken(
  db: DbPool | DbClient,
  rawToken: string,
  now: Date,
): Promise<ShareLinkRecord> {
  if (!isLinkTokenFormatValid(rawToken)) {
    throw new OrderServiceError('SHARE_LINK_INVALID', 'This group order link is invalid.', 404);
  }
  const tokenHash = hashToken(rawToken);
  const result = await db.query<ShareLinkRecord>(
    `SELECT id, owner_user_id, token_hash, expires_at, revoked_at, created_at
    FROM group_share_links
    WHERE token_hash = $1`,
    [tokenHash],
  );
  const link = result.rows[0];
  if (!link) {
    throw new OrderServiceError('SHARE_LINK_INVALID', 'This group order link is invalid.', 404);
  }
  if (link.revoked_at !== null && link.revoked_at !== undefined) {
    throw new OrderServiceError(
      'SHARE_LINK_REVOKED',
      'This group order link has been revoked by the host.',
      410,
    );
  }
  if (toMillis(link.expires_at) <= now.getTime()) {
    throw new OrderServiceError(
      'SHARE_LINK_EXPIRED',
      'This group order link has expired.',
      410,
    );
  }
  return link;
}

async function requireGuestSessionForLink(
  pool: DbPool,
  rawShareToken: string,
  rawGuestToken: string | null | undefined,
  options?: ServiceOptions,
): Promise<{
  link: ShareLinkRecord;
  session: GuestSessionRecord;
  guest: GuestProfileView;
}> {
  const now = getNow(options);
  const link = await findActiveLinkByRawToken(pool, rawShareToken, now);

  if (!rawGuestToken || !isLinkTokenFormatValid(rawGuestToken)) {
    throw new OrderServiceError('GUEST_AUTH_REQUIRED', 'Please join the group order first.', 401);
  }
  const guestHash = hashToken(rawGuestToken);
  const sessionResult = await pool.query<GuestSessionRecord>(
    `SELECT id, share_link_id, owner_user_id, member_id, token_hash, created_at
    FROM group_guest_sessions
    WHERE token_hash = $1`,
    [guestHash],
  );
  const session = sessionResult.rows[0];
  if (!session || session.share_link_id !== link.id || session.owner_user_id !== link.owner_user_id) {
    throw new OrderServiceError(
      'GUEST_SESSION_INVALID',
      'Guest session is invalid for this share link.',
      401,
    );
  }

  const groupState = await getGroupOrderState(pool, link.owner_user_id);
  const member = groupState.members.find((m) => m.id === session.member_id);
  if (!member) {
    throw new OrderServiceError(
      'GUEST_REMOVED',
      'You are no longer a member of this group order.',
      403,
    );
  }

  return {
    link,
    session,
    guest: {
      id: member.id,
      name: member.name,
      diet: member.diet,
      allergens: [...member.allergens],
    },
  };
}

async function fetchOwnerCity(pool: DbPool, ownerUserId: string): Promise<string> {
  const result = await pool.query<{ city: string }>(
    `SELECT city FROM profiles WHERE user_id = $1`,
    [ownerUserId],
  );
  const row = result.rows[0];
  if (!row) {
    throw new OrderServiceError('SHARE_LINK_INVALID', 'This group order link is unavailable.', 404);
  }
  return row.city;
}

async function fetchContributions(
  db: DbPool | DbClient,
  ownerUserId: string,
): Promise<ContributionRecord[]> {
  const result = await db.query<ContributionRecord>(
    `SELECT owner_user_id, dish_id, contributor_id, contributor_name, quantity
    FROM group_cart_contributions
    WHERE owner_user_id = $1`,
    [ownerUserId],
  );
  return result.rows;
}

function buildGuestCartView(
  cart: CartView,
  contributions: ContributionRecord[],
  guestMemberId: string,
): GuestCartView {
  const byDish = new Map<string, ContributionRecord[]>();
  for (const row of contributions) {
    const list = byDish.get(row.dish_id);
    if (list) list.push(row);
    else byDish.set(row.dish_id, [row]);
  }

  const items: GuestCartItemView[] = cart.items.map((item) => {
    const dishContribs = byDish.get(item.dish_id) ?? [];
    const ownQty = dishContribs
      .filter((c) => c.contributor_id === guestMemberId)
      .reduce((sum, c) => sum + c.quantity, 0);
    const attributedQty = dishContribs.reduce((sum, c) => sum + c.quantity, 0);
    const contributors: GuestCartContributor[] = dishContribs.map((c) => ({
      name: c.contributor_name,
      quantity: c.quantity,
      is_you: c.contributor_id === guestMemberId,
    }));
    const unattributedOwnerQty = item.quantity - attributedQty;
    if (unattributedOwnerQty > 0) {
      contributors.unshift({
        name: 'Host',
        quantity: unattributedOwnerQty,
        is_you: false,
      });
    }

    return {
      dish_id: item.dish_id,
      name: item.name,
      quantity: item.quantity,
      unit_price: item.unit_price,
      line_total: item.line_total,
      own_quantity: ownQty,
      can_remove: ownQty > 0,
      contributors,
    };
  });

  return {
    restaurant_id: cart.restaurant_id,
    restaurant_name: cart.restaurant_name,
    items,
    item_count: cart.item_count,
    total: cart.total,
  };
}

export async function getOwnerShareLink(
  pool: DbPool,
  ownerUserId: string,
  options?: ServiceOptions,
): Promise<OwnerShareLinkView> {
  const now = getNow(options);
  const result = await pool.query<ShareLinkRecord>(
    `SELECT id, owner_user_id, token_hash, expires_at, revoked_at, created_at
    FROM group_share_links
    WHERE owner_user_id = $1 AND revoked_at IS NULL AND expires_at > $2
    ORDER BY created_at DESC
    LIMIT 1`,
    [ownerUserId, now],
  );
  const link = result.rows[0];
  if (!link) {
    return { active: false, link: null };
  }

  const guestsResult = await pool.query<{ id: string }>(
    `SELECT id FROM group_guest_sessions WHERE share_link_id = $1`,
    [link.id],
  );

  return {
    active: true,
    link: {
      id: link.id,
      expires_at: toIso(link.expires_at),
      created_at: toIso(link.created_at),
      guest_count: guestsResult.rows.length,
    },
  };
}

export async function createOwnerShareLink(
  pool: DbPool,
  ownerUserId: string,
  options?: ServiceOptions,
): Promise<CreatedShareLinkView> {
  const now = getNow(options);
  const expiresAt = new Date(now.getTime() + SHARE_LINK_TTL_MS);
  const rawToken = generateOpaqueToken();
  const tokenHash = hashToken(rawToken);
  const linkId = generateId();

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [ownerUserId]);

    // Enforce at most one active link per owner.
    const oldLinks = await client.query<{ id: string }>(
      `SELECT id FROM group_share_links WHERE owner_user_id = $1 AND revoked_at IS NULL`,
      [ownerUserId],
    );
    await client.query(
      `UPDATE group_share_links SET revoked_at = $1 WHERE owner_user_id = $2 AND revoked_at IS NULL`,
      [now, ownerUserId],
    );
    for (const old of oldLinks.rows) {
      await client.query(`DELETE FROM group_guest_sessions WHERE share_link_id = $1`, [old.id]);
    }

    await client.query(
      `INSERT INTO group_share_links (id, owner_user_id, token_hash, expires_at, revoked_at, created_at)
      VALUES ($1, $2, $3, $4, NULL, $5)`,
      [linkId, ownerUserId, tokenHash, expiresAt, now],
    );

    await client.query('COMMIT');
    return {
      id: linkId,
      token: rawToken,
      path: `/join/${rawToken}`,
      expires_at: expiresAt.toISOString(),
      created_at: now.toISOString(),
      guest_count: 0,
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function revokeOwnerShareLink(
  pool: DbPool,
  ownerUserId: string,
  options?: ServiceOptions,
): Promise<{ revoked: boolean }> {
  const now = getNow(options);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [ownerUserId]);

    const active = await client.query<{ id: string }>(
      `SELECT id FROM group_share_links WHERE owner_user_id = $1 AND revoked_at IS NULL`,
      [ownerUserId],
    );
    if (active.rows.length === 0) {
      await client.query('COMMIT');
      return { revoked: false };
    }

    await client.query(
      `UPDATE group_share_links SET revoked_at = $1 WHERE owner_user_id = $2 AND revoked_at IS NULL`,
      [now, ownerUserId],
    );
    for (const link of active.rows) {
      await client.query(`DELETE FROM group_guest_sessions WHERE share_link_id = $1`, [link.id]);
    }
    await client.query('COMMIT');
    return { revoked: true };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function getShareLinkInfoForGuest(
  pool: DbPool,
  rawShareToken: string,
  rawGuestToken: string | null | undefined,
  options?: ServiceOptions,
): Promise<GuestShareInfoView> {
  const now = getNow(options);
  const link = await findActiveLinkByRawToken(pool, rawShareToken, now);
  const city = await fetchOwnerCity(pool, link.owner_user_id);
  const groupState = await getGroupOrderState(pool, link.owner_user_id);

  let guest: GuestProfileView | null = null;
  if (rawGuestToken && isLinkTokenFormatValid(rawGuestToken)) {
    const guestHash = hashToken(rawGuestToken);
    const sessionRes = await pool.query<GuestSessionRecord>(
      `SELECT id, share_link_id, owner_user_id, member_id, token_hash, created_at
      FROM group_guest_sessions
      WHERE token_hash = $1`,
      [guestHash],
    );
    const session = sessionRes.rows[0];
    if (session && session.share_link_id === link.id && session.owner_user_id === link.owner_user_id) {
      const member = groupState.members.find((m) => m.id === session.member_id);
      if (member) {
        guest = {
          id: member.id,
          name: member.name,
          diet: member.diet,
          allergens: [...member.allergens],
        };
      }
    }
  }

  return {
    valid: true,
    expires_at: toIso(link.expires_at),
    city,
    member_count: groupState.members.length,
    max_members: MAX_GROUP_MEMBERS,
    joined: guest !== null,
    guest,
  };
}

export async function joinGroupViaShareLink(
  pool: DbPool,
  rawShareToken: string,
  rawInput: unknown,
  options?: ServiceOptions,
): Promise<{
  guest_token: string;
  guest: GuestProfileView;
  expires_at: string;
  city: string;
  people_count: number;
}> {
  const now = getNow(options);
  const link = await findActiveLinkByRawToken(pool, rawShareToken, now);
  const city = await fetchOwnerCity(pool, link.owner_user_id);

  // Use existing group-member logic (validates name/diet/allergens & enforces max 5).
  const before = await getGroupOrderState(pool, link.owner_user_id);
  const beforeIds = new Set(before.members.map((m) => m.id));
  const afterAdd = await addGroupMember(pool, link.owner_user_id, rawInput);
  const createdMember = afterAdd.members.find((m) => !beforeIds.has(m.id));
  if (!createdMember) {
    throw new OrderServiceError('JOIN_FAILED', 'Unable to join the group order.', 500);
  }

  // Turn group order mode on using existing setting logic.
  const enabledState = await setGroupOrderEnabled(pool, link.owner_user_id, { enabled: true });

  // Group changed: invalidate any existing preview/confirmation for the owner.
  await invalidateOwnerPreviews(pool, link.owner_user_id, now);

  const guestToken = generateOpaqueToken();
  const guestTokenHash = hashToken(guestToken);
  await pool.query(
    `INSERT INTO group_guest_sessions (id, share_link_id, owner_user_id, member_id, token_hash, created_at)
    VALUES ($1, $2, $3, $4, $5, $6)`,
    [generateId(), link.id, link.owner_user_id, createdMember.id, guestTokenHash, now],
  );

  return {
    guest_token: guestToken,
    guest: {
      id: createdMember.id,
      name: createdMember.name,
      diet: createdMember.diet,
      allergens: [...createdMember.allergens],
    },
    expires_at: toIso(link.expires_at),
    city,
    people_count: enabledState.people_count,
  };
}

export async function getMenuForGuest(
  pool: DbPool,
  rawShareToken: string,
  rawGuestToken: string | null | undefined,
  rawFilters: unknown,
  options?: ServiceOptions,
): Promise<GuestMenuView> {
  const { link } = await requireGuestSessionForLink(pool, rawShareToken, rawGuestToken, options);
  const parsed = guestMenuFilterSchema.safeParse(rawFilters ?? {});
  if (!parsed.success) {
    throw new OrderServiceError(
      'INVALID_INPUT',
      parsed.error.issues.map((i) => i.message).join('; '),
      400,
    );
  }

  const searchResult = await searchRestaurantsForUser(
    pool,
    link.owner_user_id,
    parsed.data,
    options,
  );

  // Strip owner PII and any other people's allergy details — return only safe dishes.
  return {
    city: searchResult.city,
    restaurants: searchResult.restaurants.map((rest) => ({
      id: rest.id,
      name: rest.name,
      cuisine: rest.cuisine,
      rating: rest.rating,
      eta_minutes: rest.eta_minutes,
      accepting_orders: rest.accepting_orders,
      safe_dishes: rest.safe_dishes.map((dish) => ({
        id: dish.id,
        name: dish.name,
        veg_type: dish.veg_type,
        jain_friendly: dish.jain_friendly,
        spice_level: dish.spice_level,
        price: dish.price,
        eta_minutes: dish.eta_minutes,
        rating: dish.rating,
      })),
    })),
  };
}

export async function getCartForGuest(
  pool: DbPool,
  rawShareToken: string,
  rawGuestToken: string | null | undefined,
  options?: ServiceOptions,
): Promise<GuestCartView> {
  const { link, guest } = await requireGuestSessionForLink(
    pool,
    rawShareToken,
    rawGuestToken,
    options,
  );
  const cart = await viewCart(pool, link.owner_user_id);
  const contributions = cart.items.length > 0 ? await fetchContributions(pool, link.owner_user_id) : [];
  return buildGuestCartView(cart, contributions, guest.id);
}

export async function addCartItemForGuest(
  pool: DbPool,
  rawShareToken: string,
  rawGuestToken: string | null | undefined,
  rawInput: unknown,
  options?: ServiceOptions,
): Promise<GuestCartView> {
  const now = getNow(options);
  const { link, guest } = await requireGuestSessionForLink(
    pool,
    rawShareToken,
    rawGuestToken,
    options,
  );
  const parsed = guestAddItemSchema.safeParse(rawInput ?? {});
  if (!parsed.success) {
    throw new OrderServiceError(
      'INVALID_INPUT',
      parsed.error.issues.map((i) => i.message).join('; '),
      400,
    );
  }
  const { dish_id: dishId, quantity } = parsed.data;

  // Enforce all existing safety rules via addToCart (diet, allergens, city, open hours, single restaurant).
  const updatedCart = await addToCart(
    pool,
    link.owner_user_id,
    { dish_id: dishId, quantity, mode: 'add' },
    options,
  );

  // Record guest contribution (incrementing if they already added this dish).
  await pool.query(
    `INSERT INTO group_cart_contributions (owner_user_id, dish_id, contributor_id, contributor_name, quantity, updated_at)
    VALUES ($1, $2, $3, $4, $5, $6)
    ON CONFLICT (owner_user_id, dish_id, contributor_id)
    DO UPDATE SET
      quantity = group_cart_contributions.quantity + EXCLUDED.quantity,
      contributor_name = EXCLUDED.contributor_name,
      updated_at = EXCLUDED.updated_at`,
    [link.owner_user_id, dishId, guest.id, guest.name, quantity, now],
  );

  // Cart changed: invalidate any existing preview/confirmation for the owner.
  await invalidateOwnerPreviews(pool, link.owner_user_id, now);

  const contributions = await fetchContributions(pool, link.owner_user_id);
  return buildGuestCartView(updatedCart, contributions, guest.id);
}

export async function removeCartItemForGuest(
  pool: DbPool,
  rawShareToken: string,
  rawGuestToken: string | null | undefined,
  dishId: string,
  options?: ServiceOptions,
): Promise<GuestCartView> {
  const now = getNow(options);
  const { link, guest } = await requireGuestSessionForLink(
    pool,
    rawShareToken,
    rawGuestToken,
    options,
  );
  const trimmedDishId = typeof dishId === 'string' ? dishId.trim() : '';
  if (!trimmedDishId) {
    throw new OrderServiceError('INVALID_INPUT', 'A valid dish_id is required.', 400);
  }

  const contributions = await fetchContributions(pool, link.owner_user_id);
  const ownContrib = contributions.find(
    (c) => c.dish_id === trimmedDishId && c.contributor_id === guest.id,
  );
  if (!ownContrib || ownContrib.quantity <= 0) {
    throw new OrderServiceError(
      'NOT_YOUR_ITEM',
      'You can only remove items that you added.',
      403,
    );
  }

  const currentCart = await viewCart(pool, link.owner_user_id);
  const cartItem = currentCart.items.find((item) => item.dish_id === trimmedDishId);
  const nextQty = Math.max(0, (cartItem?.quantity ?? 0) - ownContrib.quantity);

  const updatedCart = await addToCart(
    pool,
    link.owner_user_id,
    { dish_id: trimmedDishId, quantity: nextQty, mode: 'set' },
    options,
  );

  await pool.query(
    `DELETE FROM group_cart_contributions
    WHERE owner_user_id = $1 AND dish_id = $2 AND contributor_id = $3`,
    [link.owner_user_id, trimmedDishId, guest.id],
  );

  // Cart changed: invalidate any existing preview/confirmation for the owner.
  await invalidateOwnerPreviews(pool, link.owner_user_id, now);

  const remainingContribs = await fetchContributions(pool, link.owner_user_id);
  return buildGuestCartView(updatedCart, remainingContribs, guest.id);
}

export async function enrichOwnerCartWithContributors(
  pool: DbPool,
  ownerUserId: string,
  cart: CartView,
): Promise<EnrichedOwnerCartView> {
  if (cart.items.length === 0) {
    return cart;
  }
  const contributions = await fetchContributions(pool, ownerUserId);
  if (contributions.length === 0) {
    return cart;
  }

  const byDish = new Map<string, ContributionRecord[]>();
  for (const row of contributions) {
    const list = byDish.get(row.dish_id);
    if (list) list.push(row);
    else byDish.set(row.dish_id, [row]);
  }

  const items: EnrichedOwnerCartItem[] = cart.items.map((item) => {
    const dishContribs = byDish.get(item.dish_id) ?? [];
    if (dishContribs.length === 0) {
      return item;
    }
    const attributedQty = dishContribs.reduce((sum, c) => sum + c.quantity, 0);
    const contributors: OwnerCartContributor[] = dishContribs.map((c) => ({
      name: c.contributor_name,
      quantity: c.quantity,
      is_owner: c.contributor_id === OWNER_CONTRIBUTOR_ID,
    }));
    const unattributedOwnerQty = item.quantity - attributedQty;
    if (unattributedOwnerQty > 0) {
      contributors.unshift({
        name: 'You',
        quantity: unattributedOwnerQty,
        is_owner: true,
      });
    }
    return {
      ...item,
      contributors,
    };
  });

  return {
    ...cart,
    items,
  };
}

export async function clearOwnerContributions(
  pool: DbPool,
  ownerUserId: string,
  dishId?: string,
): Promise<void> {
  if (dishId !== undefined) {
    await pool.query(
      `DELETE FROM group_cart_contributions WHERE owner_user_id = $1 AND dish_id = $2`,
      [ownerUserId, dishId],
    );
    return;
  }
  await pool.query(`DELETE FROM group_cart_contributions WHERE owner_user_id = $1`, [
    ownerUserId,
  ]);
}

export async function pruneOwnerContributions(
  pool: DbPool,
  ownerUserId: string,
  activeDishIds: string[],
): Promise<void> {
  if (activeDishIds.length === 0) {
    await clearOwnerContributions(pool, ownerUserId);
    return;
  }
  await pool.query(
    `DELETE FROM group_cart_contributions WHERE owner_user_id = $1 AND NOT (dish_id = ANY($2))`,
    [ownerUserId, activeDishIds],
  );
}

