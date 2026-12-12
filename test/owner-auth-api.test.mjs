import test from 'node:test';
import assert from 'node:assert/strict';
import { INITIAL_FEN } from '../src/chess-engine.js';
import { MatchSingletonDO, OWNER_COOKIE_NAME, STORAGE_KEYS } from '../src/match-do.js';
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

function createOwnerTestEnv() {
  const sentEmails = [];
  const mockState = createMockDOState();
  const env = {
    OWNER_EMAIL: 'owner@example.com',
    FROM_EMAIL: 'chess@curatedtech.au',
    BLOG_POST_URL: 'https://www.curatedtech.au/2026/12/ephemeral-chess.html',
    TURNSTILE_SECRET_KEY: 'test-turnstile-secret',
    TURNSTILE_FETCH: async () =>
      new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      }),
    EMAIL_SENDER: async (msg) => {
      sentEmails.push(msg);
    }
  };
  const doInstance = new MatchSingletonDO(mockState, env);
  env.MATCH_SINGLETON = {
    idFromName: () => 'singleton-id',
    get: () => doInstance
  };
  return { mockState, doInstance, env, sentEmails };
}

function extractCookiePair(setCookieHeader) {
  assert.ok(setCookieHeader, 'Set-Cookie header expected');
  return setCookieHeader.split(';')[0];
}

async function playVisitorE4AndVerify(env, sentEmails) {
  const res = await worker.fetch(
    new Request('https://www.curatedtech.au/api/chess/move/visitor', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://www.curatedtech.au',
        'sec-fetch-site': 'same-origin',
        'cf-connecting-ip': '203.0.113.10'
      },
      body: JSON.stringify({
        from: 'e2',
        to: 'e4',
        email: 'alice@example.com',
        turnstileToken: 'valid-turnstile-token-12345'
      })
    }),
    env
  );
  assert.equal(res.status, 200);

  const visitorMsg = sentEmails.find((m) => m.to === 'alice@example.com');
  const verifyUrl = visitorMsg.text.match(/https:\/\/www\.curatedtech\.au\/api\/chess\/verify-email\?token=[0-9a-f]{64}/)[0];
  await worker.fetch(new Request(verifyUrl), env);

  const ownerMsg = sentEmails.find((m) => m.to === 'owner@example.com');
  const magicUrl = ownerMsg.text.match(/https:\/\/www\.curatedtech\.au\/api\/chess\/owner-auth\?token=[0-9a-f]{64}/)[0];
  const magicToken = new URL(magicUrl).searchParams.get('token');
  return { magicUrl, magicToken };
}

test('Prefetch-safe Magic Link: GET does not burn token; POST sets HttpOnly cookie and burns token', async () => {
  const { env, sentEmails } = createOwnerTestEnv();
  const { magicUrl, magicToken } = await playVisitorE4AndVerify(env, sentEmails);

  // Mail-client GET prefetch twice -> must NOT burn token
  const prefetch1 = await worker.fetch(new Request(magicUrl), env);
  assert.equal(prefetch1.status, 200);
  assert.match(await prefetch1.text(), /Enter Owner Mode/);

  const prefetch2 = await worker.fetch(new Request(magicUrl), env);
  assert.equal(prefetch2.status, 200);

  // Human clicks submit -> POST exchanges token for HttpOnly cookie and redirects 303
  const postAuth = await worker.fetch(
    new Request('https://www.curatedtech.au/api/chess/owner-auth', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        origin: 'https://www.curatedtech.au',
        'sec-fetch-site': 'same-origin'
      },
      body: `token=${magicToken}`
    }),
    env
  );
  assert.equal(postAuth.status, 303);
  assert.equal(postAuth.headers.get('location'), 'https://www.curatedtech.au/2026/12/ephemeral-chess.html');

  const setCookie = postAuth.headers.get('set-cookie');
  assert.match(setCookie, new RegExp(`^${OWNER_COOKIE_NAME}=[0-9a-f]{64};`));
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /Secure/);
  assert.match(setCookie, /SameSite=Lax/);

  // Replaying the burned magic token fails with 400
  const replay = await worker.fetch(
    new Request('https://www.curatedtech.au/api/chess/owner-auth', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        origin: 'https://www.curatedtech.au',
        'sec-fetch-site': 'same-origin'
      },
      body: `token=${magicToken}`
    }),
    env
  );
  assert.equal(replay.status, 400);

  // GET /api/chess/state reflects isOwnerSession: true with cookie, false without
  const cookiePair = extractCookiePair(setCookie);
  const authedState = await (
    await worker.fetch(
      new Request('https://www.curatedtech.au/api/chess/state', {
        headers: { cookie: cookiePair }
      }),
      env
    )
  ).json();
  assert.equal(authedState.isOwnerSession, true);

  const anonState = await (
    await worker.fetch(new Request('https://www.curatedtech.au/api/chess/state'), env)
  ).json();
  assert.equal(anonState.isOwnerSession, false);
});

test('POST /api/chess/move/owner rejects unauthenticated (401) and bad Origin (403); authenticated Owner moves Black and notifies visitor', async () => {
  const { mockState, env, sentEmails } = createOwnerTestEnv();
  const { magicToken } = await playVisitorE4AndVerify(env, sentEmails);

  // Bad origin -> 403
  const badOrigin = await worker.fetch(
    new Request('https://www.curatedtech.au/api/chess/move/owner', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
      body: JSON.stringify({ from: 'e7', to: 'e5' })
    }),
    env
  );
  assert.equal(badOrigin.status, 403);

  // Missing cookie -> 401
  const unauthed = await worker.fetch(
    new Request('https://www.curatedtech.au/api/chess/move/owner', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://www.curatedtech.au',
        'sec-fetch-site': 'same-origin'
      },
      body: JSON.stringify({ from: 'e7', to: 'e5' })
    }),
    env
  );
  assert.equal(unauthed.status, 401);

  // Exchange magic token
  const authRes = await worker.fetch(
    new Request('https://www.curatedtech.au/api/chess/owner-auth', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        origin: 'https://www.curatedtech.au',
        'sec-fetch-site': 'same-origin'
      },
      body: `token=${magicToken}`
    }),
    env
  );
  const cookiePair = extractCookiePair(authRes.headers.get('set-cookie'));
  sentEmails.length = 0;

  // Owner plays e7-e5
  const moveRes = await worker.fetch(
    new Request('https://www.curatedtech.au/api/chess/move/owner', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://www.curatedtech.au',
        'sec-fetch-site': 'same-origin',
        cookie: cookiePair
      },
      body: JSON.stringify({ from: 'e7', to: 'e5' })
    }),
    env
  );
  assert.equal(moveRes.status, 200);
  const body = await moveRes.json();
  assert.equal(body.ok, true);
  assert.equal(body.san, 'e5');
  assert.equal(body.state.turn, 'w');
  // Session cookie expired & hash deleted after turn
  assert.match(moveRes.headers.get('set-cookie'), /Max-Age=0/);
  assert.equal(mockState.store.get(STORAGE_KEYS.OWNER_SESSION_HASH), undefined);
  // Verified visitor notified
  assert.equal(sentEmails.length, 1);
  assert.equal(sentEmails[0].to, 'alice@example.com');
  assert.match(sentEmails[0].subject, /e5/);
});

test('POST /api/chess/concede requires Owner cookie, sends Final Farewell Email, and wipes all storage keys', async () => {
  const { mockState, env, sentEmails } = createOwnerTestEnv();
  const { magicToken } = await playVisitorE4AndVerify(env, sentEmails);

  // Unauthenticated visitor cannot concede -> 401
  const visitorConcede = await worker.fetch(
    new Request('https://www.curatedtech.au/api/chess/concede', {
      method: 'POST',
      headers: {
        origin: 'https://www.curatedtech.au',
        'sec-fetch-site': 'same-origin'
      }
    }),
    env
  );
  assert.equal(visitorConcede.status, 401);

  const authRes = await worker.fetch(
    new Request('https://www.curatedtech.au/api/chess/owner-auth', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        origin: 'https://www.curatedtech.au',
        'sec-fetch-site': 'same-origin'
      },
      body: `token=${magicToken}`
    }),
    env
  );
  const cookiePair = extractCookiePair(authRes.headers.get('set-cookie'));
  sentEmails.length = 0;

  const concedeRes = await worker.fetch(
    new Request('https://www.curatedtech.au/api/chess/concede', {
      method: 'POST',
      headers: {
        origin: 'https://www.curatedtech.au',
        'sec-fetch-site': 'same-origin',
        cookie: cookiePair
      }
    }),
    env
  );
  assert.equal(concedeRes.status, 200);
  const body = await concedeRes.json();
  assert.equal(body.ok, true);
  assert.equal(body.reset, true);
  assert.equal(body.outcome.reason, 'owner_concede');
  assert.equal(body.state.fen, INITIAL_FEN);
  assert.deepEqual(body.state.moves, []);
  assert.match(concedeRes.headers.get('set-cookie'), /Max-Age=0/);
  assert.equal(mockState.store.size, 0);

  // Verified visitor received Final Farewell Email
  assert.equal(sentEmails.length, 1);
  assert.equal(sentEmails[0].to, 'alice@example.com');
  assert.match(sentEmails[0].text, /conceded/i);
  assert.match(sentEmails[0].text, /permanently erased/i);
});

test('POST /api/chess/owner-magic-link sends fresh link without disclosing email and enforces 429 rate limit', async () => {
  const { env, sentEmails } = createOwnerTestEnv();

  for (let i = 0; i < 3; i++) {
    const res = await worker.fetch(
      new Request('https://www.curatedtech.au/api/chess/owner-magic-link', {
        method: 'POST',
        headers: {
          origin: 'https://www.curatedtech.au',
          'sec-fetch-site': 'same-origin',
          'cf-connecting-ip': '198.51.100.77'
        }
      }),
      env
    );
    assert.equal(res.status, 202);
    const text = await res.text();
    assert.equal(text.includes('owner@example.com'), false);
  }
  assert.equal(sentEmails.length, 3);
  assert.match(sentEmails[2].text, /\/api\/chess\/owner-auth\?token=[0-9a-f]{64}/);

  // 4th rapid request from same IP -> 429
  const limited = await worker.fetch(
    new Request('https://www.curatedtech.au/api/chess/owner-magic-link', {
      method: 'POST',
      headers: {
        origin: 'https://www.curatedtech.au',
        'sec-fetch-site': 'same-origin',
        'cf-connecting-ip': '198.51.100.77'
      }
    }),
    env
  );
  assert.equal(limited.status, 429);
});
