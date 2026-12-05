/**
 * Bot protection for the routes that send email to an unverified address.
 *
 * Written after 37 bot accounts registered at roughly one an hour, each one
 * triggering a verification code to a scraped stranger's inbox. The cost is
 * not the junk rows: it is that unsolicited mail from beyondstich.com earns
 * spam complaints, and the first thing that breaks is real customers' codes
 * landing in spam.
 *
 * The existing per-IP rate limit could not help. The flood arrived about
 * once an hour from varying addresses, well under the 5/hour ceiling, and
 * lib/rateLimit.js is in-memory per serverless instance so each cold start
 * begins counting from zero anyway.
 *
 * Two independent layers, because they fail differently:
 *
 *  1. A honeypot field. Free, needs no account, and catches the naive
 *     form-filling bots that make up most of this traffic. A real customer
 *     never sees it; a bot fills every input it finds.
 *  2. Cloudflare Turnstile, verified here on the server. A token that is
 *     only checked in the browser is no check at all — the bot posts
 *     straight to the API.
 *
 * Configure with:
 *   NEXT_PUBLIC_TURNSTILE_SITE_KEY  — public, rendered in the widget
 *   TURNSTILE_SECRET_KEY            — server only, never NEXT_PUBLIC_
 */

const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/** The honeypot input's name. Innocuous enough that a bot will fill it. */
export const HONEYPOT_FIELD = 'company_website';

/**
 * True when the honeypot was filled, i.e. this is a bot.
 *
 * Checked before Turnstile because it costs nothing and needs no network
 * call — there is no reason to ask Cloudflare about a request that has
 * already identified itself.
 */
export function isHoneypotFilled(body = {}) {
  const v = body[HONEYPOT_FIELD];
  return typeof v === 'string' && v.trim().length > 0;
}

/**
 * Verify a Turnstile token with Cloudflare.
 *
 * Returns { ok, reason }.
 *
 * Fail-open when TURNSTILE_SECRET_KEY is absent: the keys are added in
 * Vercel after this ships, and a missing secret must not lock every
 * customer out of registering in the meantime. Once the secret is set the
 * check is strict — a missing or invalid token is refused.
 *
 * A Cloudflare outage also fails open, deliberately. Turning away real
 * signups because a third party is down costs more than the handful of bots
 * that would slip through during it; the honeypot still applies.
 */
export async function verifyTurnstile(token, { remoteIp } = {}) {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret) return { ok: true, reason: 'not-configured' };

  if (!token || typeof token !== 'string') {
    return { ok: false, reason: 'missing-token' };
  }

  try {
    const form = new URLSearchParams({ secret, response: token });
    if (remoteIp) form.set('remoteip', remoteIp);

    const res = await fetch(VERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form,
      // Cloudflare is normally fast; a hung call must not hold the request.
      signal: AbortSignal.timeout(5000),
    });

    const data = await res.json().catch(() => null);

    if (data?.success) return { ok: true, reason: 'verified' };

    return {
      ok: false,
      reason: Array.isArray(data?.['error-codes'])
        ? data['error-codes'].join(',')
        : 'rejected',
    };
  } catch (err) {
    console.error('[turnstile] verification unavailable:', err.message);
    return { ok: true, reason: 'verifier-unavailable' };
  }
}

/** The caller's IP, as seen through Vercel's proxy. */
export function clientIp(request) {
  const fwd = request.headers.get('x-forwarded-for') || '';
  return fwd.split(',')[0].trim() || request.headers.get('x-real-ip') || undefined;
}

/**
 * One call for a route that is about to send email to an unverified
 * address. Returns null when the request may proceed, or a string to log.
 */
export async function botCheck(request, body) {
  if (isHoneypotFilled(body)) return 'honeypot';

  const { ok, reason } = await verifyTurnstile(body?.turnstileToken, {
    remoteIp: clientIp(request),
  });
  return ok ? null : `turnstile:${reason}`;
}
