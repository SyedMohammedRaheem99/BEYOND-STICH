import crypto from 'node:crypto';
import Order from '@/lib/models/Order';

/**
 * Meta Conversions API — server-side Purchase.
 *
 * Browser pixels miss a large share of purchases: ad blockers, iOS tracking
 * prevention, and the customer who pays then closes the tab before the
 * confirmation page loads. This sends the same Purchase from the server, and
 * Meta de-duplicates against the browser event using a shared `event_id`
 * (`purchase_<orderNumber>`, identical on both sides).
 *
 * Nothing here throws and nothing here blocks an order. A failed CAPI call
 * costs one attribution data point; an order that fails to complete because
 * analytics broke costs a sale.
 *
 * Configure with:
 *   META_CAPI_TOKEN        — server only, never NEXT_PUBLIC_
 *   META_PIXEL_ID          — the dataset id (defaults to the known pixel)
 *   META_GRAPH_VERSION     — pin the Graph API version
 *   META_TEST_EVENT_CODE   — set only while testing in Events Manager
 *   META_GRAPH_HOST        — test only; overrides the Graph endpoint
 *
 * Absent token means CAPI is off, which is the correct state locally.
 */

const PIXEL_ID = process.env.META_PIXEL_ID || '1475439291199046';

/**
 * Pinned deliberately. Meta supports a version for roughly two years and
 * changes behaviour between them, so an unpinned call can start failing on
 * their release schedule rather than ours. Bump it on purpose.
 *
 * Checked against Meta's changelog on 2026-12-05: v27.0 is current
 * (released 2026-11-04). The previous pin here, v21.0, expires on
 * 2027-01-21 — seven weeks out — after which every Purchase would have
 * silently started failing.
 */
const GRAPH_VERSION = process.env.META_GRAPH_VERSION || 'v27.0';

/**
 * Overridable so the payload can be asserted against a local mock in tests.
 * Production never sets it. Hashed identifiers must never be posted anywhere
 * but Meta, so this is deliberately not a value to point at a third party.
 */
const GRAPH_HOST = process.env.META_GRAPH_HOST || 'https://graph.facebook.com';

/** Meta wants SHA-256 hex of a normalised value. */
const sha256 = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');

/**
 * Normalisation rules are Meta's, and getting them wrong silently lowers
 * match quality rather than erroring — so each one is explicit.
 */
const norm = {
  email: (v) => String(v || '').trim().toLowerCase(),
  // Digits only, including country code: 9876543210 -> 919876543210.
  phone: (v) => {
    const d = String(v || '').replace(/\D/g, '');
    if (!d) return '';
    if (d.length === 10) return `91${d}`;
    return d.replace(/^0+/, '');
  },
  name: (v) => String(v || '').trim().toLowerCase(),
  city: (v) => String(v || '').trim().toLowerCase().replace(/\s+/g, ''),
  zip: (v) => String(v || '').trim().replace(/\s+/g, ''),
};

/** Hash only if there is something to hash — empty strings hurt match rate. */
const hashed = (value) => (value ? [sha256(value)] : undefined);

function buildUserData(order) {
  const addr = order.shippingAddress || {};
  const firstName = String(addr.fullName || '').trim().split(/\s+/)[0] || '';

  const data = {
    em: hashed(norm.email(order.email)),
    ph: hashed(norm.phone(addr.phone)),
    fn: hashed(norm.name(firstName)),
    ct: hashed(norm.city(addr.city)),
    zp: hashed(norm.zip(addr.pincode)),
    country: hashed('in'),
    // Never hashed — Meta matches these raw.
    client_ip_address: order.capi?.clientIp || undefined,
    client_user_agent: order.capi?.userAgent || undefined,
    fbp: order.capi?.fbp || undefined,
    fbc: order.capi?.fbc || undefined,
  };

  // Drop undefined keys so the payload stays clean in Events Manager.
  return Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined));
}

function buildCustomData(order) {
  const items = order.items || [];
  return {
    currency: 'INR',
    // Rupees, matching the browser event and what was actually charged.
    value: Number(order.total) || 0,
    order_id: order.orderNumber,
    content_type: 'product',
    // Same ids as every browser event: the product slug.
    content_ids: items.map((i) => i.productSlug).filter(Boolean),
    contents: items.map((i) => ({
      id: i.productSlug,
      quantity: Number(i.quantity) || 1,
      item_price: Number(i.price) || 0,
    })),
    num_items: items.reduce((n, i) => n + (Number(i.quantity) || 1), 0),
  };
}

/**
 * Send Purchase for an order, at most once.
 *
 * The claim is a conditional update with `capi.sent: false` in the query, so
 * the three paths that can finish an order — the browser's verify call, the
 * Razorpay webhook, and COD creation — can all call this and exactly one
 * will send. Any of them may arrive first, and the webhook may arrive after
 * the order already exists.
 *
 * Returns a short reason string, useful in logs and tests.
 */
export async function sendPurchaseToMeta(orderNumber, { reason = 'unknown' } = {}) {
  const token = process.env.META_CAPI_TOKEN;
  if (!token) return 'skipped: no token';
  if (!orderNumber) return 'skipped: no order number';

  try {
    // Claim first. Sending then marking would let two concurrent callers
    // both send before either had written.
    const order = await Order.findOneAndUpdate(
      {
        orderNumber,
        'capi.sent': { $ne: true },
        // Same definition of "a completed sale" the browser event uses.
        orderStatus: { $nin: ['cancelled', 'returned'] },
        $or: [{ paymentStatus: 'paid' }, { paymentMethod: 'cod' }],
      },
      { $set: { 'capi.sent': true, 'capi.sentAt': new Date() } },
      { new: true }
    ).lean();

    if (!order) return 'skipped: already sent or not a completed sale';

    const payload = {
      data: [
        {
          event_name: 'Purchase',
          event_time: Math.floor(
            new Date(order.createdAt || Date.now()).getTime() / 1000
          ),
          // Identical to the browser event, so Meta collapses the pair.
          event_id: `purchase_${order.orderNumber}`,
          action_source: 'website',
          event_source_url: `https://beyondstich.com/checkout/success?orderId=${order.orderNumber}`,
          user_data: buildUserData(order),
          custom_data: buildCustomData(order),
        },
      ],
    };

    // Only while testing from Events Manager; must be unset in production or
    // events land in the test stream instead of the real one.
    if (process.env.META_TEST_EVENT_CODE) {
      payload.test_event_code = process.env.META_TEST_EVENT_CODE;
    }

    const res = await fetch(
      `${GRAPH_HOST}/${GRAPH_VERSION}/${PIXEL_ID}/events?access_token=${encodeURIComponent(token)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }
    );

    const body = await res.json().catch(() => null);

    if (!res.ok) {
      // Release the claim so a later retry — a webhook redelivery, say — can
      // try again. Leaving it set would lose the conversion permanently.
      await Order.updateOne(
        { orderNumber },
        { $set: { 'capi.sent': false }, $unset: { 'capi.sentAt': '' } }
      ).catch(() => {});
      console.error(
        '[meta-capi] send failed',
        orderNumber,
        res.status,
        body?.error?.message || JSON.stringify(body)?.slice(0, 200)
      );
      return `failed: ${res.status}`;
    }

    console.log(
      '[meta-capi] sent',
      orderNumber,
      `via=${reason}`,
      `received=${body?.events_received ?? '?'}`
    );
    return 'sent';
  } catch (err) {
    // A thrown fetch (DNS, timeout) must not surface to the caller.
    await Order.updateOne(
      { orderNumber },
      { $set: { 'capi.sent': false }, $unset: { 'capi.sentAt': '' } }
    ).catch(() => {});
    console.error('[meta-capi] error', orderNumber, err.message);
    return `error: ${err.message}`;
  }
}

/**
 * Pull the Meta click identifiers out of a request.
 *
 * `_fbp` and `_fbc` are set by the pixel in the browser, so they arrive as
 * cookies. `_fbc` only exists if the visitor landed with an `fbclid`, so the
 * checkout page also forwards the raw `fbclid` and we build `_fbc` in Meta's
 * documented format when the cookie is missing.
 */
export function readMetaIdentifiers(request, body = {}) {
  const cookie = (name) => {
    try {
      return request.cookies?.get(name)?.value || undefined;
    } catch {
      return undefined;
    }
  };

  let fbc = cookie('_fbc') || body.fbc || undefined;
  const fbclid = body.fbclid;
  if (!fbc && fbclid) {
    // fb.<subdomain-index>.<creation-time-ms>.<fbclid>
    fbc = `fb.1.${Date.now()}.${fbclid}`;
  }

  const headers = request.headers;
  // Vercel sits behind a proxy, so the socket address is the proxy's.
  const forwarded = headers.get('x-forwarded-for') || '';
  const clientIp = forwarded.split(',')[0].trim() || headers.get('x-real-ip') || undefined;

  return {
    fbp: cookie('_fbp') || body.fbp || undefined,
    fbc,
    clientIp,
    userAgent: headers.get('user-agent') || undefined,
  };
}

export default sendPurchaseToMeta;
