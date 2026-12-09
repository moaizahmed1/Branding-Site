# Branding-Site
This is the site made by Hassam Bhai

## Admin security

Generate both admin secrets randomly rather than choosing them:

```bash
openssl rand -hex 32   # run twice: one value for ADMIN_PASSWORD, one for ADMIN_SESSION_SECRET
```

`/admin` uses a single shared password with a signed, httpOnly session cookie (8 hours).
Log-in attempts are rate-limited (5 per 15 min per IP, 30 per 15 min overall). To sign every
session out at once, change `ADMIN_SESSION_VERSION` and redeploy.

**Recommended next step: 2FA / SSO.** A shared password is the weakest part of the admin area.
Before handling real customer data at scale, move to per-person sign-in with two-factor
authentication (for example an SSO provider or TOTP) and an audit trail of who changed what.

## Database

Enquiries are stored in Postgres (Neon). The schema lives in `db/migrations/*.sql` and is applied by:

```bash
npm run migrate   # reads DATABASE_URL from the environment or .env.local; safe to re-run
```

**Use Neon's DIRECT (non-pooler) connection string for migrations** (the host without `-pooler`;
Neon shows it as "Direct connection", and it's `DATABASE_URL_UNPOOLED` when added through Vercel).
The pooled string can't reliably run multi-statement migrations or hold the advisory lock the
runner uses. The running site can keep using the pooled `DATABASE_URL`.

Run it once against each database (local, preview, production) **before** the first request, and
again whenever a new file appears in `db/migrations/`. Applied files are tracked in the
`schema_migrations` table. The site no longer creates tables at request time.

In production `DATABASE_URL` is required: without it the contact form returns an error rather
than writing to the server's disk. The JSON-file fallback (`.data/`) is for local development only.

## Payments (Stripe, test mode)

Checkout is Stripe-hosted. The browser only sends a plan slug; prices live in Stripe and are looked up by lookup key.
The webhook is the source of truth for orders (they need Postgres, locally too); the success page is a courtesy.

### Test it locally

1. `cp .env.example .env.local`, then fill `STRIPE_SECRET_KEY` (a **test** key, `sk_test_...`) and `DATABASE_URL`.
2. `npm run migrate` (use Neon's direct, non-pooler URL), then `npm run stripe:setup` (creates the products and GBP prices; safe to re-run; refuses non-test keys).  `npm run stripe:check` compares Stripe's prices with the ones on the site (amounts are read from `content.ts`). Both scripts import `content.ts` directly, so they need Node 22.18 or newer (`.nvmrc` says 22; `engines` enforces it).
3. `stripe listen --forward-to localhost:3000/api/stripe/webhook`, and put the printed `whsec_...` in `STRIPE_WEBHOOK_SECRET`.
4. `npm run dev`, and pick a package. Test cards: `4242 4242 4242 4242` (success), `4000 0000 0000 9995` (declined), `4000 0025 0000 3155` (3D Secure).
5. Check: a one-off payment shows as **Paid** in `/admin/orders`; the Elite subscription shows **Active**; cancel it in the Stripe dashboard and it becomes **Canceled**; replay an event (`stripe events resend evt_...`) and nothing changes.

### TODO (out of scope for now)

- VAT / Stripe Tax and invoicing
- Terms, refund policy and privacy pages, plus consent checkboxes
- Customer emails beyond the owner notification
- Refund UI
- Live-mode keys and a go-live checklist
