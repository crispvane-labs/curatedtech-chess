# AGENTS.md — Ephemeral Correspondence Chess Worker

Cloudflare Worker + Durable Object providing ephemeral long-distance correspondence chess for Curated Tech Ideas.

## Core Engineering & Governance Rules (Mandatory)

- **Zero-PII Hygiene:** Never commit Personal Identifying Information (PII) in source code, comments, docs, test fixtures, screenshots/image metadata, build artifacts, or commit messages. This includes personal legal names, personal emails, street addresses, phone numbers, local OS usernames or home-directory paths, personal analytics/account IDs, or secrets/tokens.
- **Commit Identity:** Use a neutral contributor name and a GitHub `noreply` email (e.g. `Crispvane Labs Contributors <contributors@users.noreply.github.com>`).
- **Minimal Permissions & Dependencies:** Keep runtime dependencies minimal or zero where possible; request only the narrowest permissions required for the single stated purpose.
- **Security & CI Hygiene:** Pin third-party GitHub Actions to full commit SHAs, keep secrets out of version control, and never add telemetry or tracking.
- **Documentation Integrity:** Preserve existing comments, docstrings, and licence headers unrelated to your change.
- **Before Opening a PR:** Run the repository's verification commands below and confirm a clean `git status` with no untracked build/test artifacts.

## Commands

```bash
npm test         # Runs Node 22 native test suite (test/*.test.mjs)
npm run check    # Runs pre-deploy PII & config check (scripts/pii-config-check.mjs)
npm run verify   # Runs both npm test and npm run check (required before PR)
npm run preview  # Starts local preview server (scripts/dev-preview.mjs)
```

## Repository-Specific Guidelines

- Keep the Worker zero-dependency ESM JavaScript compatible with Cloudflare Workers / Durable Objects (`wrangler.jsonc`).
- Never hardcode email credentials, Worker secrets, or personal domains/emails in source or config; keep `npm run check` passing cleanly.
