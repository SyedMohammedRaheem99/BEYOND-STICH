# Plan — COD fix, COD advance payment, combo pricing

Written 2026-12-05. Investigated against the live code before writing.

---

## 1. The COD "initializing" bug — confirmed, small fix

### What is actually wrong

Two separate things, and only one of them is a bug.

**The message is wrong.** In `checkout/page.js`, `handlePay()` does this:

```
line 336   setStep(STEPS.PAYMENT);        ← unconditional
line 354   if (paymentMethod === 'cod') { ← the branch comes AFTER
```

`STEPS.PAYMENT` renders **"INITIALIZING SECURE GATEWAY…"**. So a COD customer —
who is not using a gateway at all — is told a payment gateway is starting, then
watches it sit there. For someone who deliberately chose *not* to pay online,
that reads like they are about to be charged.

**The wait is real, and mostly legitimate.** `POST /api/orders` makes these
round trips to MongoDB Atlas in sequence:

1. `getServerSession` 2. `connectDB` 3. `User.findById`
4. `validateDeliverable` 5. `repriceItems` 6. `computeTotals`
7. `reserveStock` 8. `Order.create`

That is real work — re-pricing every line against the database and reserving
stock is what stops a tampered cart buying a ₹1,299 tee for ₹1. On a cold
serverless start plus Atlas latency from India, a few seconds is honest.

### Fix

- Move `setStep(STEPS.PAYMENT)` **inside the online branch only**.
- Give COD its own step with honest copy: *"PLACING YOUR ORDER…"* and
  *"No payment is taken now — you pay on delivery."*
- Shave the avoidable latency: `getServerSession` is currently called **twice**
  (lines 26 and 84) and `connectDB` **twice** (lines 31 and 110). Call each
  once.

**Size: S.** Low risk, visible immediately.

---

## 2. COD advance payment (₹99)

### Why this is worth doing

COD is where Indian D2C bleeds money: orders placed casually, refused at the
door, and you pay courier both ways. A small advance filters out the
not-really-interested without blocking genuine COD customers.

### How it would work

1. Customer picks COD, sees: *"Pay ₹99 now to confirm. ₹2,301 on delivery."*
2. The ₹99 goes through the **existing** Razorpay flow — no new integration.
3. On successful verification, the order is created as COD with the advance
   recorded.
4. The balance is what the courier collects.

### What it touches

| Area | Change |
|---|---|
| `Order` model | `codAdvance { amount, paid, paymentId, razorpayOrderId }`, `balanceDue` |
| Checkout | COD branch routes through Razorpay for the advance, then creates the order |
| `/api/razorpay/verify` | Must handle "this payment is a COD advance", not a full payment |
| Admin order view | Show **₹99 paid · ₹2,301 due on delivery** |
| Admin settings | The ₹99 must be editable, and switchable off entirely |
| Invoice / emails | State both amounts clearly |
| Refunds | Cancelling a confirmed COD order means refunding the advance |

### Decisions needed

- **Is the ₹99 part of the total or on top?** It must be *part* — customer pays
  ₹99 now, ₹2,301 later, total unchanged at ₹2,400. Charging it on top is a
  price rise customers will read as a scam.
- **Refundable on cancellation?** My recommendation: yes, refund it if *you*
  cancel or cannot deliver; keep it if the customer refuses the parcel. That is
  the whole point of the deposit. This needs to be stated in your Returns page
  or it is not enforceable.
- **Flat ₹99 or percentage?** Flat is simpler to explain. A percentage protects
  you better on a ₹5,000 order. Recommend flat to start, with the field able to
  hold either later.

**Important interaction:** the analytics `purchase` value must stay the **full
order total**, not ₹99 — otherwise GA4 and Meta learn your average order value
is ₹99 and optimise toward the cheapest buyers. The `purchase-event` endpoint
already reads `order.total`, so this is a "don't break it" note, not new work.

**Size: M.** No new payment integration, but it touches the money path, the
admin, emails and refunds.

---

## 3. Combo / bundle pricing

### What you described

Three tees that would cost ₹3,000 are sold together for ₹2,400, applied
automatically at checkout, with the amount set by you.

### Where it has to live

`lib/orderIntegrity.js` → `computeTotals()`. That function is the **single
server-side authority on money** — it re-prices every line, applies the coupon
and decides shipping. A combo discount applied anywhere else (in the cart UI,
say) would be a number the browser claims, and the server would overwrite it.

### Model

A `Bundle` collection, admin-managed like Segments and Banners:

| Field | Meaning |
|---|---|
| `name` | "Any 3 tees for ₹2,400" |
| `quantity` | 3 |
| `bundlePrice` | 2400 |
| `scope` | all products / one segment / one tag |
| `active`, `startsAt`, `endsAt` | same scheduling as banners |

### Mechanics

- Cart has ≥ 3 eligible items → the **3 highest-priced** eligible items are
  replaced by the bundle price. Highest-priced, not lowest, so the customer
  gets the bigger saving and never feels cheated by the maths.
- 6 eligible items → two bundles. 7 → two bundles plus one at normal price.
- Leftover items price normally.
- Shown as a line: *"Any 3 for ₹2,400 — you save ₹600."*

### The decision that matters most

**Does a combo stack with a coupon?** Three options:

1. **Best of the two** (recommended) — apply whichever saves more, never both.
   Protects margin and is easy to explain: *"Your 3-for-₹2,400 saved more than
   WELCOME25, so we applied that."*
2. **Stack** — both apply. Risk: a 3-for-₹2,400 plus 25% off is ₹1,800 for
   three tees, which may be below cost.
3. **Combo blocks coupons entirely.**

I recommend **best-of-one**, configurable later if you want.

**Size: M.** The engine is contained; the admin UI and the cart display are the
bulk of it.

---

## Order of work

1. **COD bug** (S) — ship on its own, it is visibly wrong today.
2. **Combo pricing** (M) — raises average order value, which is what you want
   before spending on ads.
3. **COD advance** (M) — the most moving parts, and it changes what customers
   are asked to do at the most delicate moment. Worth doing after you have seen
   real COD behaviour for a week or two.

That ordering is a recommendation, not a constraint.

---

## What I need from you before starting

1. Combo: **best-of-one** with coupons — agreed?
2. Combo: first bundle's numbers — quantity, price, and whether it is all
   products or one segment.
3. COD advance: refundable if you cancel, kept if the customer refuses — agreed?
4. COD advance: flat ₹99 for every order regardless of size — agreed?
