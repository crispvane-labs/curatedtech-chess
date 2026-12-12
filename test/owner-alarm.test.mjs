import test from 'node:test';
import assert from 'node:assert/strict';
import { INITIAL_FEN } from '../src/chess-engine.js';
import {
  MatchSingletonDO,
  OWNER_INACTIVITY_TIMEOUT_MS,
  STORAGE_KEYS
} from '../src/match-do.js';

function createAlarmMockDOState() {
  const store = new Map();
  let alarmAt = null;
  let deleteAlarmCalls = 0;

  return {
    store,
    getAlarmAt: () => alarmAt,
    getDeleteAlarmCalls: () => deleteAlarmCalls,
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
      },
      async setAlarm(ts) {
        alarmAt = ts;
      },
      async deleteAlarm() {
        alarmAt = null;
        deleteAlarmCalls += 1;
      }
    }
  };
}

test('White move arms 18-day Owner alarm; Black reply cancels it so Visitors wait indefinitely', async () => {
  const mockState = createAlarmMockDOState();
  const doInstance = new MatchSingletonDO(mockState, {});

  const t0 = 1_700_000_000_000;
  const w1 = await doInstance.submitMove({ side: 'w', from: 'e2', to: 'e4', now: t0 });
  assert.equal(w1.ok, true);
  assert.equal(mockState.getAlarmAt(), t0 + OWNER_INACTIVITY_TIMEOUT_MS);
  assert.equal(OWNER_INACTIVITY_TIMEOUT_MS, 18 * 24 * 60 * 60 * 1000);

  // Owner replies -> alarm is cancelled
  const b1 = await doInstance.submitMove({ side: 'b', from: 'e7', to: 'e5', now: t0 + 3600_000 });
  assert.equal(b1.ok, true);
  assert.equal(mockState.getAlarmAt(), null);
  assert.equal(mockState.getDeleteAlarmCalls(), 1);
});

test('18-day alarm firing on Black turn sends Final Farewell Email to verified visitor and resets to vanilla', async () => {
  const sentEmails = [];
  const mockState = createAlarmMockDOState();
  const env = {
    BLOG_POST_URL: 'https://www.curatedtech.au/2026/12/ephemeral-chess.html',
    EMAIL_SENDER: async (msg) => sentEmails.push(msg)
  };
  const doInstance = new MatchSingletonDO(mockState, env);

  await doInstance.submitMove({ side: 'w', from: 'e2', to: 'e4', now: 1000 });
  await mockState.storage.put({
    [STORAGE_KEYS.LAST_VISITOR_EMAIL]: 'patient@example.com',
    [STORAGE_KEYS.LAST_VISITOR_EMAIL_VERIFIED]: true
  });

  const res = await doInstance.alarm();
  assert.equal(res.triggered, true);
  assert.equal(res.reason, 'owner_timeout');
  assert.equal(res.reset, true);
  assert.equal(res.state.fen, INITIAL_FEN);
  assert.deepEqual(res.state.moves, []);
  assert.equal(res.state.turn, 'w');
  assert.equal(mockState.store.size, 0);
  assert.equal(mockState.getAlarmAt(), null);

  assert.equal(sentEmails.length, 1);
  assert.equal(sentEmails[0].to, 'patient@example.com');
  assert.match(sentEmails[0].text, /18 days/i);
  assert.match(sentEmails[0].text, /permanently erased/i);
});

test('18-day alarm with unverified visitor sends zero emails and still wipes all storage', async () => {
  const sentEmails = [];
  const mockState = createAlarmMockDOState();
  const env = {
    EMAIL_SENDER: async (msg) => sentEmails.push(msg)
  };
  const doInstance = new MatchSingletonDO(mockState, env);

  await doInstance.submitMove({ side: 'w', from: 'd2', to: 'd4', now: 1000 });
  await mockState.storage.put({
    [STORAGE_KEYS.LAST_VISITOR_EMAIL]: 'unverified@example.com',
    [STORAGE_KEYS.LAST_VISITOR_EMAIL_VERIFIED]: false
  });

  const res = await doInstance.alarm();
  assert.equal(res.triggered, true);
  assert.equal(sentEmails.length, 0);
  assert.equal(mockState.store.size, 0);
});

test('Stale alarm firing during White turn does NOT reset an active match', async () => {
  const mockState = createAlarmMockDOState();
  const doInstance = new MatchSingletonDO(mockState, {});

  await doInstance.submitMove({ side: 'w', from: 'e2', to: 'e4', now: 1000 });
  await doInstance.submitMove({ side: 'b', from: 'e7', to: 'e5', now: 2000 });

  // Simulate stale alarm invocation while it is White's turn
  const res = await doInstance.alarm();
  assert.equal(res.triggered, false);
  assert.equal(res.reason, 'not_owner_turn');

  const state = await doInstance.getPublicState();
  assert.deepEqual(state.moves, ['e4', 'e5']);
  assert.equal(state.turn, 'w');
});

test('Owner concession cancels pending 18-day alarm and wipes all storage', async () => {
  const mockState = createAlarmMockDOState();
  const doInstance = new MatchSingletonDO(mockState, {});

  await doInstance.submitMove({ side: 'w', from: 'e2', to: 'e4', now: 1000 });
  assert.ok(mockState.getAlarmAt() > 0);

  const res = await doInstance.concedeAsOwner();
  assert.equal(res.reset, true);
  assert.equal(mockState.getAlarmAt(), null);
  assert.equal(mockState.store.size, 0);
});
