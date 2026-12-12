/**
 * Local Interactive Living Essay preview server (127.0.0.1:8787).
 * Runs the real production Worker + MatchSingletonDO in-memory with a local
 * simulated Turnstile check and a live local email outbox so you can test
 * the entire end-to-end flow offline in a browser.
 */

import http from 'node:http';
import { MatchSingletonDO, OWNER_COOKIE_NAME } from '../src/match-do.js';
import worker from '../src/worker.js';

const PORT = Number(process.env.PORT || 8787);
const LOCAL_BASE = `http://127.0.0.1:${PORT}`;
const DEV_COOKIE_NAME = 'chess_owner_dev';

const store = new Map();
const outbox = [];

const mockState = {
  storage: {
    async get(k) { return store.get(k); },
    async put(k, v) {
      if (typeof k === 'string') store.set(k, v);
      else for (const [key, val] of Object.entries(k)) store.set(key, val);
    },
    async delete(k) { store.delete(k); },
    async deleteAll() { store.clear(); },
    async setAlarm() {},
    async deleteAlarm() {}
  }
};

const env = {
  OWNER_EMAIL: 'owner@example.invalid',
  FROM_EMAIL: 'chess@curatedtech.au',
  PUBLIC_ORIGIN: LOCAL_BASE,
  BLOG_POST_URL: `${LOCAL_BASE}/`,
  TURNSTILE_SECRET_KEY: 'local-dev-secret',
  TURNSTILE_FETCH: async () =>
    new Response(JSON.stringify({ success: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    }),
  EMAIL_SENDER: async (msg) => {
    outbox.unshift({ ...msg, at: new Date().toISOString() });
    if (outbox.length > 20) outbox.pop();
  }
};

const doInstance = new MatchSingletonDO(mockState, env);
env.MATCH_SINGLETON = {
  idFromName: () => 'global-match',
  get: () => doInstance
};

function renderPreviewHtml() {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Ephemeral Correspondence — Living Essay Preview</title>
<style>
  :root { color-scheme: light dark; }
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; max-width: 720px; margin: 32px auto; padding: 0 18px 64px; color: #1f2937; background: #ffffff; }
  h1 { font-size: clamp(24px, 1.35rem + 1.2vw, 34px); line-height: 1.28; font-weight: 700; color: #0f172a; margin-bottom: 12px; }
  h2 { font-size: clamp(19px, 1.05rem + 0.45vw, 22px); line-height: 1.38; font-weight: 700; color: #0f172a; margin-top: 32px; }
  p { font-size: clamp(16px, 0.95rem + 0.35vw, 18.5px); line-height: 1.75; margin: 0 0 16px; }
  hr { border: none; height: 2px; background: #94a3b8; margin: 28px 0; }
  .outbox { margin-top: 28px; padding: 14px; border: 1px dashed #94a3b8; border-radius: 10px; font-size: 14px; }
  .mail { padding: 10px; border-bottom: 1px solid #cbd5e1; }
  .mail:last-child { border-bottom: none; }
  pre { white-space: pre-wrap; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12.5px; margin: 6px 0 0; }
  @media (prefers-color-scheme: dark) {
    body { background: #020617; color: #e2e8f0; }
    h1, h2 { color: #f8fafc; }
    .mail { border-bottom-color: #334155; }
  }
</style>
</head>
<body>
  <h1>Ephemeral Correspondence: A Living Chess Match</h1>
  <p>This blog post is a single, long-distance correspondence chess match between anyone reading this page (White) and the blog author (Black). Any human visitor may play the next White move.</p>
  <p>Leave your email before moving to opt in to a reply alert. The moment the match concludes—by checkmate, draw, author concession, or 18 days of author silence—the board resets to move 1 and every email address is permanently erased.</p>

  <div id="curatedtech-chess-root" translate="no" data-dev-turnstile-token="local-preview-turnstile-token"></div>
  <script src="/assets/chess-widget.js"></script>

  <hr>
  <h2>Local Dev Outbox (Simulated Emails)</h2>
  <p>Emails dispatched by the local Worker appear here so you can click the Visitor 1-click opt-in link or Owner Magic Link directly.</p>
  <button type="button" id="refresh-outbox">Refresh Local Outbox</button>
  <div id="outbox" class="outbox">Loading…</div>

  <script>
    async function loadOutbox() {
      const box = document.getElementById('outbox');
      const res = await fetch('/__dev/outbox');
      const items = await res.json();
      box.replaceChildren();
      if (!items.length) {
        box.textContent = 'No emails sent yet. Make a White move above to trigger the Owner alert and Visitor opt-in email.';
        return;
      }
      for (const m of items) {
        const div = document.createElement('div');
        div.className = 'mail';
        const title = document.createElement('strong');
        title.textContent = m.subject + '  (To: ' + m.to + ')';
        const pre = document.createElement('pre');
        pre.textContent = m.text;
        div.append(title, pre);
        const urlMatch = String(m.text).match(/http:\\/\\/127\\.0\\.0\\.1:[0-9]+\\/api\\/chess\\/[^\\s]+/);
        if (urlMatch) {
          const a = document.createElement('a');
          a.href = urlMatch[0];
          a.textContent = 'Open link: ' + urlMatch[0];
          a.style.display = 'inline-block';
          a.style.marginTop = '6px';
          div.appendChild(a);
        }
        box.appendChild(div);
      }
    }
    document.getElementById('refresh-outbox').addEventListener('click', loadOutbox);
    loadOutbox();
    setInterval(loadOutbox, 2500);
  </script>
</body>
</html>`;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', LOCAL_BASE);

  if (req.method === 'GET' && url.pathname === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(renderPreviewHtml());
    return;
  }

  if (req.method === 'GET' && url.pathname === '/__dev/outbox') {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(outbox));
    return;
  }

  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const bodyBuf = Buffer.concat(chunks);

  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (typeof v === 'string') headers.set(k, v);
  }
  // Map local preview origin & HTTP dev cookie to production-hardened Worker expectations
  if (req.method === 'POST') {
    headers.set('origin', 'https://www.curatedtech.au');
    headers.set('sec-fetch-site', 'same-origin');
  }
  const rawCookie = headers.get('cookie');
  if (rawCookie && rawCookie.includes(`${DEV_COOKIE_NAME}=`)) {
    headers.set('cookie', rawCookie.replace(`${DEV_COOKIE_NAME}=`, `${OWNER_COOKIE_NAME}=`));
  }

  const workerReq = new Request(url.toString(), {
    method: req.method,
    headers,
    body: req.method === 'GET' || req.method === 'HEAD' ? undefined : bodyBuf
  });

  const workerRes = await worker.fetch(workerReq, env);
  const outHeaders = {};
  workerRes.headers.forEach((value, key) => {
    if (key.toLowerCase() === 'set-cookie') {
      outHeaders[key] = value
        .replace(`${OWNER_COOKIE_NAME}=`, `${DEV_COOKIE_NAME}=`)
        .replace(/;\s*Secure/gi, '');
    } else {
      outHeaders[key] = value;
    }
  });

  res.writeHead(workerRes.status, outHeaders);
  const buf = Buffer.from(await workerRes.arrayBuffer());
  res.end(buf);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Ephemeral Correspondence Chess local preview running at ${LOCAL_BASE}/`);
});
