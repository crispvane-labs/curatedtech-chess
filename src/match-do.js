import {
  INITIAL_FEN,
  applyMove,
  isKingInCheck,
  parseFen,
  positionKey
} from './chess-engine.js';
import {
  generateRandomTokenHex,
  normalizeAndValidateEmail,
  sha256Hex
} from './visitor-security.js';

const IP_WINDOW_MS = 10 * 60 * 1000;
const IP_MAX_ATTEMPTS = 5;
const EMAIL_COOLDOWN_MS = 60 * 1000;

export const STORAGE_KEYS = Object.freeze({
  FEN: 'fen',
  MOVES: 'moves',
  TURN: 'turn',
  LAST_MOVE_AT: 'lastMoveAt',
  POSITION_COUNTS: 'positionCounts',
  LAST_VISITOR_EMAIL: 'lastVisitorEmail',
  LAST_VISITOR_EMAIL_VERIFIED: 'lastVisitorEmailVerified',
  VISITOR_VERIFY_TOKEN_HASH: 'visitorVerifyTokenHash',
  OWNER_MAGIC_TOKEN_HASH: 'ownerMagicTokenHash',
  OWNER_SESSION_HASH: 'ownerSessionHash'
});

function createVanillaPublicState(isOwnerSession = false) {
  return {
    fen: INITIAL_FEN,
    moves: [],
    turn: 'w',
    inCheck: false,
    lastMoveAt: null,
    isOwnerSession: Boolean(isOwnerSession)
  };
}

/**
 * Single global Durable Object guaranteeing linearizable turn locking,
 * authoritative FIDE move validation, and total data erasure on match end.
 */
export class MatchSingletonDO {
  constructor(state, env = {}) {
    this.state = state;
    this.env = env;
    this._ipRateMap = new Map();
    this._emailCooldownMap = new Map();
  }

  _checkAndRecordIpRate(ipHash, now) {
    const windowStart = now - IP_WINDOW_MS;
    const recent = (this._ipRateMap.get(ipHash) || []).filter((ts) => ts > windowStart);
    if (recent.length >= IP_MAX_ATTEMPTS) {
      const retryAfterSec = Math.max(1, Math.ceil((recent[0] + IP_WINDOW_MS - now) / 1000));
      this._ipRateMap.set(ipHash, recent);
      return { ok: false, retryAfterSec };
    }
    recent.push(now);
    this._ipRateMap.set(ipHash, recent);
    return { ok: true, retryAfterSec: 0 };
  }

  _checkEmailCooldown(emailHash, now) {
    const lastTs = this._emailCooldownMap.get(emailHash);
    if (typeof lastTs === 'number' && now - lastTs < EMAIL_COOLDOWN_MS) {
      const retryAfterSec = Math.max(1, Math.ceil((lastTs + EMAIL_COOLDOWN_MS - now) / 1000));
      return { ok: false, retryAfterSec };
    }
    return { ok: true, retryAfterSec: 0 };
  }

  async _loadCoreState() {
    const [fen, moves, turn, lastMoveAt, positionCounts] = await Promise.all([
      this.state.storage.get(STORAGE_KEYS.FEN),
      this.state.storage.get(STORAGE_KEYS.MOVES),
      this.state.storage.get(STORAGE_KEYS.TURN),
      this.state.storage.get(STORAGE_KEYS.LAST_MOVE_AT),
      this.state.storage.get(STORAGE_KEYS.POSITION_COUNTS)
    ]);

    const activeFen = typeof fen === 'string' ? fen : INITIAL_FEN;
    const activeTurn = turn === 'b' ? 'b' : 'w';
    const activeMoves = Array.isArray(moves) ? moves : [];
    const activeCounts =
      positionCounts && typeof positionCounts === 'object'
        ? positionCounts
        : { [positionKey(INITIAL_FEN)]: 1 };

    return {
      fen: activeFen,
      moves: activeMoves,
      turn: activeTurn,
      lastMoveAt: typeof lastMoveAt === 'number' ? lastMoveAt : null,
      positionCounts: activeCounts
    };
  }

  async getPublicState({ isOwnerSession = false } = {}) {
    const core = await this._loadCoreState();
    const parsed = parseFen(core.fen);
    return {
      fen: core.fen,
      moves: core.moves.slice(),
      turn: core.turn,
      inCheck: isKingInCheck(parsed.board, core.turn),
      lastMoveAt: core.lastMoveAt,
      isOwnerSession: Boolean(isOwnerSession)
    };
  }

  /**
   * Executes optional pre-erasure hook (e.g. final farewell email) and
   * unconditionally wipes all Durable Object storage keys in a finally block.
   */
  async resetToVanilla({ onBeforeErase } = {}) {
    let hookError = null;
    try {
      if (typeof onBeforeErase === 'function') {
        const snapshot = {
          lastVisitorEmail: (await this.state.storage.get(STORAGE_KEYS.LAST_VISITOR_EMAIL)) ?? null,
          lastVisitorEmailVerified: Boolean(
            await this.state.storage.get(STORAGE_KEYS.LAST_VISITOR_EMAIL_VERIFIED)
          )
        };
        await onBeforeErase(snapshot);
      }
    } catch (err) {
      hookError = err;
    } finally {
      this._ipRateMap.clear();
      this._emailCooldownMap.clear();
      await this.state.storage.deleteAll();
    }
    return {
      reset: true,
      hookError,
      state: createVanillaPublicState(false)
    };
  }

  /**
   * Atomically validates turn ownership and move legality.
   * On checkmate or FIDE draw, wipes all storage keys and restores vanilla state.
   */
  async submitMove({ side, from, to, promotion = null, now = Date.now(), onBeforeErase } = {}) {
    if (side !== 'w' && side !== 'b') {
      return { ok: false, status: 400, error: 'Invalid side' };
    }

    const core = await this._loadCoreState();
    if (core.turn !== side) {
      return {
        ok: false,
        status: 409,
        error: side === 'w'
          ? 'Someone already made White\'s move — waiting for the author to reply.'
          : 'It is currently the Visitors\' turn (White).',
        state: await this.getPublicState()
      };
    }

    const result = applyMove(core.fen, { from, to, promotion }, core.positionCounts);
    if (!result.ok) {
      return {
        ok: false,
        status: 400,
        error: result.error,
        state: await this.getPublicState()
      };
    }

    if (result.outcome.status !== 'ongoing') {
      const resetResult = await this.resetToVanilla({ onBeforeErase });
      return {
        ok: true,
        status: 200,
        san: result.san,
        outcome: result.outcome,
        reset: true,
        hookError: resetResult.hookError,
        state: resetResult.state
      };
    }

    const nextMoves = [...core.moves, result.san];
    await this.state.storage.put({
      [STORAGE_KEYS.FEN]: result.fen,
      [STORAGE_KEYS.MOVES]: nextMoves,
      [STORAGE_KEYS.TURN]: result.turn,
      [STORAGE_KEYS.LAST_MOVE_AT]: now,
      [STORAGE_KEYS.POSITION_COUNTS]: result.positionCounts
    });

    return {
      ok: true,
      status: 200,
      san: result.san,
      outcome: result.outcome,
      reset: false,
      state: {
        fen: result.fen,
        moves: nextMoves,
        turn: result.turn,
        inCheck: result.inCheck,
        lastMoveAt: now,
        isOwnerSession: false
      }
    };
  }

  /**
   * Handles a validated Visitor (White) move with per-IP rate limiting,
   * transient hashed-email cooldown, and single-email overwrite.
   */
  async submitVisitorMove({
    from,
    to,
    promotion = null,
    email,
    clientIp = 'unknown',
    now = Date.now(),
    onBeforeErase
  } = {}) {
    const ipHash = await sha256Hex(`ip:${clientIp}`);
    const ipCheck = this._checkAndRecordIpRate(ipHash, now);
    if (!ipCheck.ok) {
      return {
        ok: false,
        status: 429,
        retryAfterSec: ipCheck.retryAfterSec,
        error: 'Too many move attempts from this network. Please try again shortly.'
      };
    }

    const emailCheck = normalizeAndValidateEmail(email);
    if (!emailCheck.ok) {
      return {
        ok: false,
        status: 400,
        error: emailCheck.error
      };
    }

    const emailHash = await sha256Hex(`email:${emailCheck.email}`);
    const cooldown = this._checkEmailCooldown(emailHash, now);
    if (!cooldown.ok) {
      return {
        ok: false,
        status: 429,
        retryAfterSec: cooldown.retryAfterSec,
        error: 'Please wait a moment before submitting another move with this email.'
      };
    }

    const moveResult = await this.submitMove({
      side: 'w',
      from,
      to,
      promotion,
      now,
      onBeforeErase
    });

    if (!moveResult.ok) {
      return moveResult;
    }

    if (moveResult.reset) {
      return moveResult;
    }

    const verifyToken = generateRandomTokenHex(32);
    const verifyTokenHash = await sha256Hex(verifyToken);

    await this.state.storage.put({
      [STORAGE_KEYS.LAST_VISITOR_EMAIL]: emailCheck.email,
      [STORAGE_KEYS.LAST_VISITOR_EMAIL_VERIFIED]: false,
      [STORAGE_KEYS.VISITOR_VERIFY_TOKEN_HASH]: verifyTokenHash
    });
    this._emailCooldownMap.set(emailHash, now);

    return {
      ...moveResult,
      optInPending: true
    };
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/api/chess/state') {
      const state = await this.getPublicState({ isOwnerSession: false });
      return new Response(JSON.stringify(state), {
        status: 200,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store'
        }
      });
    }

    if (request.method === 'POST' && url.pathname === '/api/chess/move/visitor') {
      let payload;
      try {
        payload = await request.json();
      } catch {
        return new Response(JSON.stringify({ ok: false, error: 'Invalid JSON body.' }), {
          status: 400,
          headers: { 'content-type': 'application/json; charset=utf-8' }
        });
      }

      const result = await this.submitVisitorMove({
        from: payload?.from,
        to: payload?.to,
        promotion: payload?.promotion ?? null,
        email: payload?.email,
        clientIp: payload?.clientIp || 'unknown',
        now: typeof payload?.now === 'number' ? payload.now : Date.now()
      });

      const headers = {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store'
      };
      if (result.retryAfterSec) {
        headers['retry-after'] = String(result.retryAfterSec);
      }

      const publicBody = result.ok
        ? {
            ok: true,
            san: result.san,
            outcome: result.outcome,
            reset: Boolean(result.reset),
            optInPending: Boolean(result.optInPending),
            state: result.state
          }
        : {
            ok: false,
            error: result.error,
            ...(result.state ? { state: result.state } : {})
          };

      return new Response(JSON.stringify(publicBody), {
        status: result.status || (result.ok ? 200 : 400),
        headers
      });
    }

    return new Response(JSON.stringify({ error: 'Not Found' }), {
      status: 404,
      headers: { 'content-type': 'application/json; charset=utf-8' }
    });
  }
}
