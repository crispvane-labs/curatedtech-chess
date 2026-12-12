import { MatchSingletonDO } from './match-do.js';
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

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === 'GET' && url.pathname === '/api/chess/state') {
      const id = env.MATCH_SINGLETON.idFromName('global-match');
      const stub = env.MATCH_SINGLETON.get(id);
      const res = await stub.fetch(request);
      return new Response(res.body, {
        status: res.status,
        headers: securityHeaders({
          'content-type': res.headers.get('content-type') || 'application/json; charset=utf-8'
        })
      });
    }

    if (request.method === 'GET' && url.pathname === '/api/chess/verify-email') {
      const id = env.MATCH_SINGLETON.idFromName('global-match');
      const stub = env.MATCH_SINGLETON.get(id);
      const res = await stub.fetch(request);
      return new Response(res.body, {
        status: res.status,
        headers: securityHeaders({
          'content-type': res.headers.get('content-type') || 'text/html; charset=utf-8',
          'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'"
        })
      });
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

      const clientIp =
        request.headers.get('cf-connecting-ip') ||
        request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
        'unknown';

      const turnstile = await verifyTurnstileToken({
        token: payload?.turnstileToken,
        secret: env.TURNSTILE_SECRET_KEY,
        remoteIp: clientIp === 'unknown' ? '' : clientIp,
        fetcher: env.TURNSTILE_FETCH || fetch
      });

      if (!turnstile.ok) {
        return jsonResponse({ ok: false, error: turnstile.error }, 403);
      }

      const id = env.MATCH_SINGLETON.idFromName('global-match');
      const stub = env.MATCH_SINGLETON.get(id);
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
      const extraHeaders = {};
      const retryAfter = res.headers.get('retry-after');
      if (retryAfter) extraHeaders['retry-after'] = retryAfter;

      return new Response(res.body, {
        status: res.status,
        headers: securityHeaders({
          'content-type': res.headers.get('content-type') || 'application/json; charset=utf-8',
          ...extraHeaders
        })
      });
    }

    return jsonResponse({ error: 'Not Found' }, 404);
  }
};
