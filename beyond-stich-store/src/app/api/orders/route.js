import { NextResponse, after } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import connectDB from '@/lib/mongodb';
import Order from '@/lib/models/Order';
import User from '@/lib/models/User';
import Coupon from '@/lib/models/Coupon';
import { sendOrderConfirmation, sendNewOrderAlert } from '@/lib/email';
import { validateDeliverable } from '@/lib/serviceability';
import { sendPurchaseToMeta, readMetaIdentifiers } from '@/lib/metaCapi';
import { getStoreSettings, advanceFor } from '@/lib/storeSettings';
import {
  MAX_ITEMS,
  OrderError,
  isValidEmail,
  validateShippingAddress,
  pickShippingAddress,
  repriceItems,
  computeTotals,
  reserveStock,
  releaseStock,
} from '@/lib/orderIntegrity';

// GET /api/orders — fetch orders for the logged-in user
export async function GET(request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    await connectDB();

    const { searchParams } = new URL(request.url);
    const limit = parseInt(searchParams.get('limit')) || 20;

    // Match on email as well as user id. Orders placed before signing in — or
    // whenever the session cookie didn't ride along with the POST — have
    // user: null, and matching on id alone made them permanently invisible
    // here. The customer sees "no orders yet" for an order they just placed.
    const account = await User.findById(session.user.id).select('email').lean();
    const identity = [{ user: session.user.id }];
    if (account?.email) identity.push({ email: account.email.toLowerCase() });

    const orders = await Order.find({ $or: identity })
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean();

    return NextResponse.json({ orders });
  } catch (error) {
    console.error('Orders GET error:', error);
    return NextResponse.json({ error: 'Failed to fetch orders' }, { status: 500 });
  }
}

// POST /api/orders — create an order (guest or logged-in checkout).
// NOTE: payment is still mocked (paymentMethod: 'mock', paymentStatus: 'pending').
// When real Razorpay lands, verify the signature here before creating the order
// and set paymentStatus: 'paid'.
export async function POST(request) {
  try {
    const body = await request.json();
    const { items, shippingAddress, email, subtotal, discount = 0, shipping = 0, total, couponCode, paymentMethod: reqPaymentMethod } = body;

    if (!Array.isArray(items) || items.length === 0) {
      return NextResponse.json({ error: 'Your cart is empty' }, { status: 400 });
    }
    // Cap basket size: each line costs a DB lookup plus a stock update, so an
    // oversized payload would otherwise tie up the connection pool.
    if (items.length > MAX_ITEMS) {
      return NextResponse.json({ error: 'Too many items in one order' }, { status: 400 });
    }

    // Checkout requires an account. This is the real enforcement — the cart
    // drawer and the /checkout page both gate on the session too, but both
    // run in the browser and this endpoint is reachable directly.
    //
    // Why require it at all: a guest who mistypes their email gets no
    // confirmation and has no way to find their order, and the order is
    // attached to nothing. Signing in means a verified, reachable address
    // plus order history, tracking and saved addresses.
    let userId = null;
    try {
      const session = await getServerSession(authOptions);
      if (session?.user?.id) userId = session.user.id;
    } catch {
      // Fall through to the 401 below rather than treating a session
      // lookup failure as a guest checkout.
    }

    if (!userId) {
      return NextResponse.json(
        { error: 'Please sign in to place your order.', code: 'AUTH_REQUIRED' },
        { status: 401 }
      );
    }

    // Server-side address validation. The checkout page validates too, but the
    // API is reachable directly — and an unreachable phone or a malformed
    // pincode means a COD parcel that can't be delivered and can't be traced
    // back to a customer, at our cost.
    const addressError = validateShippingAddress(shippingAddress);
    if (addressError) {
      return NextResponse.json({ error: addressError }, { status: 400 });
    }
    if (email && !isValidEmail(email)) {
      return NextResponse.json({ error: 'Enter a valid email address' }, { status: 400 });
    }

    await connectDB();

    /**
     * When a COD advance is required, this route must not be a way around
     * it. It takes no payment at all, so a request posted straight here
     * with paymentMethod:'cod' would otherwise produce a confirmed COD
     * order with nothing collected — the exact outcome the advance exists
     * to prevent.
     *
     * COD then has to go through /api/razorpay/order, which charges the
     * advance and records it on the pending cart.
     */
    if (reqPaymentMethod === 'cod') {
      const settings = await getStoreSettings();
      if (settings.codAdvanceEnabled) {
        return NextResponse.json(
          {
            error: 'Cash on Delivery needs a small advance payment to confirm.',
            code: 'COD_ADVANCE_REQUIRED',
            codAdvanceAmount: settings.codAdvanceAmount,
          },
          { status: 409 }
        );
      }
    }

    // Two independent reads, so they go together rather than one after the
    // other. Placing a COD order is the slowest thing a customer waits on in
    // this app, and each Atlas round trip from India is real time on the
    // clock. Re-pricing runs even when delivery fails, which costs nothing —
    // it is a read, and the request is about to end anyway.
    //
    // Refuse addresses we can't actually reach. Checked here, not only in
    // the browser, because this endpoint is reachable directly — and an
    // accepted COD order for an unserviceable PIN code costs us the
    // courier's round trip and the customer their confidence.
    //
    // Re-price and stock-check every line against the database (see
    // src/lib/orderIntegrity.js). The client sends prices, but a tampered
    // request could otherwise buy a ₹799 tee for ₹1 — especially on COD,
    // where no payment gateway re-checks the amount.
    const [deliveryError, pricedResult] = await Promise.all([
      validateDeliverable(shippingAddress?.pincode, { paymentMethod: reqPaymentMethod }),
      repriceItems(items).then(
        (v) => ({ ok: true, value: v }),
        (e) => ({ ok: false, error: e })
      ),
    ]);

    if (deliveryError) {
      return NextResponse.json({ error: deliveryError }, { status: 400 });
    }

    let pricedItems;
    try {
      if (!pricedResult.ok) throw pricedResult.error;
      pricedItems = pricedResult.value;
    } catch (err) {
      if (err instanceof OrderError) {
        return NextResponse.json({ error: err.message }, { status: 409 });
      }
      throw err;
    }

    // Discounts and shipping are business rules, never client inputs.
    const {
      subtotal: serverSubtotal,
      discount: serverDiscount,
      shipping: serverShipping,
      total: serverTotal,
      appliedCouponCode,
    } = await computeTotals(pricedItems, couponCode, email);

    // Reserve stock BEFORE creating the order so concurrent checkouts for the
    // last tee can't both succeed.
    const soldOut = await reserveStock(pricedItems);
    if (soldOut) {
      return NextResponse.json(
        { error: `${soldOut.name} (${soldOut.size}) just sold out. Please review your cart.` },
        { status: 409 }
      );
    }

    let order;
    try {
      order = await Order.create({
        user: userId,
        email: email || '',
        items: pricedItems,
        shippingAddress: pickShippingAddress(shippingAddress),
        subtotal: serverSubtotal,
        discount: serverDiscount,
        shipping: serverShipping,
        total: serverTotal,
        couponCode: appliedCouponCode,
        paymentMethod: reqPaymentMethod || 'mock',
        // Never mark an order paid here. This route takes no payment: real
        // online payments are confirmed in /api/razorpay/verify after the
        // signature check. Trusting the client's paymentMethod meant an
        // "online" order was recorded as paid without a rupee changing hands.
        paymentStatus: 'pending',
        orderStatus: 'placed',
        capi: readMetaIdentifiers(request, body),
      });
    } catch (err) {
      // Don't strand the reserved stock if the order write fails.
      await releaseStock(pricedItems);
      throw err;
    }

    // Increment coupon usage. Only counts a coupon that actually applied.
    if (appliedCouponCode) {
      try {
        await Coupon.updateOne({ code: appliedCouponCode }, { $inc: { usedCount: 1 } });
      } catch (err) {
        console.error('[orders] coupon usage increment failed', appliedCouponCode, err);
      }
    }

    // Scheduled with after(): on a serverless platform the function is frozen
    // the moment the response is returned, which killed these sends mid-SMTP
    // handshake and logged them as "Greeting never received" or left them
    // "pending". after() hands the promise to waitUntil, so the invocation
    // stays alive until the mail is actually away. Still off the response
    // path, so the customer never waits on SMTP.
    if (order.email) {
      after(() =>
        sendOrderConfirmation(order).catch((err) =>
          console.error('[orders] confirmation email failed', order.orderNumber, err)
        )
      );
    }
    // Tell the owner an order arrived; otherwise they only find out by
    // opening the admin panel and looking.
    // COD has no gateway step, so the sale is complete at creation. Prepaid
    // orders are sent from the Razorpay verify handler and the webhook
    // instead; sendPurchaseToMeta refuses anything not yet paid, so calling
    // it here for an online order is a no-op rather than a wrong conversion.
    if (order.paymentMethod === 'cod') {
      after(() => sendPurchaseToMeta(order.orderNumber, { reason: 'cod-created' }));
    }

    after(() =>
      sendNewOrderAlert(order).catch((err) =>
        console.error('[orders] admin alert failed', order.orderNumber, err)
      )
    );

    return NextResponse.json({
      success: true,
      // Return the authoritative money values so the confirmation page shows
      // what was actually recorded, not the cart's possibly-stale figures.
      order: {
        orderNumber: order.orderNumber,
        createdAt: order.createdAt,
        paymentMethod: order.paymentMethod,
        codAdvancePaid: order.codAdvance?.amount || 0,
        balanceDue: order.balanceDue || 0,
        subtotal: order.subtotal,
        discount: order.discount,
        shipping: order.shipping,
        total: order.total,
        couponCode: order.couponCode || null,
      },
    }, { status: 201 });
  } catch (error) {
    console.error('Order CREATE error:', error);
    return NextResponse.json({ error: 'Failed to place order' }, { status: 500 });
  }
}
