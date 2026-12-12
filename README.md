# Ephemeral Correspondence Chess (`curatedtech-chess`)

A zero-dependency Cloudflare Worker + Durable Object (`MATCH_SINGLETON`) powering an ephemeral, long-distance correspondence chess match embedded inside a single living blog post on `https://www.curatedtech.au/`.

## Core Design Invariants

- **Visitors (White) vs. Author (Black):** First-come, first-served on White's turn; single-use prefetch-safe Magic Link (`GET` → `POST /api/chess/owner-auth` with `__Host-chess_owner` cookie) for Black.
- **Authoritative Server-Side FIDE Engine:** Full move legality, castling, en passant, promotions, SAN formatting, checkmate, stalemate, insufficient material, 50-move rule, and threefold repetition (`src/chess-engine.js`).
- **Atomic Turn Locking:** Single global Durable Object (`MatchSingletonDO`) serializes all moves (`409 Conflict` on concurrent race conditions).
- **18-Day Owner-Only Inactivity Alarm:** Armed only on Black's turn (`setAlarm(now + 18d)`), cancelled when Black replies (`deleteAlarm()`), so Visitors' turns wait indefinitely.
- **Pure Ephemerality & Zero-PII Minimization:** At most one visitor email stored at a time; opt-in verification required before reply alerts; Final Farewell Email dispatched right before `state.storage.deleteAll()` wipes every move, score, token, and email on match end. Worker trace logging is disabled (`observability.traces.enabled: false`).

## Local Verification & Preview

```bash
# Run all 32 unit tests + pre-deploy PII & config check
npm run verify

# Launch local Interactive Living Essay preview (http://127.0.0.1:8787/)
npm run preview
```

## Production Deployment Checklist

1. **Cloudflare Turnstile:**
   - Create a Managed/Invisible Turnstile widget for `www.curatedtech.au` in Cloudflare Dashboard.
   - Paste the **Site Key** into `data-turnstile-sitekey` in the Blogger post HTML.
   - Store the **Secret Key** as a Worker secret:
     ```bash
     npx wrangler secret put TURNSTILE_SECRET_KEY
     ```
2. **Email Authentication & Delivery (`curatedtech.au`):**
   - Ensure SPF, DKIM, and DMARC DNS records are configured and verified for `curatedtech.au`.
   - Bind Cloudflare Email Sending (`SEND_EMAIL`) in `wrangler.jsonc`, **or** configure a transactional HTTP email provider via secrets:
     ```bash
     npx wrangler secret put EMAIL_API_URL
     npx wrangler secret put EMAIL_API_KEY
     npx wrangler secret put FROM_EMAIL
     ```
3. **Owner & Post Secrets:**
   ```bash
   npx wrangler secret put OWNER_EMAIL
   npx wrangler secret put BLOG_POST_URL
   ```
4. **Pre-Deploy Audit & Worker Deploy:**
   ```bash
   npm run verify
   npx wrangler deploy
   ```
5. **Blogger Post, Privacy Policy & KV Pre-Warm:**
   - Paste the draft HTML into a new Blogger post on `https://www.curatedtech.au/` (verify `data-turnstile-sitekey` is populated) and publish.
   - Update your site's Blogger Privacy Policy static page (`/p/...`) to note transient single-email opt-in storage and automatic total erasure on match end.
   - Pre-warm Cloudflare KV translations for the published URL (without triggering AdSense traffic):
     ```bash
     node ../translate-worker/prewarm-cache.mjs --url "<published_post_url>" --langs zh-Hans,zh-Hant --delay-ms 5200
     ```
