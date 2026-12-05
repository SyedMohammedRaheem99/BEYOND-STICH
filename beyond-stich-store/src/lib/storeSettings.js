import connectDB from '@/lib/mongodb';
import StoreSetting from '@/lib/models/StoreSetting';

/**
 * Store-wide settings, read server-side.
 *
 * Every default here is the "do nothing unusual" option. A missing document,
 * a dropped connection or a malformed row must leave checkout behaving
 * exactly as it does today — the failure mode of a settings read must never
 * be "ask the customer for money".
 */
export const DEFAULT_SETTINGS = {
  codAdvanceEnabled: false,
  codAdvanceAmount: 99,
};

/** Clamp to the same bounds the schema enforces, so a hand-edited row cannot
 *  produce a charge outside what the admin form would ever allow. */
function sanitise(row) {
  const amount = Number(row?.codAdvanceAmount);
  return {
    codAdvanceEnabled: row?.codAdvanceEnabled === true,
    codAdvanceAmount:
      Number.isFinite(amount) && amount >= 1 && amount <= 5000
        ? Math.round(amount)
        : DEFAULT_SETTINGS.codAdvanceAmount,
  };
}

export async function getStoreSettings() {
  try {
    await connectDB();
    const row = await StoreSetting.findOne({ key: 'store' }).lean();
    if (!row) return { ...DEFAULT_SETTINGS };
    return sanitise(row);
  } catch (err) {
    console.error('[storeSettings] read failed, using defaults:', err.message);
    return { ...DEFAULT_SETTINGS };
  }
}

/**
 * The advance actually payable for a given order total — the single place
 * that answers "how much up front?".
 *
 * Returns 0 when the feature is off, and never returns more than the order
 * total: a ₹99 advance on an ₹80 order would ask for more than the thing
 * costs and leave a negative balance for the courier to collect.
 */
export function advanceFor(total, settings) {
  if (!settings?.codAdvanceEnabled) return 0;
  const amount = Number(settings.codAdvanceAmount) || 0;
  const orderTotal = Number(total) || 0;
  if (amount <= 0 || orderTotal <= 0) return 0;
  return Math.min(amount, orderTotal);
}
