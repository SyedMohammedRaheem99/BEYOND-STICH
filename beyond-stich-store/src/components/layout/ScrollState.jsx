'use client';

import { useEffect } from 'react';

/**
 * Publishes "the customer has started scrolling" as `data-scrolled` on
 * <html>, so CSS anywhere in the app can respond without every component
 * growing its own scroll listener.
 *
 * On a phone the announcement bar and the full-height navbar together hold
 * 92px of a 664px screen permanently — 14% of the viewport spent on a promo
 * line that has already been read and a logo nobody taps. Collapsing them
 * once scrolling begins gives 44px back to the product.
 */
export default function ScrollState() {
  useEffect(() => {
    const root = document.documentElement;
    let frame = 0;

    const apply = () => {
      frame = 0;
      const on = root.dataset.scrolled === '1';
      const y = window.scrollY;
      // Two thresholds, not one. The header animates its own height, which
      // moves the page slightly; a single threshold would let it flicker
      // on and off around that point.
      if (!on && y > 60) root.dataset.scrolled = '1';
      else if (on && y < 20) delete root.dataset.scrolled;
    };

    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(apply);
    };

    // A reload partway down a page starts already scrolled.
    apply();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      if (frame) cancelAnimationFrame(frame);
      delete root.dataset.scrolled;
    };
  }, []);

  return null;
}
