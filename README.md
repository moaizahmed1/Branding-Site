# Branding-Site
This is the site made by Hassam Bhai

## Admin security

`/admin` uses a single shared password with a signed, httpOnly session cookie (8 hours).
Log-in attempts are rate-limited (5 per 15 min per IP, 30 per 15 min overall). To sign every
session out at once, change `ADMIN_SESSION_VERSION` and redeploy.

**Recommended next step: 2FA / SSO.** A shared password is the weakest part of the admin area.
Before handling real customer data at scale, move to per-person sign-in with two-factor
authentication (for example an SSO provider or TOTP) and an audit trail of who changed what.
