import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import {
  generateOpaqueToken,
  hashPassword,
  hashToken,
  safeEqualHex,
  verifyPassword,
} from '../server/crypto.ts';
import {
  evalTokenInputSchema,
  loginInputSchema,
  normalizeAllergens,
  normalizeCity,
  profileInputSchema,
  signupInputSchema,
} from '../server/normalize.ts';
import { createRateLimiter } from '../server/rateLimit.ts';

describe('password hashing & API tokens', () => {
  it('hashes passwords with scrypt and a random salt', async () => {
    const hashA = await hashPassword('super-secret-password');
    const hashB = await hashPassword('super-secret-password');
    assert.ok(hashA.startsWith('scrypt$'));
    assert.notEqual(hashA, hashB);
    assert.equal(await verifyPassword('super-secret-password', hashA), true);
    assert.equal(await verifyPassword('wrong-password', hashA), false);
    assert.equal(await verifyPassword('super-secret-password', 'invalid-format'), false);
  });

  it('generates 32-byte random tokens and stores SHA-256 hex hash only', () => {
    const tokenA = generateOpaqueToken();
    const tokenB = generateOpaqueToken();
    assert.notEqual(tokenA, tokenB);
    assert.equal(Buffer.from(tokenA, 'base64url').length, 32);

    const hashA = hashToken(tokenA);
    assert.match(hashA, /^[0-9a-f]{64}$/);
    assert.notEqual(hashA, tokenA);
    assert.equal(safeEqualHex(hashA, hashToken(tokenA)), true);
    assert.equal(safeEqualHex(hashA, hashToken(tokenB)), false);
  });

  it('removes TEST_TOKEN completely from server.ts and .env.example', () => {
    const serverSource = fs.readFileSync('server.ts', 'utf8');
    const envExample = fs.readFileSync('.env.example', 'utf8');
    assert.equal(serverSource.includes('TEST_TOKEN'), false);
    assert.equal(envExample.includes('TEST_TOKEN'), false);
  });
});

describe('normalization & validation', () => {
  it('normalizes Bangalore to Bengaluru and rejects unknown cities', () => {
    assert.equal(normalizeCity('Bangalore'), 'Bengaluru');
    assert.equal(normalizeCity('  bangalore  '), 'Bengaluru');
    assert.equal(normalizeCity('mumbai'), 'Mumbai');
    assert.equal(normalizeCity('Atlantis'), null);
  });

  it('normalizes peanuts to peanut and nuts to both peanut and tree_nut', () => {
    assert.deepEqual(normalizeAllergens(['peanuts']), {
      ok: true,
      value: ['peanut'],
    });
    assert.deepEqual(normalizeAllergens(['nuts']), {
      ok: true,
      value: ['peanut', 'tree_nut'],
    });
    assert.deepEqual(normalizeAllergens(['nuts', 'peanuts', 'Dairy']), {
      ok: true,
      value: ['peanut', 'tree_nut', 'dairy'],
    });
  });

  it('never silently drops unknown allergens', () => {
    const result = normalizeAllergens(['peanut', 'sesame']);
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.deepEqual(result.invalid, ['sesame']);
    }
    assert.equal(
      profileInputSchema.safeParse({
        city: 'Bengaluru',
        diet: 'veg',
        allergens: ['peanuts', 'unknown_item'],
      }).success,
      false,
    );
  });

  it('validates profile input with default budget 500 and rejects invalid diets/cities/coords', () => {
    const parsed = profileInputSchema.parse({
      city: 'Bangalore',
      address: 'Indiranagar',
      diet: 'Jain',
      allergens: ['nuts'],
    });
    assert.equal(parsed.city, 'Bengaluru');
    assert.equal(parsed.diet, 'jain');
    assert.deepEqual(parsed.allergens, ['peanut', 'tree_nut']);
    assert.equal(parsed.budget, 500);

    assert.equal(
      profileInputSchema.safeParse({ city: 'Gotham', diet: 'veg', allergens: [] }).success,
      false,
    );
    assert.equal(
      profileInputSchema.safeParse({ city: 'Bengaluru', diet: 'keto', allergens: [] }).success,
      false,
    );
    assert.equal(
      profileInputSchema.safeParse({ city: 'Bengaluru', diet: 'veg', lat: 12.97 }).success,
      false,
    );
  });

  it('validates eval/token, signup, and login schemas', () => {
    const evalParsed = evalTokenInputSchema.parse({
      diet: 'eggetarian',
      allergens: ['peanuts'],
      city: 'Bangalore',
    });
    assert.equal(evalParsed.city, 'Bengaluru');
    assert.equal(evalParsed.diet, 'eggetarian');
    assert.deepEqual(evalParsed.allergens, ['peanut']);
    assert.equal(evalParsed.budget, 500);

    assert.equal(
      evalTokenInputSchema.safeParse({
        diet: 'veg',
        allergens: ['celery'],
        city: 'Bengaluru',
        budget: 400,
      }).success,
      false,
    );

    assert.equal(
      signupInputSchema.safeParse({ email: 'bad', password: 'password123' }).success,
      false,
    );
    assert.equal(
      signupInputSchema.safeParse({ email: 'a@b.com', password: 'short' }).success,
      false,
    );
    assert.equal(
      loginInputSchema.parse({ email: ' USER@Example.com ', password: 'pw' }).email,
      'user@example.com',
    );
  });
});

describe('rate limiter', () => {
  it('enforces max requests per window and resets after expiry', () => {
    let now = 1_000;
    const limiter = createRateLimiter({
      windowMs: 10_000,
      max: 2,
      now: () => now,
    });

    assert.equal(limiter.check('1.1.1.1').allowed, true);
    assert.equal(limiter.check('1.1.1.1').allowed, true);

    const blocked = limiter.check('1.1.1.1');
    assert.equal(blocked.allowed, false);
    assert.ok(blocked.retryAfterSeconds > 0);

    // Different IP has its own bucket.
    assert.equal(limiter.check('2.2.2.2').allowed, true);

    // After window elapses, requests are allowed again.
    now += 10_001;
    assert.equal(limiter.check('1.1.1.1').allowed, true);
  });
});
