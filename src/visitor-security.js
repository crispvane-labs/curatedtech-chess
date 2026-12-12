/**
 * Security, Origin enforcement, email validation, hashing, and Cloudflare Turnstile
 * verification helpers for visitor move submissions.
 */

export const ALLOWED_ORIGIN = 'https://www.curatedtech.au';
export const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function isAllowedOrigin(request) {
  const origin = request.headers.get('origin');
  if (origin !== ALLOWED_ORIGIN) return false;
  const fetchSite = request.headers.get('sec-fetch-site');
  if (fetchSite && fetchSite !== 'same-origin') return false;
  return true;
}

export function normalizeAndValidateEmail(raw) {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Email address is required.' };
  }
  if (/[\r\n\0]/.test(raw)) {
    return { ok: false, error: 'Invalid email address format.' };
  }
  const email = raw.trim().toLowerCase();
  if (email.length < 5 || email.length > 254 || !EMAIL_REGEX.test(email)) {
    return { ok: false, error: 'Please enter a valid email address.' };
  }
  return { ok: true, email };
}

export async function sha256Hex(value) {
  const bytes = new TextEncoder().encode(String(value));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function generateRandomTokenHex(byteLength = 32) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function verifyTurnstileToken({
  token,
  secret,
  remoteIp = '',
  fetcher = fetch
}) {
  if (typeof token !== 'string' || token.trim().length < 10) {
    return { ok: false, error: 'Bot verification token is missing.' };
  }
  if (typeof secret !== 'string' || secret.trim().length === 0) {
    return { ok: false, error: 'Bot verification is not configured on the server.' };
  }

  const form = new URLSearchParams();
  form.set('secret', secret);
  form.set('response', token.trim());
  if (remoteIp) form.set('remoteip', remoteIp);

  try {
    const res = await fetcher(TURNSTILE_VERIFY_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form.toString()
    });
    if (!res.ok) {
      return { ok: false, error: 'Bot verification service unavailable.' };
    }
    const data = await res.json();
    if (data && data.success === true) {
      return { ok: true };
    }
    return { ok: false, error: 'Bot verification failed. Please retry.' };
  } catch {
    return { ok: false, error: 'Bot verification request failed.' };
  }
}
