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

test('Vanilla GET /api/chess/state returns starting position with zero PII', async () => {
  const mockState = createMockDOState();
  const doInstance = new MatchSingletonDO(mockState);
  const env = {
    MATCH_SINGLETON: {
      idFromName: () => 'singleton-id',
      get: () => doInstance
    }
  };

  // Seed sensitive keys directly in storage to prove GET never leaks them
  await mockState.storage.put({
    [STORAGE_KEYS.LAST_VISITOR_EMAIL]: 'visitor@example.com',
    [STORAGE_KEYS.VISITOR_VERIFY_TOKEN_HASH]: 'abc123hash',
    [STORAGE_KEYS.OWNER_MAGIC_TOKEN_HASH]: 'def456hash'
  });

  const res = await worker.fetch(new Request('https://www.curatedtech.au/api/chess/state'), env);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.fen, INITIAL_FEN);
  assert.deepEqual(body.moves, []);
  assert.equal(body.turn, 'w');
  assert.equal(body.inCheck, false);
  assert.equal(body.isOwnerSession, false);
  assert.equal('lastVisitorEmail' in body, false);
  assert.equal('visitorVerifyTokenHash' in body, false);
  assert.equal('ownerMagicTokenHash' in body, false);
  assert.equal(JSON.stringify(body).includes('visitor@example.com'), false);
});

test('Enforces atomic turn locking (409 Conflict on duplicate White turn)', async () => {
  const mockState = createMockDOState();
  const doInstance = new MatchSingletonDO(mockState);

  const first = await doInstance.submitMove({ side: 'w', from: 'e2', to: 'e4', now: 1000 });
  assert.equal(first.ok, true);
  assert.equal(first.san, 'e4');
  assert.equal(first.state.turn, 'b');

  // Second concurrent/duplicate White move is rejected cleanly with 409
  const duplicate = await doInstance.submitMove({ side: 'w', from: 'd2', to: 'd4', now: 1001 });
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.state.turn, 'b');
  assert.deepEqual(duplicate.state.moves, ['e4']);
});

test('Checkmate triggers pre-erase hook and wipes all storage keys back to vanilla', async () => {
  const mockState = createMockDOState();
  const doInstance = new MatchSingletonDO(mockState);

  await mockState.storage.put({
    [STORAGE_KEYS.LAST_VISITOR_EMAIL]: 'player@example.com',
    [STORAGE_KEYS.LAST_VISITOR_EMAIL_VERIFIED]: true,
    [STORAGE_KEYS.OWNER_MAGIC_TOKEN_HASH]: 'secret-hash'
  });

  await doInstance.submitMove({ side: 'w', from: 'f2', to: 'f3', now: 1000 });
  await doInstance.submitMove({ side: 'b', from: 'e7', to: 'e5', now: 2000 });
  await doInstance.submitMove({ side: 'w', from: 'g2', to: 'g4', now: 3000 });

  let capturedSnapshot = null;
  const mate = await doInstance.submitMove({
    side: 'b',
    from: 'd8',
    to: 'h4',
    now: 4000,
    onBeforeErase: async (snapshot) => {
      capturedSnapshot = snapshot;
    }
  });

  assert.equal(mate.ok, true);
  assert.equal(mate.san, 'Qh4#');
  assert.equal(mate.outcome.status, 'checkmate');
  assert.equal(mate.reset, true);
  assert.equal(mate.state.fen, INITIAL_FEN);
  assert.deepEqual(mate.state.moves, []);
  assert.equal(mate.state.turn, 'w');
  assert.deepEqual(capturedSnapshot, {
    lastVisitorEmail: 'player@example.com',
    lastVisitorEmailVerified: true
  });
  // Hard erasure invariant: ZERO keys remain in Durable Object storage
  assert.equal(mockState.store.size, 0);
});

test('Storage deleteAll still executes even if onBeforeErase hook throws', async () => {
  const mockState = createMockDOState();
  const doInstance = new MatchSingletonDO(mockState);

  await mockState.storage.put({
    [STORAGE_KEYS.LAST_VISITOR_EMAIL]: 'player@example.com',
    [STORAGE_KEYS.LAST_VISITOR_EMAIL_VERIFIED]: true
  });

  const res = await doInstance.resetToVanilla({
    onBeforeErase: async () => {
      throw new Error('Simulated transient email outage');
    }
  });

  assert.equal(res.reset, true);
  assert.equal(res.hookError instanceof Error, true);
  assert.equal(res.state.fen, INITIAL_FEN);
  assert.equal(mockState.store.size, 0);
});
