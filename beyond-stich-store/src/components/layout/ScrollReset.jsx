'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';

/**
 * Put every forward navigation at the top of the new page, immediately.
 *
 * The App Router scrolls to the new segment only once that segment has
 * committed. With a `loading.js` boundary in play that is far too late: the
 * product page is replaced by the spinner, the document collapses from
 * ~8000px to ~2700px, and the browser clamps the current scroll offset to
 * the new maximum. Because the footer is the tallest thing left standing,
 * that clamped position *is* the footer — so tapping a product from a strip
 * showed the footer for ~400ms before the page hauled itself back up.
 *
 * Measured on an iPhone 13 against production, /shop -> product:
 *   t=60ms   scrollY 2023 of 2687  footer on screen
 *   t=300ms  scrollY 2023 of 2687  footer on screen
 *   t=500ms  scrollY 7358 of 8043  footer on screen
 *   t=2000ms scrollY 92            settled
 *
 * Scrolling here, in the capture phase of the click, happens before any of
 * that — the loading state renders at the top because the page is already
 * at the top.
 *
 * Deliberately driven by link clicks rather than by `useEffect` on
 * `pathname`: a pathname effect also fires on back/forward, where it would
 * fight the browser's scroll restoration and drop the customer at the top of
 * a page they had scrolled halfway down.
 */
export default function ScrollReset() {
  const pathname = usePathname();

  useEffect(() => {
    const onClick = (e) => {
      // Anything the app itself has already handled, and every click that
      // means "open elsewhere", is none of our business.
      if (e.defaultPrevented || e.button !== 0) return;
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;

      const anchor = e.target?.closest?.('a[href]');
      if (!anchor) return;
      if (anchor.target && anchor.target !== '_self') return;
      if (anchor.hasAttribute('download')) return;

      const href = anchor.getAttribute('href');
      // Same-origin, same-tab, real route changes only — not mailto:, tel:,
      // external links, or protocol-relative URLs.
      if (!href || !href.startsWith('/') || href.startsWith('//')) return;

      const url = new URL(href, window.location.origin);
      // An in-page anchor is a scroll *to* something; leave it alone.
      if (url.hash) return;
      // Re-tapping the page you are already on should not yank you upward.
      if (url.pathname === pathname) return;

      window.scrollTo(0, 0);
    };

    // Capture, so this runs before next/link's own navigation handler.
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, [pathname]);

  return null;
}
