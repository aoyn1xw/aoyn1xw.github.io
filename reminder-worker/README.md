# CS50x reminder Worker

Independent of the commission Worker. No real Telegram send is needed to develop
or test this feature. The configured endpoint is
`https://portfolio-cs50-reminder.ayon1xw.workers.dev/remind`. An empty endpoint
disables the button with an explanation; missing server secrets fail closed.

## Design and limits

`POST /remind` requires an exact allowlisted Origin, `X-CS50-Reminder: 1`, no
query string and an empty body. `OPTIONS` only handles the corresponding CORS
preflight. No request can supply message text, a destination, a visitor ID or a
rate-limit key. Only the fixed plain-text message in `src/index.js` is sent.

Every request routes to the **same** SQLite-backed Durable Object named
`cs50-reminder-global-v1`. A synchronous SQL transaction prunes expired entries,
checks a keyed hash of Cloudflare's source IP, checks the global count, and
reserves a slot. Storage is synced **before** Telegram I/O. There is no automatic
retry or refund, even after a timeout, failure, restart or uncertain delivery.
This enforces one attempt per source IP and five attempts globally in **any
rolling 24 hours**, which is stricter than a calendar-day maximum and avoids
midnight bursts. An alarm removes expired records; delivery delays may delay
physical deletion. At most five visitor hashes and expiry times are retained.

The HMAC-SHA256 key is a secret; raw IPs never enter storage, Telegram messages,
responses or application logs. Invocation logging is intentionally disabled to
avoid capturing network metadata. Cloudflare still processes network data.
Missing secrets, binding or storage failures fail closed. Telegram responses and
credentials are never returned to visitors. Telegram has an eight-second timeout;
redirects are not followed. The frontend has a twelve-second timeout.

IP-based limits treat shared networks as one visitor; changing IP can evade that
individual limit but cannot evade the five-attempt global cap. CORS is a browser
restriction, not authentication: scripts can forge Origin. The fixed global cap
bounds notification spam, but a caller can exhaust the budget and deny reminders.
Do not shard, rename or delete the object, remove its data, or run multiple
independent deployments for the same feature: those actions reset/split the cap.
Keep the hash secret stable; rotating it resets visitor identity but not the
global count. Do not proxy through untrusted Workers that can alter the trusted
`CF-Connecting-IP` header. Do not use `X-Forwarded-For` as a fallback.

## Safe local development

From the repository root:

```sh
corepack pnpm install --frozen-lockfile
node scripts/dev-cs50.mjs
# In a second terminal:
corepack pnpm dev
```

Temporarily set `public/cs50-reminder.json` to:

```json
{ "endpoint": "http://127.0.0.1:8787/remind" }
```

Reload the page. The local Miniflare service uses dummy credentials and mocks
**all** outbound requests, so it cannot send real Telegram messages. Its SQLite
storage is ephemeral; restart to reset local limits. Restore the deployed HTTPS
endpoint before committing. No local secrets are needed. Miniflare is development-only,
uses the real Workers/SQLite runtime, and adds no frontend dependency. Its pinned
runtime date is 2026-07-30; production configuration targets 2026-11-30. Review
compatibility changes and do a dry run with current Wrangler before deployment.

## Manual production setup (operator only)

Do these steps only when you intend to enable the feature. This PR does not
perform them automatically. The Worker has now been provisioned in the `ayon1xw`
account with SQLite Durable Objects and the private hash key. Telegram secrets
must be set directly in Cloudflare; never paste them into chat. The steps below
also document future deployments. Use a Cloudflare account with SQLite Durable
Objects available.
Create a bot with Telegram's BotFather, privately obtain its token and your chat
ID (see the existing `../worker/README.md`), and keep them out of Git and URLs
shared with others.

1. Review `wrangler.toml`: the production origin is exactly
   `https://aoyn1xw.github.io`. Add only exact origins you control; no wildcards.
   Keep localhost origins out of production.
2. Install/use a current Wrangler 4 CLI. From `reminder-worker/`:

   ```sh
   npx wrangler@4 login
   npx wrangler@4 secret put TELEGRAM_BOT_TOKEN
   npx wrangler@4 secret put TELEGRAM_CHAT_ID
   # Only on a fresh setup: VISITOR_HASH_SECRET is already provisioned here.
   # Do not overwrite the existing hash key during routine deploys.
   npx wrangler@4 secret put VISITOR_HASH_SECRET
   # For a fresh setup, enter a cryptographically random value of at least 32 bytes.
   npx wrangler@4 deploy --dry-run
   npx wrangler@4 deploy
   ```

   The migration provisions SQLite storage for `ReminderGate`. Secrets belong
   exclusively in Worker secrets, never `[vars]`, frontend config, or Git.
   `.dev.vars*` is ignored; the example contains placeholders only.
3. Set the public JSON endpoint to the deployed HTTPS URL plus `/remind` and
   rebuild/release the website through its usual workflow. The endpoint is public;
   it contains no secrets. Never point local development at production for tests.
4. Verify preflight, invalid methods and missing origin without sending a POST.
   A successful POST consumes a real slot and sends a real notification; only do
   that separately when explicitly intended. Check manual UI keyboard/mobile
   behavior with the local mock instead.

To disable the UI, restore `{ "endpoint": "" }` and release the site. To stop
all direct API sends, disable the Worker route/service as well. Do not delete
stored reservations to reset a live budget.

## Telegram sleep commands (optional, operator only)

`POST /telegram-webhook` accepts authenticated Telegram Bot API updates from the
owner's private chat (`TELEGRAM_CHAT_ID`) when `TELEGRAM_WEBHOOK_SECRET` is
configured. Missing secrets fail closed (`503`), header tokens are verified in
constant time via `X-Telegram-Bot-Api-Secret-Token`, and updates from any other
chat or user are ignored without mutating state or sending replies.

Supported commands:
- `/sleep` — pause reminders for 8 hours
- `/sleep <duration>` — pause for `5m` to `7d` (e.g. `30m`, `2h`, `1d`)
- `/wake` (or `/sleep off`) — resume reminders immediately
- `/status` — reply privately with current active/paused state and rolling 24h usage (`X/5`)

While paused, `/remind` returns `503 { "code": "paused" }` without sending a
Telegram notification, exposing the wake timestamp, or consuming visitor or global
rate-limit slots. Duplicate `update_id` deliveries and delayed/out-of-order
mutating updates are ignored safely inside the `ReminderGate` SQLite transaction.

To enable commands later, provision `TELEGRAM_WEBHOOK_SECRET` (`>= 32` random
bytes) via `wrangler secret put` and register the webhook with Telegram's
`setWebhook` API (`secret_token` set to that secret; Telegram allows one active
webhook per bot token).

## Verification

```sh
corepack pnpm build
corepack pnpm typecheck
corepack pnpm test
# Or just both backend suites:
corepack pnpm test:worker
```

Playwright Chromium is required for site tests; an installed Chromium can be used
via `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`. Runtime tests mock all Telegram I/O and
cover concurrent reservations, persistence across restart, strict input/CORS
handling, failure budgets and fixed destinations. Browser tests mock the service
and cover disabled configuration, palette navigation, loading, success, both
cooldowns, errors, expiry recovery, keyboard use and mobile overflow. The
repository has no configured lint command; use typecheck and `git diff --check`.
