# Beyond Stich: tracking implementation brief (for the coding agent)

**Site:** https://beyondstich.com · **Stack:** Next.js · **Payments:** Razorpay
**Goal:** install Google Tag Manager and push clean GA4-format ecommerce events to `window.dataLayer`. GA4, the Meta Pixel and Clarity are configured **inside GTM** by the marketing side. The site's job is only to load GTM and push accurate events.

---

## IDs

| What | Value | Where it goes |
|---|---|---|
| GTM container | `GTM-MCR3LVPM` | The website (only this one) |
| GA4 measurement ID | `G-QGXJ55VXEN` | Already inside GTM. **Do not add it to the site** |
| Meta Pixel ID | `1475439291199046` | Inside GTM. **Do not add `fbq` base code to the site.** Used server-side for CAPI (Part 4) |

### Do NOT
- Do not install `GTM-TWMR2PTJ`. It's a Google tag that GA4 auto-created, and installing it would double count.
- Do not add a gtag.js GA4 snippet or Meta Pixel base code directly. If any old GA, gtag or fbq code exists in the repo, **remove it** and list what you removed.
- Do not put any Meta access token or secret in client code.

---

## Part 1: Install GTM

Use the official Next.js package:

```bash
npm i @next/third-parties
```

**App Router** (`app/layout.tsx`):

```tsx
import { GoogleTagManager } from '@next/third-parties/google'

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      {process.env.NEXT_PUBLIC_GTM_ID && (
        <GoogleTagManager gtmId={process.env.NEXT_PUBLIC_GTM_ID} />
      )}
      <body>{children}</body>
    </html>
  )
}
```

**Pages Router**: put the same component in `pages/_app.tsx`.

- Env var: `NEXT_PUBLIC_GTM_ID=GTM-MCR3LVPM` (production). Leave it unset locally, or use it only for testing.
- **Don't load GTM on admin panel routes** (e.g. `/admin/**`). Admin activity must not pollute analytics. If the admin panel shares the root layout, add a condition based on the path.
- Route changes (client-side navigation) are handled in GTM with a History Change trigger plus GA4 enhanced measurement. **No manual page_view pushes are needed.**

---

## Part 2: dataLayer helper

Create `lib/analytics.ts` (or the equivalent):

```ts
type Item = {
  item_id: string        // product SKU/ID. Use the SAME id everywhere (needed later for the Meta catalogue)
  item_name: string
  item_variant?: string  // e.g. "Black / L"
  item_category?: string // e.g. "Oversized T-Shirts"
  price: number          // per unit, in RUPEES (not paise), number not string
  quantity: number
  item_brand?: string    // "Beyond Stich"
}

declare global { interface Window { dataLayer: Record<string, unknown>[] } }

export function trackEcommerce(
  event: string,
  ecommerce: Record<string, unknown>,
  extra: Record<string, unknown> = {}
) {
  if (typeof window === 'undefined') return
  window.dataLayer = window.dataLayer || []
  window.dataLayer.push({ ecommerce: null })               // clear previous ecommerce object (required by GA4)
  window.dataLayer.push({ event, ecommerce, ...extra })
}

export const newEventId = () =>
  (crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`)
```

Rules for every event:
- `currency: 'INR'` on every ecommerce object.
- **Amounts in rupees as numbers.** Razorpay amounts are in **paise**, so divide by 100.
- Every event gets an `event_id` in `extra` (Meta uses it to de-duplicate browser and server events).

---

## Part 3: events to push

| # | Event | When exactly | `ecommerce` payload |
|---|---|---|---|
| 1 | `view_item_list` | Shop or collection page renders a product grid (optional but useful) | `{ item_list_name, items[] }` |
| 2 | `view_item` | Product detail page loads (once per page view) | `{ currency, value: price, items: [item] }` |
| 3 | `add_to_cart` | Add to cart **succeeds** (after size is chosen and the cart updates) | `{ currency, value: price*qty, items: [item with variant + quantity] }` |
| 4 | `remove_from_cart` | Item removed from cart | same shape as add_to_cart |
| 5 | `view_cart` | Cart page or drawer opened | `{ currency, value: cart total, items[] }` |
| 6 | `begin_checkout` | Checkout page loads / checkout starts | `{ currency, value, coupon?, items[] }` |
| 7 | `add_shipping_info` | Address step completed | `{ currency, value, shipping_tier?, items[] }` |
| 8 | `add_payment_info` | Razorpay checkout modal is opened | `{ currency, value, payment_type: 'razorpay', items[] }` |
| 9 | **`purchase`** | **See the rules below** | see below |
| 10 | `payment_failed` (custom) | Razorpay `payment.failed` handler or modal dismissed with error | `{ currency, value }` plus `extra: { error_reason }` |

### `purchase`: strict rules (most important event)
1. Fire **only after the server has verified the Razorpay payment**: HMAC signature check of `razorpay_order_id|razorpay_payment_id` with the key secret, and the order marked **paid** in the DB. Never fire on the "Pay" button click or in the Razorpay `handler` before verification.
2. Fire on the **order confirmation / thank-you page**, using order data **fetched from the server** (not the client cart).
3. Fire **once per order**. Store a `purchase_tracked` flag on the order (preferred), or guard with `localStorage` keyed by order ID, so refreshing the page doesn't re-fire.
4. Payload:

```ts
trackEcommerce('purchase', {
  transaction_id: order.id,            // internal order ID (same one used in admin)
  value: order.totalPaid,              // rupees, number: what the customer actually paid
  tax: order.tax ?? 0,
  shipping: order.shippingFee ?? 0,
  currency: 'INR',
  coupon: order.couponCode ?? undefined,
  items: order.items.map(toItem),
}, {
  event_id: `purchase_${order.id}`,    // deterministic. The server-side CAPI event MUST use the same value
  user_data: {                         // for Meta advanced matching via GTM only (not sent to GA4)
    email: order.email?.trim().toLowerCase(),
    phone: order.phoneE164,            // e.g. +919876543210
  },
})
```

5. **If COD exists**, push `purchase` when a COD order is confirmed, with `payment_type: 'cod'` in `extra`. Tell us whether COD exists.

Also push `user_data` (email, phone) with `begin_checkout` once the customer has entered them, if available.

---

## Part 4: Meta Conversions API (server-side Purchase). Can be a second PR

Why: browser pixels miss a large share of purchases (ad blockers, iOS). The server event fills the gap, and Meta de-duplicates using `event_id`.

- Capture the `_fbp` and `_fbc` cookies (and `fbclid` from the URL if `_fbc` is missing) at checkout, and store them on the order, along with client IP and user agent.
- Trigger point: the Razorpay **verification handler**, and/or a **Razorpay webhook `payment.captured`** (preferred source of truth, because it also covers customers who close the tab). Send **once per order**.
- Endpoint: `POST https://graph.facebook.com/<current Graph API version>/1475439291199046/events?access_token=META_CAPI_TOKEN`
- Token: env var `META_CAPI_TOKEN` (generated by us in Events Manager → Settings → Conversions API). Server only.
- Body:

```json
{
  "data": [{
    "event_name": "Purchase",
    "event_time": 1764500000,
    "event_id": "purchase_<orderId>",
    "action_source": "website",
    "event_source_url": "https://beyondstich.com/order/<orderId>",
    "user_data": {
      "em": ["<sha256 of trimmed lowercase email>"],
      "ph": ["<sha256 of phone digits incl. country code, e.g. 919876543210>"],
      "fn": ["<sha256 lowercase first name>"],
      "ct": ["<sha256 lowercase city, no spaces>"],
      "zp": ["<sha256 pincode>"],
      "country": ["<sha256 of 'in'>"],
      "client_ip_address": "<ip>",
      "client_user_agent": "<ua>",
      "fbp": "<_fbp cookie>",
      "fbc": "<_fbc cookie>"
    },
    "custom_data": {
      "currency": "INR",
      "value": 1499,
      "order_id": "<orderId>",
      "content_type": "product",
      "content_ids": ["<item_id>"],
      "contents": [{ "id": "<item_id>", "quantity": 1, "item_price": 1499 }],
      "num_items": 1
    }
  }]
}
```

- For testing, add `"test_event_code": "<code from Events Manager → Test events>"` (remove it in production).
- Log failures. Never block order completion on a CAPI error.

---

## Acceptance checklist (report back on each)
- [ ] GTM loads on all public pages and **not** on admin pages. Check with Tag Assistant (tagassistant.google.com) in Preview mode.
- [ ] No other GA, gtag or fbq code left in the repo (list what was removed).
- [ ] Each event in the table fires once at the right moment, with correct rupee values, `currency: 'INR'`, and a consistent `item_id`.
- [ ] `purchase` fires only after server verification, once per order, and not on refresh.
- [ ] `event_id` for purchase = `purchase_<orderId>`.
- [ ] Deliverables: list of files changed, and where each event is pushed (file and function).

## Open questions to answer while implementing
1. App Router or Pages Router?
2. Is there COD, or prepaid only?
3. Product ID format (what you used as `item_id`) and variant format.
4. Is there a Razorpay webhook endpoint already?