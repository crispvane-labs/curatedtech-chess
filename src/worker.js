import { MatchSingletonDO } from './match-do.js';
import { CHESS_WIDGET_JS } from './widget-bundle.js';
import {
  isAllowedOrigin,
  verifyTurnstileToken
} from './visitor-security.js';

export { MatchSingletonDO };

const MAX_BODY_BYTES = 4096;

function securityHeaders(extra = {}) {
  return {
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'cache-control': 'no-store',
    ...extra
  };
}

function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: securityHeaders({
      'content-type': 'application/json; charset=utf-8',
      ...extraHeaders
    })
  });
}

function passthroughResponse(res, extraHeaders = {}) {
  const headers = new Headers(
    securityHeaders({
      'content-type': res.headers.get('content-type') || 'application/json; charset=utf-8',
      ...extraHeaders
    })
  );
  const location = res.headers.get('location');
  if (location) headers.set('location', location);
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) headers.set('set-cookie', setCookie);
  const retryAfter = res.headers.get('retry-after');
  if (retryAfter) headers.set('retry-after', retryAfter);

  return new Response(res.body, {
    status: res.status,
    headers
  });
}

function getClientIp(request) {
  return (
    request.headers.get('cf-connecting-ip') ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'unknown'
  );
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === 'GET' && url.pathname === '/assets/chess-widget.js') {
      return new Response(CHESS_WIDGET_JS, {
        status: 200,
        headers: {
          'content-type': 'application/javascript; charset=utf-8',
          'x-content-type-options': 'nosniff',
          'cache-control': 'public, max-age=300'
        }
      });
    }

    const id = env.MATCH_SINGLETON.idFromName('global-match');
    const stub = env.MATCH_SINGLETON.get(id);

    if (request.method === 'GET' && url.pathname === '/api/chess/state') {
      const res = await stub.fetch(request);
      return passthroughResponse(res);
    }

    if (request.method === 'GET' && url.pathname === '/api/chess/verify-email') {
      const res = await stub.fetch(request);
      return passthroughResponse(res, {
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'"
      });
    }

    if (
      (request.method === 'GET' || request.method === 'POST') &&
      url.pathname === '/api/chess/owner-auth'
    ) {
      if (request.method === 'POST' && request.headers.get('origin') && !isAllowedOrigin(request)) {
        return jsonResponse({ ok: false, error: 'Unauthorized origin.' }, 403);
      }
      const res = await stub.fetch(request);
      return passthroughResponse(res, {
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'"
      });
    }

    if (request.method === 'POST' && url.pathname === '/api/chess/move/owner') {
      if (!isAllowedOrigin(request)) {
        return jsonResponse({ ok: false, error: 'Unauthorized origin.' }, 403);
      }
      const res = await stub.fetch(request);
      return passthroughResponse(res);
    }

    if (request.method === 'POST' && url.pathname === '/api/chess/concede') {
      if (!isAllowedOrigin(request)) {
        return jsonResponse({ ok: false, error: 'Unauthorized origin.' }, 403);
      }
      const res = await stub.fetch(request);
      return passthroughResponse(res);
    }

    if (request.method === 'POST' && url.pathname === '/api/chess/owner-magic-link') {
      if (!isAllowedOrigin(request)) {
        return jsonResponse({ ok: false, error: 'Unauthorized origin.' }, 403);
      }
      const doReq = new Request(url.toString(), {
        method: 'POST',
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ clientIp: getClientIp(request) })
      });
      const res = await stub.fetch(doReq);
      return passthroughResponse(res);
    }

    if (request.method === 'POST' && url.pathname === '/api/chess/move/visitor') {
      if (!isAllowedOrigin(request)) {
        return jsonResponse({ ok: false, error: 'Unauthorized origin.' }, 403);
      }

      const rawText = await request.text();
      if (rawText.length > MAX_BODY_BYTES) {
        return jsonResponse({ ok: false, error: 'Payload too large.' }, 413);
      }

      let payload;
      try {
        payload = JSON.parse(rawText);
      } catch {
        return jsonResponse({ ok: false, error: 'Invalid JSON payload.' }, 400);
      }

      const clientIp = getClientIp(request);
      const turnstile = await verifyTurnstileToken({
        token: payload?.turnstileToken,
        secret: env.TURNSTILE_SECRET_KEY,
        remoteIp: clientIp === 'unknown' ? '' : clientIp,
        fetcher: env.TURNSTILE_FETCH || fetch
      });

      if (!turnstile.ok) {
        return jsonResponse({ ok: false, error: turnstile.error }, 403);
      }

      const doReq = new Request(url.toString(), {
        method: 'POST',
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify({
          from: payload?.from,
          to: payload?.to,
          promotion: payload?.promotion ?? null,
          email: payload?.email,
          clientIp
        })
      });

      const res = await stub.fetch(doReq);
      return passthroughResponse(res);
    }

    return jsonResponse({ error: 'Not Found' }, 404);
  }
};
