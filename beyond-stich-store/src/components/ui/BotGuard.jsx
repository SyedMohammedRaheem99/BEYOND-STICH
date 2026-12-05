'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * Bot protection for a form that causes an email to be sent.
 *
 * Renders two things: a Cloudflare Turnstile widget, and a honeypot input a
 * human never sees. The parent passes both back to the API, where
 * lib/turnstile.js does the real check — a token validated only in the
 * browser is worthless, since a bot posts straight to the endpoint.
 *
 * With no site key configured this renders only the honeypot and reports an
 * empty token. That is deliberate: the server fails open on a missing
 * secret, so the form keeps working between this shipping and the keys
 * being added in Vercel.
 */

const SCRIPT_SRC =
  'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

export const HONEYPOT_FIELD = 'company_website';

export default function BotGuard({ onToken, honeypotRef }) {
  const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
  const holder = useRef(null);
  const widgetId = useRef(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!siteKey || !holder.current) return;

    let cancelled = false;

    const render = () => {
      if (cancelled || !holder.current || widgetId.current !== null) return;
      try {
        widgetId.current = window.turnstile.render(holder.current, {
          sitekey: siteKey,
          theme: 'dark',
          callback: (token) => onToken?.(token),
          // A token is single-use and expires; re-running keeps a slow
          // form-filler from submitting a stale one.
          'expired-callback': () => {
            onToken?.('');
            try { window.turnstile.reset(widgetId.current); } catch {}
          },
          'error-callback': () => {
            // The server fails open when Cloudflare is unreachable, so the
            // customer must not be stuck behind a widget that never loads.
            setFailed(true);
            onToken?.('');
          },
        });
      } catch {
        setFailed(true);
      }
    };

    if (window.turnstile?.render) {
      render();
      return () => { cancelled = true; };
    }

    const existing = document.querySelector(`script[src="${SCRIPT_SRC}"]`);
    const script = existing || document.createElement('script');
    if (!existing) {
      script.src = SCRIPT_SRC;
      script.async = true;
      script.defer = true;
      document.head.appendChild(script);
    }
    script.addEventListener('load', render);
    script.addEventListener('error', () => setFailed(true));

    return () => {
      cancelled = true;
      script.removeEventListener('load', render);
      try {
        if (widgetId.current !== null) window.turnstile.remove(widgetId.current);
      } catch {
        // Already gone — nothing to clean up.
      }
      widgetId.current = null;
    };
  }, [siteKey, onToken]);

  return (
    <>
      {/*
        The honeypot. Hidden from sight AND from screen readers and the tab
        order, so no real person can reach it by any route — but it is a
        normal input in the DOM, which is all a form-filling bot looks at.
        `display: none` alone is skipped by some bots, so this uses the
        off-screen technique instead.
      */}
      <div aria-hidden="true" style={{ position: 'absolute', left: '-9999px', top: 'auto', width: '1px', height: '1px', overflow: 'hidden' }}>
        <label htmlFor={HONEYPOT_FIELD}>Leave this field empty</label>
        <input
          id={HONEYPOT_FIELD}
          name={HONEYPOT_FIELD}
          type="text"
          ref={honeypotRef}
          tabIndex={-1}
          autoComplete="off"
          defaultValue=""
        />
      </div>

      {siteKey && !failed && (
        <div ref={holder} style={{ marginTop: '4px' }} />
      )}
    </>
  );
}
