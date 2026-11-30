import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import connectDB from '@/lib/mongodb';
import Order from '@/lib/models/Order';
import User from '@/lib/models/User';

/**
 * POST /api/orders/[orderNumber]/purchase-event
 *
 * Claims the right to report this order's `purchase` event exactly once, and
 * returns the figures to report. The confirmation page calls this instead of
 * building the event from the browser's cart.
 *
 * Why a claim rather than a flag the client sets afterwards: two tabs, or a
 * refresh landing mid-flight, would both pass a read-then-write check before
 * either had written, and GA4 would bank the revenue twice. The claim is a
 * single conditional update — `purchaseTracked: false` is part of the query —
 * so exactly one caller can win, and only the winner is told to push.
 *
 * Revenue is taken from the stored order, never from the client, for the same
 * reason the order total is re-priced server-side: what is reported has to be
 * what was actually charged.
 */

/** Only completed orders count as revenue. */
function eligibility(paymentMethod) {
  // Prepaid: the signature has been verified and the order marked paid.
  // `mock` is the local dev gateway and follows the same rule.
  if (paymentMethod === 'cod') {
    // COD is revenue once the order is accepted — there is no gateway step.
    // Anything cancelled or returned is not.
    return { orderStatus: { $nin: ['cancelled', 'returned'] } };
  }
  return { paymentStatus: 'paid', orderStatus: { $nin: ['cancelled', 'returned'] } };
}

/** GA4 item shape. `item_id` is the product slug everywhere — see analytics.js. */
function toItem(line) {
  return {
    item_id: line.productSlug,
    item_name: line.name,
    item_brand: 'Beyond Stich',
    item_category: line.segment || undefined,
    item_variant: [line.size, line.color].filter(Boolean).join(' / ') || undefined,
    price: Number(line.price) || 0,
    quantity: Number(line.quantity) || 1,
  };
}

/** Meta advanced matching wants E.164; the form collects ten digits. */
function toE164(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return undefined;
  if (digits.length === 10) return `+91${digits}`;
  if (digits.length === 12 && digits.startsWith('91')) return `+${digits}`;
  return `+${digits}`;
}

export async function POST(request, { params }) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { orderNumber } = await params;
    if (typeof orderNumber !== 'string' || !orderNumber.trim()) {
      return NextResponse.json({ error: 'Invalid order number' }, { status: 400 });
    }

    await connectDB();

    // Same ownership rule as the order detail route: by account id, or by the
    // account's email for orders placed before signing up.
    const account = await User.findById(session.user.id).select('email').lean();
    const identity = [{ user: session.user.id }];
    if (account?.email) identity.push({ email: account.email.toLowerCase() });

    const number = orderNumber.trim().toUpperCase();

    // Read first only to learn the payment method, which decides what
    // "completed" means. This read cannot grant anything on its own — the
    // claim below re-checks ownership and eligibility atomically.
    const existing = await Order.findOne({ orderNumber: number, $or: identity })
      .select('paymentMethod')
      .lean();

    if (!existing) {
      // Indistinguishable from "not yours", so this cannot be used to probe
      // for valid order numbers.
      return NextResponse.json({ error: 'Order not found' }, { status: 404 });
    }

    const claimed = await Order.findOneAndUpdate(
      {
        orderNumber: number,
        $or: identity,
        purchaseTracked: { $ne: true },
        ...eligibility(existing.paymentMethod),
      },
      { $set: { purchaseTracked: true } },
      { new: true }
    ).lean();

    // Already reported, or not yet a completed sale. Either way the browser
    // must not push anything.
    if (!claimed) {
      return NextResponse.json({ tracked: false });
    }

    return NextResponse.json({
      tracked: true,
      purchase: {
        transaction_id: claimed.orderNumber,
        value: Number(claimed.total) || 0,
        // GST is included in the displayed price, so there is no separate tax
        // component to report.
        tax: 0,
        shipping: Number(claimed.shipping) || 0,
        currency: 'INR',
        coupon: claimed.couponCode || undefined,
        items: (claimed.items || []).map(toItem),
      },
      extra: {
        event_id: `purchase_${claimed.orderNumber}`,
        payment_type: claimed.paymentMethod === 'cod' ? 'cod' : 'razorpay',
        user_data: {
          email: claimed.email ? String(claimed.email).trim().toLowerCase() : undefined,
          phone: toE164(claimed.shippingAddress?.phone),
        },
      },
    });
  } catch (error) {
    console.error('[purchase-event] error:', error);
    return NextResponse.json({ error: 'Could not record the purchase event' }, { status: 500 });
  }
}
