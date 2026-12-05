import mongoose from 'mongoose';

/**
 * Store-wide settings the owner controls, as a single document.
 *
 * A singleton rather than a key/value table: there are a handful of these,
 * they are read together on the checkout path, and one document is one round
 * trip. `key` is fixed to 'store' and unique, so a second row cannot appear
 * and start silently disagreeing with the first.
 */
const StoreSettingSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true, default: 'store' },

    /**
     * Cash on Delivery advance.
     *
     * When on, a COD customer pays a small amount up front through Razorpay
     * and the rest to the courier. It exists to filter out orders placed
     * casually and refused at the door, which cost the courier fee both ways.
     *
     * Default OFF. A missing or unreadable settings document must behave
     * exactly like today — asking a customer for money because a database
     * read failed is the one outcome worth engineering against.
     */
    codAdvanceEnabled: { type: Boolean, default: false },

    /**
     * Rupees taken up front. Bounded on purpose: zero would charge nothing
     * while still sending the customer through a payment flow, and a runaway
     * value would quietly turn COD into prepaid.
     */
    codAdvanceAmount: {
      type: Number,
      default: 99,
      min: [1, 'Advance must be at least ₹1'],
      max: [5000, 'Advance cannot exceed ₹5000'],
    },
  },
  { timestamps: true }
);

export default mongoose.models.StoreSetting ||
  mongoose.model('StoreSetting', StoreSettingSchema);
