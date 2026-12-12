import test from 'node:test';
import assert from 'node:assert/strict';
import { INITIAL_FEN } from '../src/chess-engine.js';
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

function createEmailTestEnv({ failEmails = false } = {}) {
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
      if (failEmails) throw new Error('Simulated SMTP/API outage');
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

function visitorMoveRequest(body, ip = '203.0.113.10') {
  return new Request('https://www.curatedtech.au/api/chess/move/visitor', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: 'https://www.curatedtech.au',
      'sec-fetch-site': 'same-origin',
      'cf-connecting-ip': ip
    },
    body: JSON.stringify({
      turnstileToken: 'valid-turnstile-token-12345',
      ...body
    })
  });
}

test('Visitor move dispatches Owner turn alert + Visitor 1-click opt-in email; 1-click verify burns token', async () => {
  const { mockState, env, sentEmails } = createEmailTestEnv();

  const res = await worker.fetch(
    visitorMoveRequest({ from: 'e2', to: 'e4', email: 'alice@example.com' }),
    env
  );
  assert.equal(res.status, 200);
  assert.equal(sentEmails.length, 2);

  const ownerEmail = sentEmails.find((m) => m.to === 'owner@example.com');
  const visitorEmail = sentEmails.find((m) => m.to === 'alice@example.com');
  assert.ok(ownerEmail, 'Owner turn alert must be sent');
  assert.ok(visitorEmail, 'Visitor opt-in email must be sent');
  assert.match(ownerEmail.subject, /e4/);
  assert.match(ownerEmail.text, /\/api\/chess\/owner-auth\?token=[0-9a-f]{64}/);
  assert.match(visitorEmail.text, /\/api\/chess\/verify-email\?token=[0-9a-f]{64}/);

  // Extract verify URL from visitor email and click it once
  const verifyMatch = visitorEmail.text.match(/https:\/\/www\.curatedtech\.au\/api\/chess\/verify-email\?token=[0-9a-f]{64}/);
  assert.ok(verifyMatch);

  const verifyRes = await worker.fetch(new Request(verifyMatch[0]), env);
  assert.equal(verifyRes.status, 200);
  assert.match(await verifyRes.text(), /opted in/i);
  assert.equal(mockState.store.get(STORAGE_KEYS.LAST_VISITOR_EMAIL_VERIFIED), true);
  assert.equal(mockState.store.get(STORAGE_KEYS.VISITOR_VERIFY_TOKEN_HASH), undefined);

  // Reusing the burned token returns 400
  const replayRes = await worker.fetch(new Request(verifyMatch[0]), env);
  assert.equal(replayRes.status, 400);
});

test('Unverified visitor does NOT get Owner reply alert; verified visitor DOES', async () => {
  const { doInstance, env, sentEmails } = createEmailTestEnv();

  // Move 1: Alice moves e2-e4 but does NOT click opt-in link
  await worker.fetch(
    visitorMoveRequest({ from: 'e2', to: 'e4', email: 'alice@example.com' }, '203.0.113.1'),
    env
  );
  sentEmails.length = 0;

  // Owner replies e7-e5 -> Alice must NOT be emailed
  const b1 = await doInstance.submitMove({ side: 'b', from: 'e7', to: 'e5', now: Date.now() + 1000 });
  assert.equal(b1.ok, true);
  assert.equal(sentEmails.length, 0);

  // Move 2: Bob moves g1-f3 AND clicks 1-click opt-in link
  await worker.fetch(
    visitorMoveRequest({ from: 'g1', to: 'f3', email: 'bob@example.com' }, '203.0.113.2'),
    env
  );
  const bobOptIn = sentEmails.find((m) => m.to === 'bob@example.com');
  const verifyUrl = bobOptIn.text.match(/https:\/\/www\.curatedtech\.au\/api\/chess\/verify-email\?token=[0-9a-f]{64}/)[0];
  const vRes = await worker.fetch(new Request(verifyUrl), env);
  assert.equal(vRes.status, 200);
  sentEmails.length = 0;

  // Owner replies b8-c6 -> Bob MUST receive the turn alert
  const b2 = await doInstance.submitMove({ side: 'b', from: 'b8', to: 'c6', now: Date.now() + 2000 });
  assert.equal(b2.ok, true);
  assert.equal(sentEmails.length, 1);
  assert.equal(sentEmails[0].to, 'bob@example.com');
  assert.match(sentEmails[0].subject, /Nc6/);
});

test('Checkmate sends Final Farewell Email to verified visitor right before deleteAll()', async () => {
  const { mockState, doInstance, env, sentEmails } = createEmailTestEnv();

  // 1. f3 e5 2. g4 (verified visitor)
  await worker.fetch(
    visitorMoveRequest({ from: 'f2', to: 'f3', email: 'v1@example.com' }, '203.0.113.1'),
    env
  );
  await doInstance.submitMove({ side: 'b', from: 'e7', to: 'e5', now: Date.now() + 1000 });

  await worker.fetch(
    visitorMoveRequest({ from: 'g2', to: 'g4', email: 'final@example.com' }, '203.0.113.2'),
    env
  );
  const optIn = sentEmails.find((m) => m.to === 'final@example.com');
  const verifyUrl = optIn.text.match(/https:\/\/www\.curatedtech\.au\/api\/chess\/verify-email\?token=[0-9a-f]{64}/)[0];
  await worker.fetch(new Request(verifyUrl), env);
  sentEmails.length = 0;

  // 2... Qh4# -> sends Final Farewell Email, then wipes all storage keys
  const mate = await doInstance.submitMove({ side: 'b', from: 'd8', to: 'h4', now: Date.now() + 2000 });
  assert.equal(mate.ok, true);
  assert.equal(mate.reset, true);
  assert.equal(mate.state.fen, INITIAL_FEN);
  assert.equal(mockState.store.size, 0);

  assert.equal(sentEmails.length, 1);
  assert.equal(sentEmails[0].to, 'final@example.com');
  assert.match(sentEmails[0].subject, /reset & email erased/i);
  assert.match(sentEmails[0].text, /Qh4#/);
  assert.match(sentEmails[0].text, /permanently erased/i);
});

test('Transient email outage during Checkmate still executes deleteAll() with zero leftover PII', async () => {
  const { mockState, doInstance } = createEmailTestEnv({ failEmails: true });

  await mockState.storage.put({
    [STORAGE_KEYS.LAST_VISITOR_EMAIL]: 'verified@example.com',
    [STORAGE_KEYS.LAST_VISITOR_EMAIL_VERIFIED]: true
  });

  await doInstance.submitMove({ side: 'w', from: 'f2', to: 'f3', now: 1000 });
  await doInstance.submitMove({ side: 'b', from: 'e7', to: 'e5', now: 2000 });
  await doInstance.submitMove({ side: 'w', from: 'g2', to: 'g4', now: 3000 });

  const mate = await doInstance.submitMove({ side: 'b', from: 'd8', to: 'h4', now: 4000 });
  assert.equal(mate.ok, true);
  assert.equal(mate.reset, true);
  assert.equal(mate.hookError instanceof Error, true);
  assert.equal(mockState.store.size, 0);
});
