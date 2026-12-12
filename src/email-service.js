/**
 * Transactional email transport & templates for Ephemeral Correspondence Chess.
 * Supports injected test senders (env.EMAIL_SENDER), Cloudflare Email Sending
 * (env.SEND_EMAIL), or an HTTP transactional email API (env.EMAIL_API_URL + env.EMAIL_API_KEY).
 * Never logs recipient addresses, tokens, or message bodies.
 */

export const DEFAULT_POST_URL = 'https://www.curatedtech.au/';
export const DEFAULT_FROM_EMAIL = 'chess@curatedtech.au';

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function wrapHtml(title, bodyHtml) {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1f2937;line-height:1.7;max-width:560px;margin:24px auto;padding:0 16px;">
${bodyHtml}
<hr style="border:none;border-top:1px solid #cbd5e1;margin:24px 0;">
<p style="font-size:13px;color:#64748b;">Ephemeral Correspondence Chess · Curated Tech Ideas</p>
</body>
</html>`;
}

export function buildOwnerTurnEmail({ postUrl = DEFAULT_POST_URL, san, moveCount, magicLinkUrl }) {
  const safeSan = escapeHtml(san);
  const actionUrl = magicLinkUrl || postUrl;
  const subject = `Your turn (Black): Visitors played ${san}`;
  const text = [
    `A blog visitor just played ${san} (move #${moveCount}) as White.`,
    '',
    `Open Owner Mode to make your reply (or concede):`,
    actionUrl,
    '',
    `This link is single-use. If 18 days pass with no reply, the match will auto-reset to vanilla and erase all email addresses.`
  ].join('\n');

  const html = wrapHtml(
    subject,
    `<h2 style="color:#0f172a;margin:0 0 12px;">Your turn (Black)</h2>
<p>A blog visitor just played <strong>${safeSan}</strong> (ply #${Number(moveCount)}) as White.</p>
<p><a href="${escapeHtml(actionUrl)}" style="display:inline-block;padding:10px 18px;background:#0f172a;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600;">Open Owner Mode &amp; Reply</a></p>
<p style="font-size:14px;color:#475569;">This sign-in link is single-use. If 18 days pass with no reply, the board automatically resets to vanilla and erases all email addresses.</p>`
  );

  return { subject, text, html };
}

export function buildVisitorOptInEmail({ postUrl = DEFAULT_POST_URL, san, verifyUrl }) {
  const safeSan = escapeHtml(san);
  const subject = `Confirm to be notified when the author replies to ${san}`;
  const text = [
    `Your move (${san}) for White has been locked in on Curated Tech Ideas.`,
    '',
    `Click once below if you want an email when the author plays Black's reply:`,
    verifyUrl,
    '',
    `If you did not make a chess move on ${postUrl}, simply ignore this email — you will never be contacted again, and all email addresses are permanently erased when the match ends.`
  ].join('\n');

  const html = wrapHtml(
    subject,
    `<h2 style="color:#0f172a;margin:0 0 12px;">Move locked in: ${safeSan}</h2>
<p>Your move for <strong>White (The Visitors)</strong> is live on the board.</p>
<p>Confirm your email below if you would like to be notified when the author replies:</p>
<p><a href="${escapeHtml(verifyUrl)}" style="display:inline-block;padding:10px 18px;background:#0f172a;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600;">Notify Me When the Author Replies</a></p>
<p style="font-size:14px;color:#475569;">If you did not make this move on <a href="${escapeHtml(postUrl)}">Curated Tech Ideas</a>, simply ignore this email. You will not be contacted again, and all email addresses are permanently erased when the match ends.</p>`
  );

  return { subject, text, html };
}

export function buildVisitorTurnEmail({ postUrl = DEFAULT_POST_URL, san, moveCount }) {
  const safeSan = escapeHtml(san);
  const subject = `It's your turn (White): The author replied ${san}`;
  const text = [
    `The blog author just replied with ${san} (ply #${moveCount}) as Black.`,
    '',
    `It is now the Visitors' turn (White). Visit the blog post to make the next move:`,
    postUrl,
    '',
    `Reminder: any human visitor may take the next White move, and all email addresses are permanently erased when the match concludes.`
  ].join('\n');

  const html = wrapHtml(
    subject,
    `<h2 style="color:#0f172a;margin:0 0 12px;">It is the Visitors' turn (White)</h2>
<p>The author replied with <strong>${safeSan}</strong> (ply #${Number(moveCount)}).</p>
<p><a href="${escapeHtml(postUrl)}" style="display:inline-block;padding:10px 18px;background:#0f172a;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600;">Make the Next Move</a></p>
<p style="font-size:14px;color:#475569;">Reminder: any human visitor can play White's next move. All email addresses are permanently erased when the match concludes.</p>`
  );

  return { subject, text, html };
}

function describeOutcome({ san, reason, winner }) {
  if (reason === 'checkmate') {
    const sideLabel = winner === 'w' ? 'The Visitors (White)' : 'The Author (Black)';
    return `${sideLabel} won by checkmate${san ? ` (${san})` : ''}.`;
  }
  if (reason === 'owner_concede') {
    return 'The Author (Black) conceded the match — victory to The Visitors (White).';
  }
  if (reason === 'owner_timeout') {
    return '18 days passed without a reply from the Author, ending the match automatically.';
  }
  if (reason === 'stalemate') return `The match ended in a draw by stalemate${san ? ` (${san})` : ''}.`;
  if (reason === 'insufficient_material') return 'The match ended in a draw by insufficient material.';
  if (reason === 'fifty_move_rule') return 'The match ended in a draw under the 50-move rule.';
  if (reason === 'threefold_repetition') return 'The match ended in a draw by threefold repetition.';
  return 'The match has concluded.';
}

export function buildFinalFarewellEmail({ postUrl = DEFAULT_POST_URL, san = null, reason, winner = null }) {
  const summary = describeOutcome({ san, reason, winner });
  const subject = 'Match concluded — board reset & email erased';
  const text = [
    summary,
    '',
    'In keeping with the Ephemeral Correspondence art piece, the chessboard has automatically reset to the opening position (move 1), and your email address has now been permanently erased from the server.',
    '',
    `Start a fresh match anytime: ${postUrl}`
  ].join('\n');

  const html = wrapHtml(
    subject,
    `<h2 style="color:#0f172a;margin:0 0 12px;">The match has concluded</h2>
<p>${escapeHtml(summary)}</p>
<p>The chessboard has automatically reset to the opening position (move 1), and <strong>your email address has now been permanently erased</strong> from the server.</p>
<p><a href="${escapeHtml(postUrl)}" style="display:inline-block;padding:10px 18px;background:#0f172a;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600;">Visit the Fresh Board</a></p>`
  );

  return { subject, text, html };
}

export function buildOwnerMagicLinkEmail({ postUrl = DEFAULT_POST_URL, magicLinkUrl }) {
  const subject = 'Owner Mode sign-in link — Ephemeral Correspondence Chess';
  const text = [
    'A fresh single-use Owner Mode sign-in link was requested for Ephemeral Correspondence Chess.',
    '',
    'Open Owner Mode:',
    magicLinkUrl,
    '',
    `If you did not request this link, you can safely ignore this email. Board: ${postUrl}`
  ].join('\n');

  const html = wrapHtml(
    subject,
    `<h2 style="color:#0f172a;margin:0 0 12px;">Owner Mode sign-in link</h2>
<p>A fresh single-use Owner Mode link was requested for <strong>Ephemeral Correspondence Chess</strong>.</p>
<p><a href="${escapeHtml(magicLinkUrl)}" style="display:inline-block;padding:10px 18px;background:#0f172a;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600;">Enter Owner Mode</a></p>
<p style="font-size:14px;color:#475569;">If you did not request this link, you can safely ignore this email.</p>`
  );

  return { subject, text, html };
}

export async function sendEmail(env, { to, subject, text, html }) {
  if (!to || typeof to !== 'string') {
    return { sent: false, reason: 'missing_recipient' };
  }
  const from = env?.FROM_EMAIL || DEFAULT_FROM_EMAIL;

  // 1. Injected sender (unit tests / custom adapter)
  if (typeof env?.EMAIL_SENDER === 'function') {
    await env.EMAIL_SENDER({ from, to, subject, text, html });
    return { sent: true, transport: 'injected' };
  }

  // 2. Cloudflare Email Sending binding (production)
  if (env?.SEND_EMAIL && typeof env.SEND_EMAIL.send === 'function') {
    await env.SEND_EMAIL.send({ from, to, subject, text, html });
    return { sent: true, transport: 'cloudflare_send_email' };
  }

  // 3. Generic transactional HTTP API fallback
  if (env?.EMAIL_API_URL && env?.EMAIL_API_KEY) {
    const fetcher = env.EMAIL_FETCH || fetch;
    const res = await fetcher(env.EMAIL_API_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${env.EMAIL_API_KEY}`
      },
      body: JSON.stringify({ from, to, subject, text, html })
    });
    if (!res.ok) {
      throw new Error(`Transactional email API returned HTTP ${res.status}`);
    }
    return { sent: true, transport: 'http_api' };
  }

  return { sent: false, reason: 'not_configured' };
}
