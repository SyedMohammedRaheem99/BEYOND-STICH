import { NextResponse } from 'next/server';
import connectDB from '@/lib/mongodb';
import StoreSetting from '@/lib/models/StoreSetting';
import { getAdminFromRequest } from '@/lib/auth';

/**
 * Store-wide settings. Currently the Cash on Delivery advance.
 *
 * These values decide what a customer is charged, so everything here is
 * validated server-side and clamped to the same bounds as the schema. The
 * admin form is a convenience, not the guard.
 */

const DEFAULTS = { codAdvanceEnabled: false, codAdvanceAmount: 99 };

function buildPayload(body) {
  const amount = Number(body?.codAdvanceAmount);
  return {
    codAdvanceEnabled: body?.codAdvanceEnabled === true,
    codAdvanceAmount: Number.isFinite(amount) ? Math.round(amount) : NaN,
  };
}

/** Returns an error string, or null. */
function validate(payload) {
  if (!Number.isFinite(payload.codAdvanceAmount)) {
    return 'Enter the advance amount in rupees';
  }
  if (payload.codAdvanceAmount < 1 || payload.codAdvanceAmount > 5000) {
    return 'Advance must be between ₹1 and ₹5000';
  }
  return null;
}

// GET /api/settings
export async function GET(request) {
  if (!getAdminFromRequest(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    await connectDB();
    const row = await StoreSetting.findOne({ key: 'store' }).lean();
    // No row yet simply means nothing has been configured — the storefront
    // reads the same defaults, so the form shows what is actually in force.
    return NextResponse.json({ settings: { ...DEFAULTS, ...(row || {}) } });
  } catch (error) {
    console.error('[settings] GET error:', error);
    return NextResponse.json({ error: 'Failed to load settings' }, { status: 500 });
  }
}

// PUT /api/settings
export async function PUT(request) {
  if (!getAdminFromRequest(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const payload = buildPayload(await request.json());
    const error = validate(payload);
    if (error) return NextResponse.json({ error }, { status: 400 });

    await connectDB();

    // Upsert on the fixed key so a second settings row can never appear and
    // start disagreeing with the first.
    const settings = await StoreSetting.findOneAndUpdate(
      { key: 'store' },
      { $set: payload, $setOnInsert: { key: 'store' } },
      { new: true, upsert: true, runValidators: true }
    ).lean();

    // Worth a log line: this changes what customers are charged, and if a
    // COD advance appears or disappears unexpectedly this is the record of
    // who moved it and when.
    console.log(
      '[settings] COD advance now',
      payload.codAdvanceEnabled ? `ON at ₹${payload.codAdvanceAmount}` : 'OFF'
    );

    return NextResponse.json({ settings });
  } catch (error) {
    if (error?.name === 'ValidationError') {
      const first = Object.values(error.errors || {})[0];
      return NextResponse.json(
        { error: first?.message || 'Some values are not valid' },
        { status: 400 }
      );
    }
    console.error('[settings] PUT error:', error);
    return NextResponse.json({ error: 'Failed to save settings' }, { status: 500 });
  }
}
