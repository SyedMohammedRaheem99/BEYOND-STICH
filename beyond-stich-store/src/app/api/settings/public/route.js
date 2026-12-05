import { NextResponse } from 'next/server';
import { getStoreSettings } from '@/lib/storeSettings';

/**
 * GET /api/settings/public
 *
 * The handful of settings the checkout page needs in order to describe
 * itself honestly — currently just whether a Cash on Delivery advance is
 * required and how much.
 *
 * Read-only, unauthenticated, and deliberately narrow: it returns only
 * fields that are already visible to any customer who reaches the payment
 * step. It is a convenience for the UI, never the enforcement — the amount
 * actually charged is decided again in /api/razorpay/order, which does not
 * read anything the browser sends.
 */
export async function GET() {
  const settings = await getStoreSettings();
  return NextResponse.json({
    codAdvanceEnabled: settings.codAdvanceEnabled,
    codAdvanceAmount: settings.codAdvanceAmount,
  });
}
