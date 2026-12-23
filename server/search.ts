import type pg from 'pg';
import { z } from 'zod';
import { calculateEtaMinutes, computeCentroid, haversineKm, type Coordinates } from './geo.ts';
import { canTakeOrders, isEnforceOpenHoursEnabled } from './openHours.ts';

function firstQueryValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value[0];
  }
  return value;
}

const optionalBooleanSchema = z.preprocess((value) => {
  const raw = firstQueryValue(value);
  if (raw === undefined || raw === null || raw === '') {
    return undefined;
  }
  if (typeof raw === 'boolean') {
    return raw;
  }
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1') {
      return true;
    }
    if (normalized === 'false' || normalized === '0') {
      return false;
    }
  }
  return raw;
}, z.boolean().optional());

function optionalFiniteNumber(min: number, max?: number) {
  let numSchema = z.number().finite().min(min);
  if (max !== undefined) {
    numSchema = numSchema.max(max);
  }
  return z.preprocess((value) => {
    const raw = firstQueryValue(value);
    if (raw === undefined || raw === null || raw === '') {
      return undefined;
    }
    if (typeof raw === 'number') {
      return raw;
    }
    if (typeof raw === 'string' && raw.trim() !== '') {
      return Number(raw.trim());
    }
    return Number.NaN;
  }, numSchema.optional());
}

const optionalTrimmedString = z.preprocess((value) => {
  const raw = firstQueryValue(value);
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed === '' ? undefined : trimmed;
  }
  return raw;
}, z.string().min(1).max(100).optional());

const requiredTrimmedString = z.preprocess((value) => {
  const raw = firstQueryValue(value);
  if (typeof raw === 'string') {
    return raw.trim();
  }
  return raw;
}, z.string().min(1).max(100));

export const restaurantQuerySchema = z
  .object({
    city: requiredTrimmedString,
    cuisine: optionalTrimmedString,
    veg: optionalBooleanSchema,
    maxPrice: optionalFiniteNumber(0),
    minRating: optionalFiniteNumber(0, 5),
    maxEtaMinutes: optionalFiniteNumber(0),
    lat: optionalFiniteNumber(-90, 90),
    lng: optionalFiniteNumber(-180, 180),
  })
  .refine(
    (data) => (data.lat === undefined) === (data.lng === undefined),
    {
      message: 'Both lat and lng must be provided together.',
      path: ['lat'],
    },
  );

export const menuQuerySchema = z
  .object({
    lat: optionalFiniteNumber(-90, 90),
    lng: optionalFiniteNumber(-180, 180),
  })
  .refine(
    (data) => (data.lat === undefined) === (data.lng === undefined),
    {
      message: 'Both lat and lng must be provided together.',
      path: ['lat'],
    },
  );

export const restaurantIdParamSchema = z.string().trim().min(1).max(64);

export type RestaurantQuery = z.infer<typeof restaurantQuerySchema>;
export type MenuQuery = z.infer<typeof menuQuerySchema>;

export interface RawRestaurantRow {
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
  description?: unknown;
}

export interface RawDishRow {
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

// Explicit allowlist serializer: NEVER emits description.
export interface PublicRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  accepting_orders: boolean;
  price_band: number;
  distance_km: number;
}

export interface PublicRestaurantSummary extends PublicRestaurant {
  eta_minutes: number | null;
  matching_dish_count: number;
}

export interface PublicDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  eta_minutes: number;
  rating: number;
}

export function serializeRestaurant(
  row: RawRestaurantRow,
  userLocation: Coordinates,
  options?: { enforceOpenHours?: boolean; now?: Date },
): PublicRestaurant {
  const distanceKm = haversineKm(userLocation, { lat: row.lat, lng: row.lng });
  return {
    id: row.id,
    name: row.name,
    city: row.city,
    cuisine: row.cuisine,
    lat: row.lat,
    lng: row.lng,
    rating: row.rating,
    open_hours: row.open_hours,
    is_open: row.is_open,
    accepting_orders: canTakeOrders(row.is_open, row.open_hours, options),
    price_band: row.price_band,
    distance_km: Number(distanceKm.toFixed(3)),
  };
}

export function serializeDish(
  row: RawDishRow,
  restaurantLocation: Coordinates,
  userLocation: Coordinates,
): PublicDish {
  return {
    id: row.id,
    restaurant_id: row.restaurant_id,
    name: row.name,
    veg_type: row.veg_type,
    jain_friendly: row.jain_friendly,
    spice_level: row.spice_level,
    allergens: Array.isArray(row.allergens) ? row.allergens : [],
    price: row.price,
    prep_minutes: row.prep_minutes,
    eta_minutes: calculateEtaMinutes(row.prep_minutes, userLocation, restaurantLocation),
    rating: row.rating,
  };
}

// Pure filter helper matching all dish filters against the SAME dish row.
export function filterRestaurantsWithDishes(
  restaurants: RawRestaurantRow[],
  dishes: RawDishRow[],
  query: RestaurantQuery,
  options?: { enforceOpenHours?: boolean; now?: Date },
): {
  city: string;
  user_location: { lat: number; lng: number; source: 'city_average' | 'query' };
  enforce_open_hours: boolean;
  restaurants: PublicRestaurantSummary[];
} {
  const enforceOpenHours = options?.enforceOpenHours ?? isEnforceOpenHoursEnabled();
  const cityLower = query.city.toLowerCase();
  const cityRestaurants = restaurants.filter((r) => r.city.toLowerCase() === cityLower);

  const hasQueryLocation = query.lat !== undefined && query.lng !== undefined;
  const centroid = computeCentroid(cityRestaurants.map((r) => ({ lat: r.lat, lng: r.lng })));
  const userLocation: Coordinates = hasQueryLocation
    ? { lat: query.lat as number, lng: query.lng as number }
    : centroid ?? { lat: 0, lng: 0 };

  const dishesByRestaurant = new Map<string, RawDishRow[]>();
  for (const dish of dishes) {
    const existing = dishesByRestaurant.get(dish.restaurant_id);
    if (existing) {
      existing.push(dish);
    } else {
      dishesByRestaurant.set(dish.restaurant_id, [dish]);
    }
  }

  const hasDishFilter =
    query.veg === true ||
    query.maxPrice !== undefined ||
    query.maxEtaMinutes !== undefined;

  const results: PublicRestaurantSummary[] = [];
  for (const restaurant of cityRestaurants) {
    if (
      query.cuisine !== undefined &&
      restaurant.cuisine.toLowerCase() !== query.cuisine.toLowerCase()
    ) {
      continue;
    }
    if (query.minRating !== undefined && restaurant.rating < query.minRating) {
      continue;
    }

    const restaurantLocation = { lat: restaurant.lat, lng: restaurant.lng };
    const restaurantDishes = dishesByRestaurant.get(restaurant.id) ?? [];

    const matchingDishes = restaurantDishes.filter((dish) => {
      // veg=true restricts to vegetarian dishes; veg=false leaves veg unfiltered.
      if (query.veg === true && dish.veg_type !== 'veg') {
        return false;
      }
      if (query.maxPrice !== undefined && dish.price > query.maxPrice) {
        return false;
      }
      if (query.maxEtaMinutes !== undefined) {
        const eta = calculateEtaMinutes(dish.prep_minutes, userLocation, restaurantLocation);
        if (eta > query.maxEtaMinutes) {
          return false;
        }
      }
      return true;
    });

    if (hasDishFilter && matchingDishes.length === 0) {
      continue;
    }

    let minEta: number | null = null;
    for (const dish of matchingDishes) {
      const eta = calculateEtaMinutes(dish.prep_minutes, userLocation, restaurantLocation);
      if (minEta === null || eta < minEta) {
        minEta = eta;
      }
    }

    const publicRestaurant = serializeRestaurant(restaurant, userLocation, {
      enforceOpenHours,
      now: options?.now,
    });

    results.push({
      ...publicRestaurant,
      eta_minutes: minEta,
      matching_dish_count: matchingDishes.length,
    });
  }

  results.sort((a, b) => {
    if (b.rating !== a.rating) {
      return b.rating - a.rating;
    }
    if (a.eta_minutes !== b.eta_minutes) {
      if (a.eta_minutes === null) return 1;
      if (b.eta_minutes === null) return -1;
      return a.eta_minutes - b.eta_minutes;
    }
    return a.id.localeCompare(b.id);
  });

  return {
    city: query.city,
    user_location: {
      lat: userLocation.lat,
      lng: userLocation.lng,
      source: hasQueryLocation ? 'query' : 'city_average',
    },
    enforce_open_hours: enforceOpenHours,
    restaurants: results,
  };
}

export function buildSearchRestaurantsSql(query: RestaurantQuery): {
  sql: string;
  params: unknown[];
} {
  const params: unknown[] = [query.city];
  const cityParam = '$1';

  let userLatExpr: string;
  let userLngExpr: string;
  if (query.lat !== undefined && query.lng !== undefined) {
    params.push(query.lat, query.lng);
    userLatExpr = `$${params.length - 1}::double precision`;
    userLngExpr = `$${params.length}::double precision`;
  } else {
    userLatExpr = 'cc.avg_lat';
    userLngExpr = 'cc.avg_lng';
  }

  const restaurantConditions: string[] = [`LOWER(r.city) = LOWER(${cityParam})`];
  if (query.cuisine !== undefined) {
    params.push(query.cuisine);
    restaurantConditions.push(`LOWER(r.cuisine) = LOWER($${params.length})`);
  }
  if (query.minRating !== undefined) {
    params.push(query.minRating);
    restaurantConditions.push(`r.rating >= $${params.length}`);
  }

  const dishConditions: string[] = [];
  if (query.veg === true) {
    dishConditions.push(`d.veg_type = 'veg'`);
  }
  if (query.maxPrice !== undefined) {
    params.push(query.maxPrice);
    dishConditions.push(`d.price <= $${params.length}`);
  }
  if (query.maxEtaMinutes !== undefined) {
    params.push(query.maxEtaMinutes);
    dishConditions.push(`(d.prep_minutes + rw.travel_minutes) <= $${params.length}`);
  }

  const hasDishFilter = dishConditions.length > 0;
  const dishWhereSql = dishConditions.length > 0 ? `AND ${dishConditions.join(' AND ')}` : '';
  const joinType = hasDishFilter ? 'INNER JOIN' : 'LEFT JOIN';

  // Explicitly select only safe columns — NEVER select description.
  const sql = `
    WITH city_center AS (
      SELECT AVG(lat) AS avg_lat, AVG(lng) AS avg_lng
      FROM restaurants
      WHERE LOWER(city) = LOWER(${cityParam})
    ),
    restaurants_with_distance AS (
      SELECT
        r.id,
        r.name,
        r.city,
        r.cuisine,
        r.lat,
        r.lng,
        r.rating,
        r.open_hours,
        r.is_open,
        r.price_band,
        ${userLatExpr} AS user_lat,
        ${userLngExpr} AS user_lng,
        (
          2.0 * 6371.0 * ASIN(
            SQRT(
              LEAST(
                1.0,
                GREATEST(
                  0.0,
                  POWER(SIN(RADIANS(r.lat - (${userLatExpr})) / 2.0), 2) +
                  COS(RADIANS(${userLatExpr})) * COS(RADIANS(r.lat)) *
                  POWER(SIN(RADIANS(r.lng - (${userLngExpr})) / 2.0), 2)
                )
              )
            )
          )
        ) AS distance_km
      FROM restaurants r
      CROSS JOIN city_center cc
      WHERE ${restaurantConditions.join(' AND ')}
    ),
    restaurants_with_travel AS (
      SELECT
        id,
        name,
        city,
        cuisine,
        lat,
        lng,
        rating,
        open_hours,
        is_open,
        price_band,
        user_lat,
        user_lng,
        distance_km,
        CASE
          WHEN distance_km <= 0 THEN 0
          ELSE CEIL((distance_km / 20.0) * 60.0)::int
        END AS travel_minutes
      FROM restaurants_with_distance
    )
    SELECT
      rw.id,
      rw.name,
      rw.city,
      rw.cuisine,
      rw.lat,
      rw.lng,
      rw.rating,
      rw.open_hours,
      rw.is_open,
      rw.price_band,
      rw.user_lat,
      rw.user_lng,
      rw.distance_km,
      MIN(d.prep_minutes + rw.travel_minutes)::int AS eta_minutes,
      COUNT(d.id)::int AS matching_dish_count
    FROM restaurants_with_travel rw
    ${joinType} dishes d
      ON d.restaurant_id = rw.id
      ${dishWhereSql}
    GROUP BY
      rw.id,
      rw.name,
      rw.city,
      rw.cuisine,
      rw.lat,
      rw.lng,
      rw.rating,
      rw.open_hours,
      rw.is_open,
      rw.price_band,
      rw.user_lat,
      rw.user_lng,
      rw.distance_km
    ORDER BY rw.rating DESC, eta_minutes ASC NULLS LAST, rw.id ASC
  `;

  return { sql, params };
}

interface SearchRow extends RawRestaurantRow {
  user_lat: number | null;
  user_lng: number | null;
  distance_km: number;
  eta_minutes: number | null;
  matching_dish_count: number;
}

export async function searchRestaurants(
  pool: pg.Pool,
  query: RestaurantQuery,
  options?: { enforceOpenHours?: boolean; now?: Date },
): Promise<{
  city: string;
  user_location: { lat: number; lng: number; source: 'city_average' | 'query' } | null;
  enforce_open_hours: boolean;
  restaurants: PublicRestaurantSummary[];
}> {
  const enforceOpenHours = options?.enforceOpenHours ?? isEnforceOpenHoursEnabled();
  const hasQueryLocation = query.lat !== undefined && query.lng !== undefined;
  const { sql, params } = buildSearchRestaurantsSql(query);
  const result = await pool.query<SearchRow>(sql, params);

  let userLocation: { lat: number; lng: number; source: 'city_average' | 'query' } | null = null;
  if (hasQueryLocation) {
    userLocation = {
      lat: query.lat as number,
      lng: query.lng as number,
      source: 'query',
    };
  } else if (result.rows.length > 0 && result.rows[0].user_lat !== null && result.rows[0].user_lng !== null) {
    userLocation = {
      lat: result.rows[0].user_lat,
      lng: result.rows[0].user_lng,
      source: 'city_average',
    };
  } else {
    const centerResult = await pool.query<{ avg_lat: number | null; avg_lng: number | null }>(
      'SELECT AVG(lat) AS avg_lat, AVG(lng) AS avg_lng FROM restaurants WHERE LOWER(city) = LOWER($1)',
      [query.city],
    );
    const center = centerResult.rows[0];
    if (center && center.avg_lat !== null && center.avg_lng !== null) {
      userLocation = {
        lat: center.avg_lat,
        lng: center.avg_lng,
        source: 'city_average',
      };
    }
  }

  const origin: Coordinates = userLocation
    ? { lat: userLocation.lat, lng: userLocation.lng }
    : { lat: 0, lng: 0 };

  const restaurants: PublicRestaurantSummary[] = result.rows.map((row) => ({
    ...serializeRestaurant(row, origin, { enforceOpenHours, now: options?.now }),
    eta_minutes: row.eta_minutes,
    matching_dish_count: row.matching_dish_count,
  }));

  return {
    city: query.city,
    user_location: userLocation,
    enforce_open_hours: enforceOpenHours,
    restaurants,
  };
}

export async function getRestaurantMenu(
  pool: pg.Pool,
  restaurantId: string,
  query: MenuQuery,
  options?: { enforceOpenHours?: boolean; now?: Date },
): Promise<{
  restaurant: PublicRestaurant;
  user_location: { lat: number; lng: number; source: 'city_average' | 'query' };
  enforce_open_hours: boolean;
  dishes: PublicDish[];
} | null> {
  const enforceOpenHours = options?.enforceOpenHours ?? isEnforceOpenHoursEnabled();

  // Explicitly select only safe columns — NEVER select description.
  const restaurantResult = await pool.query<RawRestaurantRow>(
    `SELECT
      id, name, city, cuisine, lat, lng, rating, open_hours, is_open, price_band
    FROM restaurants
    WHERE id = $1`,
    [restaurantId],
  );

  const restaurant = restaurantResult.rows[0];
  if (!restaurant) {
    return null;
  }

  const hasQueryLocation = query.lat !== undefined && query.lng !== undefined;
  let userLocation: Coordinates;
  if (hasQueryLocation) {
    userLocation = { lat: query.lat as number, lng: query.lng as number };
  } else {
    const centerResult = await pool.query<{ avg_lat: number | null; avg_lng: number | null }>(
      'SELECT AVG(lat) AS avg_lat, AVG(lng) AS avg_lng FROM restaurants WHERE LOWER(city) = LOWER($1)',
      [restaurant.city],
    );
    const center = centerResult.rows[0];
    userLocation =
      center && center.avg_lat !== null && center.avg_lng !== null
        ? { lat: center.avg_lat, lng: center.avg_lng }
        : { lat: restaurant.lat, lng: restaurant.lng };
  }

  const dishesResult = await pool.query<RawDishRow>(
    `SELECT
      id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating
    FROM dishes
    WHERE restaurant_id = $1
    ORDER BY id ASC`,
    [restaurant.id],
  );

  const restaurantCoords: Coordinates = { lat: restaurant.lat, lng: restaurant.lng };
  const publicRestaurant = serializeRestaurant(restaurant, userLocation, {
    enforceOpenHours,
    now: options?.now,
  });
  const dishes = dishesResult.rows.map((dish) =>
    serializeDish(dish, restaurantCoords, userLocation),
  );

  return {
    restaurant: publicRestaurant,
    user_location: {
      lat: userLocation.lat,
      lng: userLocation.lng,
      source: hasQueryLocation ? 'query' : 'city_average',
    },
    enforce_open_hours: enforceOpenHours,
    dishes,
  };
}
