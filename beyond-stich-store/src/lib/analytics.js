'use client';

/**
 * Conversion tracking — GA4-format events pushed to `window.dataLayer`.
 *
 * The site's only job is to load GTM and push accurate events. GA4, the Meta
 * Pixel and Clarity are configured *inside* the GTM container, so no
 * measurement ID, pixel ID, `gtag.js` or `fbq` base code belongs in this
 * repo. Adding a provider is a change in GTM, not a deploy here.
 *
 * Nothing in this file throws. An ad blocker, a missing container or a
 * malformed product must never break add-to-cart or checkout: a dropped
 * analytics event costs a data point, a thrown one costs an order.
 *
 * Configure with:
 *   NEXT_PUBLIC_GTM_ID=GTM-XXXXXXX
 *
 * Absent simply means tracking is off, which is the correct state locally.
 */

const CURRENCY = 'INR';

/**
 * GA4 ecommerce events carry an `ecommerce` object and need the previous one
 * cleared first; everything else is a flat event. Listed explicitly so a new
 * event cannot silently pick the wrong shape.
 */
const ECOMMERCE_EVENTS = new Set([
  'view_item_list',
  'view_item',
  'add_to_cart',
  'remove_from_cart',
  'view_cart',
  'begin_checkout',
  'add_shipping_info',
  'add_payment_info',
  'purchase',
]);

/**
 * Every product identifier in every event is the product **slug**
 * (e.g. `unzip-white-oversized-tee`). It is the same value stored on order
 * lines and published in the Google Merchant feed, so GA4, the Meta catalogue
 * and the admin all refer to a product by one id.
 */
const itemId = (p) => p?.productSlug || p?.slug || p?.productId || p?._id;

/** GA4 item shape. One mapping here rather than at a dozen call sites. */
function toItem(product, extra = {}) {
  return {
    item_id: itemId(product),
    item_name: product.name,
    item_brand: 'Beyond Stich',
    item_category: product.segment,
    item_category2: product.productType,
    item_variant: [extra.size, extra.color].filter(Boolean).join(' / ') || undefined,
    price: Number(product.price) || 0,
    quantity: extra.quantity || 1,
  };
}

/** Back-compat alias — some call sites imported this name. */
export const toGaItem = toItem;

const mapItems = (items = []) =>
  items.map((i) => toItem(i, { size: i.size, color: i.color, quantity: i.quantity }));

/** A fresh id for de-duplicating a browser event against a server one. */
export const newEventId = () => {
  try {
    return crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  } catch {
    return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }
};

/**
 * Push one event to the dataLayer.
 *
 * `ecommerce: null` goes first on ecommerce events because GA4 merges rather
 * than replaces that object — without the reset, items from the previous
 * event leak into the next one.
 */
export function trackEcommerce(event, ecommerce, extra = {}) {
  try {
    if (typeof window === 'undefined') return;
    window.dataLayer = window.dataLayer || [];
    if (ECOMMERCE_EVENTS.has(event)) {
      window.dataLayer.push({ ecommerce: null });
      window.dataLayer.push({ event, ecommerce, ...extra });
    } else {
      window.dataLayer.push({ event, ...ecommerce, ...extra });
    }
  } catch {
    // Deliberately silent — see the module comment.
  }
}

/**
 * Kept so existing call sites read unchanged. `payload.ga` is already the
 * GA4 parameter object, which is exactly what the dataLayer wants.
 */
export function track(event, payload = {}) {
  trackEcommerce(event, payload.ga ?? {}, payload.extra ?? {});
}

// --- The funnel ----------------------------------------------------------

/** A grid of products was rendered (shop, segment, search results). */
export function trackViewItemList(items = [], listName = 'Shop') {
  if (!items.length) return;
  track('view_item_list', {
    ga: { item_list_name: listName, items: mapItems(items) },
  });
}

/** A product page was opened. */
export function trackViewItem(product) {
  if (!product) return;
  track('view_item', {
    ga: { currency: CURRENCY, value: Number(product.price) || 0, items: [toItem(product)] },
  });
}

/** A size was chosen and the product went into the bag. */
export function trackAddToCart(product, { size, color, quantity = 1 } = {}) {
  if (!product) return;
  track('add_to_cart', {
    ga: {
      currency: CURRENCY,
      value: (Number(product.price) || 0) * quantity,
      items: [toItem(product, { size, color, quantity })],
    },
  });
}

export function trackRemoveFromCart(item) {
  if (!item) return;
  track('remove_from_cart', {
    ga: {
      currency: CURRENCY,
      value: (Number(item.price) || 0) * (item.quantity || 1),
      items: [toItem(item, { size: item.size, color: item.color, quantity: item.quantity })],
    },
  });
}

/** The cart drawer was opened. */
export function trackViewCart(items = [], value = 0) {
  track('view_cart', { ga: { currency: CURRENCY, value, items: mapItems(items) } });
}

/**
 * Checkout was reached — the step ads optimise against most heavily.
 *
 * `user_data` is attached only once the customer has actually typed an email
 * or phone; GTM uses it for Meta advanced matching and never forwards it to
 * GA4.
 */
export function trackBeginCheckout(items = [], value = 0, { coupon, email, phone } = {}) {
  const user = userData({ email, phone });
  track('begin_checkout', {
    ga: { currency: CURRENCY, value, coupon: coupon || undefined, items: mapItems(items) },
    extra: user ? { user_data: user } : {},
  });
}

/** The address step was completed. */
export function trackAddShippingInfo(items = [], value = 0, tier = 'standard') {
  track('add_shipping_info', {
    ga: { currency: CURRENCY, value, shipping_tier: tier, items: mapItems(items) },
  });
}

/** The Razorpay modal opened, or COD was confirmed. */
export function trackAddPaymentInfo(value, paymentMethod, items = []) {
  track('add_payment_info', {
    ga: {
      currency: CURRENCY,
      value,
      payment_type: paymentMethod === 'cod' ? 'cod' : 'razorpay',
      items: mapItems(items),
    },
  });
}

/**
 * An order completed.
 *
 * Deliberately takes a payload built by the server
 * (`/api/orders/[orderNumber]/purchase-event`) rather than the browser cart:
 * the figures reported have to be what was actually charged, and that
 * endpoint also decides — once, atomically — whether this order has already
 * been counted.
 */
export function trackPurchase(purchase, extra = {}) {
  if (!purchase) return;
  trackEcommerce('purchase', { currency: CURRENCY, ...purchase }, extra);
}

/** A payment attempt failed or the modal was dismissed with an error. */
export function trackPaymentFailed(value, reason) {
  track('payment_failed', {
    ga: { currency: CURRENCY, value: Number(value) || 0 },
    extra: { error_reason: String(reason || 'unknown').slice(0, 140) },
  });
}

// --- Secondary signals ---------------------------------------------------

/** Lower-cased and trimmed here so hashing is consistent wherever it happens. */
function userData({ email, phone } = {}) {
  const out = {};
  if (email) out.email = String(email).trim().toLowerCase();
  if (phone) {
    const d = String(phone).replace(/\D/g, '');
    if (d.length === 10) out.phone = `+91${d}`;
    else if (d.length === 12 && d.startsWith('91')) out.phone = `+${d}`;
    else if (d) out.phone = `+${d}`;
  }
  return Object.keys(out).length ? out : null;
}

export function trackSearch(term) {
  if (!term) return;
  track('search', { ga: { search_term: term } });
}

export function trackSignUp(method = 'email') {
  track('sign_up', { ga: { method } });
}

export function trackLogin(method = 'email') {
  track('login', { ga: { method } });
}

export function trackAddToWishlist(product) {
  if (!product) return;
  track('add_to_wishlist', {
    ga: { currency: CURRENCY, value: Number(product.price) || 0, items: [toItem(product)] },
  });
}

/** A PIN code was checked on a product page — a strong intent signal. */
export function trackDeliveryCheck(pincode, serviceable) {
  track('delivery_check', { ga: { pincode, serviceable: Boolean(serviceable) } });
}
