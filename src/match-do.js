import {
  INITIAL_FEN,
  applyMove,
  isKingInCheck,
  parseFen,
  positionKey
} from './chess-engine.js';
import {
  ALLOWED_ORIGIN,
  generateRandomTokenHex,
  normalizeAndValidateEmail,
  sha256Hex
} from './visitor-security.js';
import {
  DEFAULT_POST_URL,
  buildFinalFarewellEmail,
  buildOwnerTurnEmail,
  buildVisitorOptInEmail,
  buildVisitorTurnEmail,
  sendEmail
} from './email-service.js';

const IP_WINDOW_MS = 10 * 60 * 1000;
const IP_MAX_ATTEMPTS = 5;
const EMAIL_COOLDOWN_MS = 60 * 1000;

function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function renderStatusHtml({ title, heading, message, postUrl }) {
  const esc = (s) =>
    String(s)
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<style>
  :root { color-scheme: light dark; }
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; line-height: 1.7; max-width: 560px; margin: 48px auto; padding: 0 20px; color: #1f2937; background: #ffffff; }
  h1 { font-size: clamp(22px, 1.25rem + 0.8vw, 28px); color: #0f172a; margin-bottom: 12px; }
  a.btn { display: inline-block; margin-top: 16px; padding: 10px 18px; border-radius: 8px; background: #0f172a; color: #ffffff; text-decoration: none; font-weight: 600; }
  @media (prefers-color-scheme: dark) {
    body { background: #0f172a; color: #e2e8f0; }
    h1 { color: #f8fafc; }
    a.btn { background: #f8fafc; color: #0f172a; }
  }
</style>
</head>
<body>
  <h1>${esc(heading)}</h1>
  <p>${esc(message)}</p>
  <a class="btn" href="${esc(postUrl)}">Return to the Chessboard</a>
</body>
</html>`;
}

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
      const effectiveOnBeforeErase =
        typeof onBeforeErase === 'function'
          ? onBeforeErase
          : async (snapshot) => {
              if (snapshot.lastVisitorEmailVerified && snapshot.lastVisitorEmail) {
                const postUrl = this.env?.BLOG_POST_URL || DEFAULT_POST_URL;
                const farewell = buildFinalFarewellEmail({
                  postUrl,
                  san: result.san,
                  reason: result.outcome.reason,
                  winner: result.outcome.winner
                });
                await sendEmail(this.env, { to: snapshot.lastVisitorEmail, ...farewell });
              }
            };

      const resetResult = await this.resetToVanilla({ onBeforeErase: effectiveOnBeforeErase });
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

    // When the Owner (Black) replies and the match continues, notify verified last visitor
    if (side === 'b') {
      const [visitorEmail, visitorVerified] = await Promise.all([
        this.state.storage.get(STORAGE_KEYS.LAST_VISITOR_EMAIL),
        this.state.storage.get(STORAGE_KEYS.LAST_VISITOR_EMAIL_VERIFIED)
      ]);
      if (visitorVerified === true && typeof visitorEmail === 'string' && visitorEmail.length > 0) {
        const postUrl = this.env?.BLOG_POST_URL || DEFAULT_POST_URL;
        const turnMsg = buildVisitorTurnEmail({
          postUrl,
          san: result.san,
          moveCount: nextMoves.length
        });
        try {
          await sendEmail(this.env, { to: visitorEmail, ...turnMsg });
        } catch {
          // Do not fail a committed chess move on transient email provider errors
        }
      }
    }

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
    const ownerMagicToken = generateRandomTokenHex(32);
    const ownerMagicTokenHash = await sha256Hex(ownerMagicToken);

    await this.state.storage.put({
      [STORAGE_KEYS.LAST_VISITOR_EMAIL]: emailCheck.email,
      [STORAGE_KEYS.LAST_VISITOR_EMAIL_VERIFIED]: false,
      [STORAGE_KEYS.VISITOR_VERIFY_TOKEN_HASH]: verifyTokenHash,
      [STORAGE_KEYS.OWNER_MAGIC_TOKEN_HASH]: ownerMagicTokenHash
    });
    this._emailCooldownMap.set(emailHash, now);

    const origin = this.env?.PUBLIC_ORIGIN || ALLOWED_ORIGIN;
    const postUrl = this.env?.BLOG_POST_URL || DEFAULT_POST_URL;
    const verifyUrl = `${origin}/api/chess/verify-email?token=${verifyToken}`;
    const magicLinkUrl = `${origin}/api/chess/owner-auth?token=${ownerMagicToken}`;

    // Dispatch Owner turn alert + Visitor 1-click opt-in email (never block/revert committed move)
    const ownerEmail = this.env?.OWNER_EMAIL;
    const dispatches = [];
    if (typeof ownerEmail === 'string' && ownerEmail.trim().length > 0) {
      const ownerMsg = buildOwnerTurnEmail({
        postUrl,
        san: moveResult.san,
        moveCount: moveResult.state.moves.length,
        magicLinkUrl
      });
      dispatches.push(sendEmail(this.env, { to: ownerEmail.trim(), ...ownerMsg }));
    }
    const optInMsg = buildVisitorOptInEmail({
      postUrl,
      san: moveResult.san,
      verifyUrl
    });
    dispatches.push(sendEmail(this.env, { to: emailCheck.email, ...optInMsg }));
    await Promise.allSettled(dispatches);

    return {
      ...moveResult,
      optInPending: true
    };
  }

  /**
   * 1-click opt-in verification for the current active visitor's email.
   * Uses constant-time hash comparison and burns the token on success.
   */
  async verifyVisitorEmail({ token } = {}) {
    if (typeof token !== 'string' || !/^[0-9a-f]{64}$/i.test(token.trim())) {
      return { ok: false, status: 400, error: 'Verification link is invalid or expired.' };
    }
    const storedHash = await this.state.storage.get(STORAGE_KEYS.VISITOR_VERIFY_TOKEN_HASH);
    if (typeof storedHash !== 'string' || storedHash.length !== 64) {
      return { ok: false, status: 400, error: 'Verification link has already been used or expired.' };
    }

    const candidateHash = await sha256Hex(token.trim().toLowerCase());
    if (!constantTimeEqual(candidateHash, storedHash)) {
      return { ok: false, status: 400, error: 'Verification link is invalid or superseded by a newer move.' };
    }

    await this.state.storage.put(STORAGE_KEYS.LAST_VISITOR_EMAIL_VERIFIED, true);
    await this.state.storage.delete(STORAGE_KEYS.VISITOR_VERIFY_TOKEN_HASH);

    return { ok: true, status: 200 };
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

    if (request.method === 'GET' && url.pathname === '/api/chess/verify-email') {
      const token = url.searchParams.get('token') || '';
      const result = await this.verifyVisitorEmail({ token });
      const postUrl = this.env?.BLOG_POST_URL || DEFAULT_POST_URL;
      const html = result.ok
        ? renderStatusHtml({
            title: 'Notification Confirmed — Ephemeral Correspondence Chess',
            heading: 'You are opted in for the next reply',
            message:
              'When the blog author replies as Black, you will receive one email letting you know it is the Visitors\' turn. Your email address will be permanently erased as soon as the match concludes.',
            postUrl
          })
        : renderStatusHtml({
            title: 'Verification Unavailable — Ephemeral Correspondence Chess',
            heading: 'Verification link unavailable',
            message: result.error,
            postUrl
          });

      return new Response(html, {
        status: result.status,
        headers: {
          'content-type': 'text/html; charset=utf-8',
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
