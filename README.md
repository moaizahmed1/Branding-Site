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
