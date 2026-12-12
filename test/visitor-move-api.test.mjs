import test from 'node:test';
import assert from 'node:assert/strict';
import { MatchSingletonDO, STORAGE_KEYS } from '../src/match-do.js';
import worker from '../src/worker.js';

function createMockDOState() {
  const store = new Map();
  return {
    store,
    storage: {
      async get(key) {
        return store.get(key);
      },
      async put(keyOrObj, value) {
        if (typeof keyOrObj === 'string') {
          store.set(keyOrObj, value);
        } else {
          for (const [k, v] of Object.entries(keyOrObj)) {
            store.set(k, v);
          }
        }
      },
      async delete(key) {
        store.delete(key);
      },
      async deleteAll() {
        store.clear();
      }
    }
  };
}

function createTestEnv({ turnstileOk = true } = {}) {
  const mockState = createMockDOState();
  const doInstance = new MatchSingletonDO(mockState);
  const env = {
    TURNSTILE_SECRET_KEY: 'test-turnstile-secret',
    TURNSTILE_FETCH: async () =>
      new Response(JSON.stringify({ success: turnstileOk }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      }),
    MATCH_SINGLETON: {
      idFromName: () => 'singleton-id',
      get: () => doInstance
    }
  };
  return { mockState, doInstance, env };
}

function visitorRequest(body, { origin = 'https://www.curatedtech.au', ip = '203.0.113.10', fetchSite = 'same-origin' } = {}) {
  const headers = {
    'content-type': 'application/json',
    'cf-connecting-ip': ip
  };
  if (origin !== null) headers.origin = origin;
  if (fetchSite !== null) headers['sec-fetch-site'] = fetchSite;
  return new Request('https://www.curatedtech.au/api/chess/move/visitor', {
    method: 'POST',
    headers,
    body: typeof body === 'string' ? body : JSON.stringify(body)
  });
}

test('Happy path: valid Turnstile + Origin + email commits White move and stores single unverified email', async () => {
  const { mockState, env } = createTestEnv({ turnstileOk: true });
  const req = visitorRequest({
    from: 'e2',
    to: 'e4',
    email: 'Visitor.One@Example.COM ',
    turnstileToken: 'valid-turnstile-token-12345'
  });

  const res = await worker.fetch(req, env);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.san, 'e4');
  assert.equal(body.optInPending, true);
  assert.equal(body.state.turn, 'b');
  assert.deepEqual(body.state.moves, ['e4']);

  // Response must NEVER leak email, token, or secret
  const serialized = JSON.stringify(body);
  assert.equal(serialized.includes('visitor.one@example.com'), false);
  assert.equal(serialized.includes('test-turnstile-secret'), false);
  assert.equal('visitorVerifyTokenHash' in body, false);

  // Storage retains strictly 1 normalized email, unverified, with hashed token
  assert.equal(mockState.store.get(STORAGE_KEYS.LAST_VISITOR_EMAIL), 'visitor.one@example.com');
  assert.equal(mockState.store.get(STORAGE_KEYS.LAST_VISITOR_EMAIL_VERIFIED), false);
  assert.equal(typeof mockState.store.get(STORAGE_KEYS.VISITOR_VERIFY_TOKEN_HASH), 'string');
  assert.equal(mockState.store.get(STORAGE_KEYS.VISITOR_VERIFY_TOKEN_HASH).length, 64);
});

test('Rejects missing/unauthorized Origin and cross-site Sec-Fetch-Site with 403', async () => {
  const { env } = createTestEnv({ turnstileOk: true });

  const noOrigin = await worker.fetch(
    visitorRequest({ from: 'e2', to: 'e4', email: 'a@example.com', turnstileToken: 'valid-token-12345' }, { origin: null }),
    env
  );
  assert.equal(noOrigin.status, 403);

  const badOrigin = await worker.fetch(
    visitorRequest({ from: 'e2', to: 'e4', email: 'a@example.com', turnstileToken: 'valid-token-12345' }, { origin: 'https://evil.example' }),
    env
  );
  assert.equal(badOrigin.status, 403);

  const crossSite = await worker.fetch(
    visitorRequest({ from: 'e2', to: 'e4', email: 'a@example.com', turnstileToken: 'valid-token-12345' }, { fetchSite: 'cross-site' }),
    env
  );
  assert.equal(crossSite.status, 403);
});

test('Rejects failed or missing Turnstile token with 403 without mutating board', async () => {
  const { mockState, env } = createTestEnv({ turnstileOk: false });
  const res = await worker.fetch(
    visitorRequest({ from: 'e2', to: 'e4', email: 'a@example.com', turnstileToken: 'bad-token-12345' }),
    env
  );
  assert.equal(res.status, 403);
  assert.equal(mockState.store.size, 0);
});

test('Rejects invalid/CRLF email and illegal chess move with 400 without storing email', async () => {
  const { mockState, env } = createTestEnv({ turnstileOk: true });

  const badEmail = await worker.fetch(
    visitorRequest({ from: 'e2', to: 'e4', email: 'bad\r\n@example.com', turnstileToken: 'valid-token-12345' }),
    env
  );
  assert.equal(badEmail.status, 400);
  assert.equal(mockState.store.size, 0);

  const illegalMove = await worker.fetch(
    visitorRequest({ from: 'e2', to: 'e5', email: 'player@example.com', turnstileToken: 'valid-token-12345' }),
    env
  );
  assert.equal(illegalMove.status, 400);
  assert.equal(mockState.store.get(STORAGE_KEYS.LAST_VISITOR_EMAIL), undefined);
});

test('Concurrent second White move returns 409 and preserves first visitor email', async () => {
  const { mockState, env } = createTestEnv({ turnstileOk: true });

  const first = await worker.fetch(
    visitorRequest({ from: 'e2', to: 'e4', email: 'first@example.com', turnstileToken: 'valid-token-12345' }, { ip: '203.0.113.1' }),
    env
  );
  assert.equal(first.status, 200);

  const second = await worker.fetch(
    visitorRequest({ from: 'd2', to: 'd4', email: 'second@example.com', turnstileToken: 'valid-token-12345' }, { ip: '203.0.113.2' }),
    env
  );
  assert.equal(second.status, 409);
  assert.equal(mockState.store.get(STORAGE_KEYS.LAST_VISITOR_EMAIL), 'first@example.com');
});

test('Single-email overwrite replaces previous visitor email on next White turn', async () => {
  const { mockState, doInstance, env } = createTestEnv({ turnstileOk: true });

  const w1 = await worker.fetch(
    visitorRequest({ from: 'e2', to: 'e4', email: 'first@example.com', turnstileToken: 'valid-token-12345' }, { ip: '203.0.113.1' }),
    env
  );
  assert.equal(w1.status, 200);
  assert.equal(mockState.store.get(STORAGE_KEYS.LAST_VISITOR_EMAIL), 'first@example.com');

  // Owner replies e7-e5
  const b1 = await doInstance.submitMove({ side: 'b', from: 'e7', to: 'e5', now: Date.now() + 5000 });
  assert.equal(b1.ok, true);

  // New visitor plays Nf3 -> overwrites email cleanly (still at most 1 email)
  const w2 = await worker.fetch(
    visitorRequest({ from: 'g1', to: 'f3', email: 'second@example.com', turnstileToken: 'valid-token-12345' }, { ip: '203.0.113.2' }),
    env
  );
  assert.equal(w2.status, 200);
  assert.equal(mockState.store.get(STORAGE_KEYS.LAST_VISITOR_EMAIL), 'second@example.com');
});

test('Enforces per-IP 429 rate limit, hashed-email 429 cooldown, and 413 oversized payload guard', async () => {
  const { doInstance, env } = createTestEnv({ turnstileOk: true });

  // Oversized body > 4096 bytes -> 413
  const huge = await worker.fetch(visitorRequest('x'.repeat(5000)), env);
  assert.equal(huge.status, 413);

  // Same email rapid repeat after Black replies -> 429 cooldown
  const t0 = 1_000_000;
  const r1 = await doInstance.submitVisitorMove({
    from: 'e2',
    to: 'e4',
    email: 'repeat@example.com',
    clientIp: '198.51.100.1',
    now: t0
  });
  assert.equal(r1.ok, true);
  await doInstance.submitMove({ side: 'b', from: 'e7', to: 'e5', now: t0 + 1000 });

  const r2 = await doInstance.submitVisitorMove({
    from: 'g1',
    to: 'f3',
    email: 'repeat@example.com',
    clientIp: '198.51.100.2',
    now: t0 + 2000 // within 60s cooldown
  });
  assert.equal(r2.ok, false);
  assert.equal(r2.status, 429);

  // Per-IP flood (>5 attempts in 10 min) -> 429
  for (let i = 0; i < 5; i++) {
    await doInstance.submitVisitorMove({
      from: 'e2',
      to: 'e5', // invalid move still consumes IP quota
      email: `user${i}@example.com`,
      clientIp: '198.51.100.99',
      now: t0 + 10_000 + i * 1000
    });
  }
  const blocked = await doInstance.submitVisitorMove({
    from: 'g1',
    to: 'f3',
    email: 'user6@example.com',
    clientIp: '198.51.100.99',
    now: t0 + 20_000
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.status, 429);
  assert.equal(blocked.retryAfterSec > 0, true);
});
