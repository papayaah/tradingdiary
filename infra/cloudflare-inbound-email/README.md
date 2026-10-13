# TradingDiary inbound email worker

Receives mail addressed to `hello@tradingdiary.app` through Cloudflare Email
Routing and posts it to the app's `receive_email` endpoint. No Gmail OAuth,
IMAP, or SMTP passwords. The generic version lives in
`packages/react-engage/examples/cloudflare-email-worker`; this is the
tradingdiary-specific deployment copy.

## Prerequisites (already true for tradingdiary.app)

- Domain on Cloudflare with Email Routing enabled (MX → `route*.mx.cloudflare.net`).

## One-time setup

1. `npm install`
2. Authenticate: `export CLOUDFLARE_API_TOKEN=<token>` (or `wrangler login`).
3. Create retry storage and paste the returned id into `wrangler.toml`:
   `npx wrangler kv namespace create INBOUND_RETRY`
4. Generate the shared secret and set it on **both** sides with the same value:
   - App server: `ENGAGE_INBOUND_SECRET` in prod env, then restart the app.
   - Worker: `npx wrangler secret put ENGAGE_INBOUND_SECRET`
5. (Optional) set `FORWARD_TO` in `wrangler.toml` to a verified destination for backup copies.
6. `npm run check` then `npm run deploy`.
7. Cloudflare → Email Routing → route `hello@tradingdiary.app` **Send to Worker** → `tradingdiary-inbound-email`.
8. Send a test email to `hello@tradingdiary.app` and confirm it appears in the admin Inbox.
