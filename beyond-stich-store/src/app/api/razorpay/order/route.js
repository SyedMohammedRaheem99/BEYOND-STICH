import { NextResponse } from 'next/server';
import Razorpay from 'razorpay';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import connectDB from '@/lib/mongodb';
import PendingOrder from '@/lib/models/PendingOrder';
import { MAX_ITEMS, OrderError, repriceItems, computeTotals } from '@/lib/orderIntegrity';
import { validateDeliverable } from '@/lib/serviceability';
import { readMetaIdentifiers } from '@/lib/metaCapi';

// POST /api/razorpay/order
// Creates a real Razorpay order and returns the order_id for the frontend checkout.
//
// The amount is computed here from the cart contents, never taken from the
// request. The client used to send its own `total`, which with live keys would
// let anyone open devtools and pay ₹1 for a ₹1099 tee — the gateway would
// happily collect whatever amount the order was created for.
export async function POST(request) {
  try {
    // email is needed so first-order-only coupons resolve the same way here
    // as they will at order time — otherwise the amount charged by the
    // gateway could differ from the amount recorded on the order.
    const body = await request.json();
    const {
      items,
      couponCode = '',
      email = '',
      // Kept alongside the cart so the webhook can build a complete order
      // without the browser.
      shippingAddress = null,
      currency = 'INR',
      notes = {},
    } = body;

    if (!Array.isArray(items) || items.length === 0) {
      return NextResponse.json({ error: 'Your cart is empty' }, { status: 400 });
    }
    if (items.length > MAX_ITEMS) {
      return NextResponse.json({ error: 'Too many items in one order' }, { status: 400 });
    }

    // Checkout requires an account, and this must be refused BEFORE a
    // gateway order exists — the same reasoning as the serviceability check
    // below. Letting an unauthenticated request start a payment would mean
    // taking money for an order /api/orders will then refuse to create.
    let sessionUserId = null;
    try {
      const session = await getServerSession(authOptions);
      if (session?.user?.id) sessionUserId = session.user.id;
    } catch {
      // Fall through to the 401 rather than treating a failed session
      // lookup as a guest checkout.
    }

    if (!sessionUserId) {
      return NextResponse.json(
        { error: 'Please sign in to place your order.', code: 'AUTH_REQUIRED' },
        { status: 401 }
      );
    }

    await connectDB();

    // Check serviceability BEFORE creating the gateway order. Letting a
    // customer pay for an address we cannot reach means taking money we
    // then have to refund, which is far worse than refusing up front.
    if (shippingAddress?.pincode) {
      const deliveryError = await validateDeliverable(shippingAddress.pincode, {
        paymentMethod: 'online',
      });
      if (deliveryError) {
        return NextResponse.json({ error: deliveryError }, { status: 400 });
      }
    }

    // Same pricing rules as /api/orders: DB prices, server-side coupon
    // validation, and shipping as a business rule.
    let pricedItems;
    try {
      pricedItems = await repriceItems(items);
    } catch (err) {
      if (err instanceof OrderError) {
        return NextResponse.json({ error: err.message }, { status: 409 });
      }
      throw err;
    }

    const { total } = await computeTotals(pricedItems, couponCode, email);

    // Razorpay rejects anything under 100 paise (₹1).
    if (!Number.isFinite(total) || total < 1) {
      return NextResponse.json({ error: 'Invalid order total' }, { status: 400 });
    }

    const keyId = process.env.RAZORPAY_KEY_ID;
    const keySecret = process.env.RAZORPAY_KEY_SECRET;

    // If keys aren't configured, return a mock order so the UI can still be
    // exercised in development. Decided by server config only.
    if (!keyId || keyId === 'your_razorpay_key_id' || !keySecret) {
      return NextResponse.json({
        success: true,
        order: {
          id: `mock_order_${Math.floor(Math.random() * 1_000_000)}`,
          amount: Math.round(total * 100),
          currency,
          mock: true,
        },
      });
    }

    const razorpay = new Razorpay({ key_id: keyId, key_secret: keySecret });

    const order = await razorpay.orders.create({
      amount: Math.round(total * 100), // Razorpay works in paise
      currency,
      receipt: `rcpt_${Date.now()}`,
      notes,
    });

    // Stash the basket so the webhook can create the order if the customer's
    // browser never makes it back to /api/razorpay/verify — otherwise their
    // money is taken and no order exists. Razorpay's own `notes` field is far
    // too small to hold a cart.
    try {
      await PendingOrder.create({
        razorpayOrderId: order.id,
        items,
        shippingAddress: shippingAddress || null,
        email,
        couponCode,
        user: sessionUserId,
        capi: readMetaIdentifiers(request, body),
      });
    } catch (err) {
      // Don't block checkout: the browser path still works, this only costs
      // us the webhook safety net for this one order.
      console.error('[razorpay/order] could not save pending order', order.id, err);
    }

    return NextResponse.json({ success: true, order });
  } catch (error) {
    console.error('[razorpay/order] Error:', error);
    // A bad key surfaces as a 401 from Razorpay; pass that through so the
    // cause is obvious rather than a generic failure.
    const status = error?.statusCode === 401 ? 401 : 500;
    return NextResponse.json(
      { success: false, error: 'Payment initiation failed' },
      { status }
    );
  }
}
