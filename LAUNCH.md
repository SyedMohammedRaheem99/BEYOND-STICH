# Launch readiness — 2026-11-29

Checked against the **live site and live database**, not the source.

---

## The short answer

The store works. A customer can browse, register, sign in, pay and be
delivered to — **8 online payments have completed for real**, two of them in
the last 11 hours.

Nothing on this list blocks *opening the doors*. Three things block **running
paid campaigns**, and one of those will quietly corrupt your data from day one
if you skip it.

---

## Verified working

| Flow | Evidence |
|---|---|
| All pages load | `/`, `/shop`, `/track`, `/about`, `/contact`, `/returns`, `/privacy`, `/terms`, `/faq` → 200 |
| **Payments** | 8 orders `paymentMethod: online`, `paymentStatus: paid`, with real Razorpay IDs |
| Catalogue | 47 products, all active, **all with images**, 4,023 units in stock, none at zero |
| Delivery | Bengaluru + ring towns serviceable, COD on; Delhi/Mumbai correctly refused |
| Verification codes | Sending — three `sent` in the log |
| SEO | `robots.txt` correct, sitemap with 65 URLs, OG + Twitter tags present, Google feed live |
| Coupons | 5 active |

---

## Blockers for campaigns

### B1 — No analytics at all *(hard blocker)*

Neither GA4 nor the Meta Pixel is on the site. Confirmed by fetching the live
home page: zero `gtag`, zero `fbq`.

Without these you cannot see which ad produced a sale, Meta cannot optimise
delivery, and you cannot build retargeting audiences. **Spending on ads before
this is live is spending blind.** Setup steps are in §Setting up GA4 and Meta.

The code is already written and waiting — it just needs two IDs. `lib/analytics.js`
already fires `view_item`, `add_to_cart`, `begin_checkout`, `purchase` and the
rest; nothing new has to be built.

### B2 — Six ₹1 test orders are in live data *(do before, not after)*

```
BS-MX267DDN-I6NM   BS-MX24VXGB-CL9I   BS-MX03KDNW-ENTM
BS-MWU03YXT-1NOV   BS-MWSWY6DY-818F   BS-MWSVYO5P-JFDR
```

All `online / paid / ₹1`. Today they only make the dashboard look odd. **Once
the pixel is live they become a real problem**: Meta and GA4 learn your average
order value is ₹1 and optimise toward whoever buys cheapest. Garbage training
data on day one is hard to undo.

Delete them *before* the pixel goes on. They are real paid records, so it is
your call — but there is no reason to keep them.

### B3 — You can only deliver to Bengaluru *(decides your targeting)*

Serviceable: `560001–560999`, `561001–562999`. Everywhere else is refused.

If you run ads nationally, most of the spend reaches people who cannot buy.
Two options:

- **Geo-target Bengaluru only.** Cheapest, highest conversion, start here.
- **Open more PIN ranges** in Admin → Delivery first, only where a courier
  genuinely reaches.

Do not run national ads against Bengaluru-only delivery.

---

## Worth fixing before spending money

### W1 — Zero reviews

`reviews` approved: **0**. Cold traffic from an ad has never heard of you, and
an empty review section on every product is the single biggest conversion drag
on a new D2C store. You can now add reviews with photos in Admin → Reviews.

Use real ones from real buyers. Invented reviews are both dishonest and, under
the Consumer Protection Act, illegal in India.

### W2 — Order emails need the deploy

The `after()` fix is pushed but must be deployed, or order confirmations and
password resets keep silently failing. Verify after deploying by placing a test
order and checking `emaillogs`.

### W3 — `verify-live.mjs` reports a false failure

It reports `NEXT_PUBLIC_RAZORPAY_KEY_ID may be unset`. **It is set and working**
— proved by 8 completed payments. The script greps `/checkout` for an inlined
`rzp_` string, but Turbopack keeps it as a runtime lookup and the login gate
changed what that page serves. The check needs rewriting so it stops crying
wolf; a smoke test nobody trusts is worse than no smoke test.

---

## Setting up GA4 and Meta

Both IDs are **public** — they ship inside the page's JavaScript and anyone can
read them from your site. Unlike SMTP passwords or Razorpay secrets, it is fine
to paste these in chat.

### GA4 — about 10 minutes

1. Go to **analytics.google.com** → sign in with the Google account you want to
   own this long-term (use the brand account, not a personal one you might lose).
2. **Admin** (bottom left) → **Create** → **Account**.
   Account name: `Beyond Stich`. Accept the data-sharing defaults.
3. Property name: `Beyond Stich`, timezone **India**, currency **INR**.
   Currency matters — set it now or revenue reports are wrong for ever.
4. Business details: Retail/Ecommerce, size 1–10. Objective: *examine user
   behaviour* + *generate leads/sales*.
5. **Start collecting data** → choose **Web**.
   Website URL: `https://beyondstich.com`, stream name: `Beyond Stich Web`.
6. You land on the stream page. Copy the **Measurement ID** at the top right —
   it looks like `G-XXXXXXXXXX`.

That ID is what I need. Ignore the "install the tag" instructions — the code is
already in the site.

### Meta Pixel — about 10 minutes

1. Go to **business.facebook.com** → create a Business Portfolio if you do not
   have one (name it `Beyond Stich`).
2. **Business settings** → **Data sources** → **Datasets** (older accounts call
   this "Pixels") → **Add**.
3. Name it `Beyond Stich Pixel` → enter `https://beyondstich.com`.
4. When it offers an install method choose **Install code manually** — then
   close it. The code is already in the site.
5. The **Dataset/Pixel ID** is the long number shown next to the name, around
   15–16 digits.

That number is what I need.

> If you plan to run ads, also connect the pixel to your **Ad Account** under
> Business settings → Ad accounts → Data sources. Without that link the pixel
> collects data but your campaigns cannot optimise against it.

### Then

Send me both IDs. I will add them to Vercel for the store project
(`NEXT_PUBLIC_GA_MEASUREMENT_ID`, `NEXT_PUBLIC_META_PIXEL_ID`), redeploy, and
verify real events fire — `view_item`, `add_to_cart`, `begin_checkout` and
`purchase` — rather than just confirming the script loaded.

**They must be added before a redeploy, and a redeploy is required after
adding them** — `NEXT_PUBLIC_*` values are read at build time.

---

## Suggested order

1. **Deploy** what is already pushed (W2) — order emails are still failing.
2. **Delete the ₹1 orders** (B2) — before any pixel exists.
3. **Create GA4 + Meta** (B1), send me the IDs, I wire and verify them.
4. **Decide targeting** (B3) — Bengaluru-only, or open more PIN ranges.
5. **Collect real reviews** (W1) from your first genuine orders.
6. Then start spending.
