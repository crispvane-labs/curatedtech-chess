import {
  INITIAL_FEN,
  applyMove,
  isKingInCheck,
  parseFen,
  positionKey
} from './chess-engine.js';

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
    return new Response(JSON.stringify({ error: 'Not Found' }), {
      status: 404,
      headers: { 'content-type': 'application/json; charset=utf-8' }
    });
  }
}
