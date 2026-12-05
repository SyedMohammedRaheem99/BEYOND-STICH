import { NextResponse } from 'next/server';
import connectDB from '@/lib/mongodb';
import Order from '@/lib/models/Order';
import { rateLimit, clientKey, tooManyRequests } from '@/lib/rateLimit';

// POST /api/orders/track  { orderNumber, contact }
// Guest order lookup. Requires the order number AND the email or phone used at
// checkout, so orders can't be enumerated by number alone.
export async function POST(request) {
  try {
    const { orderNumber, contact } = await request.json();

    if (typeof orderNumber !== 'string' || typeof contact !== 'string'
        || !orderNumber.trim() || !contact.trim()) {
      return NextResponse.json({ error: 'Enter your order number and email or phone' }, { status: 400 });
    }

    // Order number + contact is guessable at volume; this endpoint returns
    // customer PII, so cap the attempt rate.
    const wait = rateLimit('order-track', clientKey(request), 20, 15 * 60 * 1000);
    if (wait) return tooManyRequests(wait);

    await connectDB();

    const order = await Order.findOne({ orderNumber: orderNumber.trim().toUpperCase() }).lean();

    // Verify the contact matches (email OR phone) — same response for "not found"
    // and "wrong contact" so existence isn't leaked.
    const c = contact.trim().toLowerCase();
    const digits = contact.replace(/\D/g, '');
    const emailMatch = order?.email && order.email === c;
    const phoneMatch =
      order?.shippingAddress?.phone &&
      digits.length >= 6 &&
      order.shippingAddress.phone.replace(/\D/g, '') === digits;

    if (!order || !(emailMatch || phoneMatch)) {
      return NextResponse.json({ found: false, message: "We couldn't find an order matching those details." });
    }

    return NextResponse.json({
      found: true,
      order: {
        orderNumber: order.orderNumber,
        orderStatus: order.orderStatus,
        paymentStatus: order.paymentStatus,
        createdAt: order.createdAt,
        updatedAt: order.updatedAt,
        total: order.total,
        // "How much do I need at the door?" is the main reason someone
        // tracks a COD order. This endpoint picks its fields explicitly, so
        // the advance has to be named here or the page cannot show it.
        paymentMethod: order.paymentMethod,
        codAdvance: { amount: order.codAdvance?.amount || 0 },
        balanceDue: order.balanceDue || 0,
        trackingNumber: order.trackingNumber || '',
        items: (order.items || []).map((i) => ({
          name: i.name, size: i.size, color: i.color, quantity: i.quantity, image: i.image, segment: i.segment,
        })),
        city: order.shippingAddress?.city || '',
        state: order.shippingAddress?.state || '',
      },
    });
  } catch (error) {
    console.error('Order track error:', error);
    return NextResponse.json({ error: 'Could not look up your order right now.' }, { status: 500 });
  }
}
