import { z } from 'zod';

export const ALLOWED_CITIES = [
  'Bengaluru',
  'Mumbai',
  'Delhi',
  'Hyderabad',
  'Pune',
  'Chennai',
] as const;

export const ALLOWED_DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'] as const;

export const ALLOWED_ALLERGENS = [
  'dairy',
  'gluten',
  'soy',
  'peanut',
  'tree_nut',
  'egg',
  'shellfish',
] as const;

export type AllowedCity = (typeof ALLOWED_CITIES)[number];
export type AllowedDiet = (typeof ALLOWED_DIETS)[number];
export type AllowedAllergen = (typeof ALLOWED_ALLERGENS)[number];

const CITY_LOOKUP = new Map<string, AllowedCity>([
  ['bengaluru', 'Bengaluru'],
  ['bangalore', 'Bengaluru'],
  ['mumbai', 'Mumbai'],
  ['delhi', 'Delhi'],
  ['hyderabad', 'Hyderabad'],
  ['pune', 'Pune'],
  ['chennai', 'Chennai'],
]);

const DIET_LOOKUP = new Map<string, AllowedDiet>([
  ['veg', 'veg'],
  ['jain', 'jain'],
  ['eggetarian', 'eggetarian'],
  ['nonveg', 'nonveg'],
]);

const ALLERGEN_ALIASES = new Map<string, readonly AllowedAllergen[]>([
  ['dairy', ['dairy']],
  ['gluten', ['gluten']],
  ['soy', ['soy']],
  ['peanut', ['peanut']],
  ['peanuts', ['peanut']],
  ['tree_nut', ['tree_nut']],
  ['tree nut', ['tree_nut']],
  ['tree_nuts', ['tree_nut']],
  ['tree nuts', ['tree_nut']],
  ['nut', ['peanut', 'tree_nut']],
  ['nuts', ['peanut', 'tree_nut']],
  ['egg', ['egg']],
  ['shellfish', ['shellfish']],
]);

export function normalizeCity(value: unknown): AllowedCity | null {
  if (typeof value !== 'string') {
    return null;
  }
  return CITY_LOOKUP.get(value.trim().toLowerCase()) ?? null;
}

export function normalizeDiet(value: unknown): AllowedDiet | null {
  if (typeof value !== 'string') {
    return null;
  }
  return DIET_LOOKUP.get(value.trim().toLowerCase()) ?? null;
}

export function normalizeAllergens(
  value: unknown,
): { ok: true; value: AllowedAllergen[] } | { ok: false; invalid: string[] } {
  if (!Array.isArray(value)) {
    return { ok: false, invalid: ['(expected array)'] };
  }

  const normalized: AllowedAllergen[] = [];
  const seen = new Set<AllowedAllergen>();
  const invalid: string[] = [];

  for (const item of value) {
    if (typeof item !== 'string') {
      invalid.push(String(item));
      continue;
    }
    const key = item.trim().toLowerCase();
    const mapped = ALLERGEN_ALIASES.get(key);
    if (!mapped) {
      invalid.push(item);
      continue;
    }
    for (const allergen of mapped) {
      if (!seen.has(allergen)) {
        seen.add(allergen);
        normalized.push(allergen);
      }
    }
  }

  if (invalid.length > 0) {
    return { ok: false, invalid };
  }
  return { ok: true, value: normalized };
}

export const citySchema = z.string().transform((raw, ctx) => {
  const normalized = normalizeCity(raw);
  if (!normalized) {
    ctx.addIssue({
      code: 'custom',
      message: `Unknown city "${raw}". Allowed: ${ALLOWED_CITIES.join(', ')}`,
    });
    return z.NEVER;
  }
  return normalized;
});

export const dietSchema = z.string().transform((raw, ctx) => {
  const normalized = normalizeDiet(raw);
  if (!normalized) {
    ctx.addIssue({
      code: 'custom',
      message: `Unknown diet "${raw}". Allowed: ${ALLOWED_DIETS.join(', ')}`,
    });
    return z.NEVER;
  }
  return normalized;
});

export const allergensSchema = z.array(z.string()).transform((raw, ctx) => {
  const result = normalizeAllergens(raw);
  if (!result.ok) {
    ctx.addIssue({
      code: 'custom',
      message: `Unknown allergen(s): ${result.invalid.join(', ')}. Allowed: ${ALLOWED_ALLERGENS.join(', ')}`,
    });
    return z.NEVER;
  }
  return result.value;
});

export const budgetSchema = z.number().int().min(0).max(100000);

const optionalCoordinate = (min: number, max: number) =>
  z.number().finite().min(min).max(max).nullable().optional();

export const profileInputSchema = z
  .object({
    city: citySchema,
    address: z.string().trim().max(500).default(''),
    lat: optionalCoordinate(-90, 90),
    lng: optionalCoordinate(-180, 180),
    diet: dietSchema,
    allergens: allergensSchema.default([]),
    budget: budgetSchema.default(500),
  })
  .refine(
    (data) => {
      const hasLat = data.lat !== undefined && data.lat !== null;
      const hasLng = data.lng !== undefined && data.lng !== null;
      return hasLat === hasLng;
    },
    {
      message: 'Both lat and lng must be provided together.',
      path: ['lat'],
    },
  );

export const evalTokenInputSchema = z.object({
  diet: dietSchema,
  allergens: allergensSchema.default([]),
  city: citySchema,
  budget: budgetSchema.default(500),
});

export const signupInputSchema = z.object({
  email: z.string().trim().email().max(254).transform((v) => v.toLowerCase()),
  password: z.string().min(8).max(128),
  city: citySchema.optional(),
  address: z.string().trim().max(500).optional(),
  diet: dietSchema.optional(),
  allergens: allergensSchema.optional(),
  budget: budgetSchema.optional(),
});

export const loginInputSchema = z.object({
  email: z.string().trim().email().max(254).transform((v) => v.toLowerCase()),
  password: z.string().min(1).max(128),
});

export const createTokenInputSchema = z.object({
  name: z.string().trim().min(1).max(100).default('MCP Token'),
});
