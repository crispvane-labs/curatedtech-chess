import { MatchSingletonDO } from './match-do.js';

export { MatchSingletonDO };

function securityHeaders(extra = {}) {
  return {
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'cache-control': 'no-store',
    ...extra
  };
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

    return new Response(JSON.stringify({ error: 'Not Found' }), {
      status: 404,
      headers: securityHeaders({ 'content-type': 'application/json; charset=utf-8' })
    });
  }
};
