# Optional durable business bot mode

This is an **opt-in bot mode**, separate from the stateless `/v1/chat` API. Existing
bot mode remains temporary if these variables are absent. The HTTP API still has
no durable history or CLI executor. No website repository or workflow changed.

## Environment and Suga setup

Use a single long-running `npm start` container/replica on Node 22.13+ (latest patch
recommended). Mount a **persistent volume** at `/data`, owned and writable only by
the bot service. Merely setting a path does not provision durable storage. If your
Suga plan has no persistent volumes, this mode is not restart-safe across container
replacement; do not enable it expecting durability. It fails startup on missing or
unwritable parent directory rather than silently falling back to ephemeral RAM.

```env
# Existing bot/provider settings, Sensitive tokens:
TELEGRAM_BOT_TOKEN=YOUR_BOT_TOKEN
TEMPAICHAT_API_URL=https://nishproductions.pages.dev/nishaichat/api/
TEMPAICHAT_API_TOKEN=YOUR_EXISTING_PROVIDER_TOKEN
# New independent Sensitive password; NOT either token above:
BOT_CHAT_PASSWORD=YOUR_STRONG_SEPARATE_BOT_PASSWORD
# Absolute path on your actual mounted persistent volume:
BUSINESS_DB_PATH=/data/nish-business.sqlite
# Public HTTPS sources, JSON array, <=5 total including Google Docs below:
BUSINESS_SOURCE_URLS=["https://your-business.example/public-sales-summary"]
BUSINESS_CHECK_MINUTES=30
# Optional private Google Docs; document IDs, not edit links:
GOOGLE_DOCS_IDS=[]
# Sensitive read-only OAuth access token authorized for those documents:
GOOGLE_DOCS_ACCESS_TOKEN=
```

Never put passwords, auth tokens or private customer data in source URLs. Public
source URLs cannot contain queries, credentials or fragments. Only public IPv4,
DNS-pinned HTTPS, no redirects, no downloads or JS execution; existing 4s/32KiB
reader caps apply. Arbitrary authenticated websites, Shopify/WooCommerce APIs and
sales-schema adapters are **not** implemented. A webpage change is not necessarily
a new sale; totals are not automatically reconciled. All text remains untrusted.

Google Docs uses the fixed `https://docs.googleapis.com/v1/documents/ID` endpoint
with the runtime token, bounded JSON extraction, and no redirects. Read-only OAuth
scope: `https://www.googleapis.com/auth/documents.readonly`. The account must have
access to each configured document. Access tokens expire: **automatic OAuth refresh,
service-account setup and consent are not implemented**; the operator must rotate
the token and restart. Arena's connected Docs app does not give this container a
token. Large documents (>32KiB JSON), images/charts and some multi-tab content may
be unavailable; failures pause source checks rather than claiming success. Public
published Docs can instead be a no-query HTML URL in BUSINESS_SOURCE_URLS if the
reader can fetch it without redirects. No production Google access was tested.

## Access and commands

No Telegram IDs in env. The bot asks users to `/login YOUR_BOT_PASSWORD` in a
**private chat**. It attempts to delete that message, but Telegram deletion can
fail; never use a provider token. Incorrect attempts share normal rate limits.
Password comparisons use fixed-length SHA-256 digests and timing-safe equality.
Unlocks expire in 12h and on restart; password messages do not go to the model,
logs or database. `/logout` locks the chat. `/start` retains the exact greeting,
then explains login. Groups cannot access business mode.

This is **one shared-password trust boundary**, not an owner/employee permissions
system. Records are scoped by actual Telegram chat/user, but every password holder
can subscribe to all env-configured sources. Do not configure payroll/private
sources unless every password holder is authorized to read them. No model-supplied
user IDs establish authorization. There is no employee invitation/role system.

- `/remind 2m call customer` or `remind me in 2 minutes to call customer`.
  Range 1 minute–30 days. `/reminders` lists the latest 20.
- `/remember customer prefers email`, `/memory`: persistent explicit notes.
- `/record TYPE details`, `/records`: ten business record categories:
  `sale`, `followup`, `payment`, `task`, `deadline`, `shift`, `attendance`, `leave`,
  `stock`, `report`.
  These are manual records to organize sales, customer follow-ups, receivables,
  employee tasks, due dates, shifts, attendance, leave, inventory and reports.
  They are **not ten autonomous HR/accounting integrations**. There are no payroll
  calculations, attendance verification or automatic leave approvals.
- `/done ID`: delete a record or cancel a reminder owned by this chat/user.
- `/watch`, `/unwatch`: subscribe/unsubscribe to configured source change notices.
- `/sleep` or `sleep for 2 hours`: pause background source checks for two hours.
- `/forgetbusiness`: delete this chat/user's durable records, notes, conversation
  snippets, subscriptions and reminders. `/clear` only clears temporary chat context.
- `/businesshelp`: command summary.

The model receives up to ten scoped saved notes/records/snippets (max 2,000
chars) plus up to 2,000 chars of shared configured-source snapshots, not a database dump or secrets. Up to four recent conversation snippets
(1,500 chars each) persist for seven days. This is bounded recall, not remembering
all messages forever. Explicit notes and business records expire after 90 days;
subscriptions must also be renewed after 90 days. `/memory` only lists explicit
notes. There is no automatic search across external databases.

## Timers, cooldown and delivery

One bounded in-process timer wakes every 15 seconds; no constant AI loop, GitHub
Actions, cron or separate process. At most ten due reminders per tick and five
source reads per check; no overlapping ticks. Monitoring fetches text only, **does
not call AI continuously**, and sends initial baseline/change notices to opted-in
users (up to 20 watchers per check). No repeated notices for unchanged text.

Sleep state and next-check time persist. Direct chat and reminders remain active
while source monitoring sleeps. A fetch failure, upstream rate limit (429), upstream
unavailability, network error or chat timeout triggers a two-hour source cooldown.
There is no verified API signal counting remaining providers: this implementation
**does not invent a provider balance**. No model-directed sleep tool is registered;
use the authenticated command. A model sentence saying it slept is not execution.

Suga suspension/stopped containers cannot execute timers. Jobs resume when the
service returns; overdue reminders can be late. Reminder payloads are deleted after
Telegram acknowledges delivery, or after five failed attempts (5min retry delay),
with a 90-day expiration ceiling. Delivery is **at least once**, not exactly once:
a crash after Telegram accepts and before deletion can duplicate a reminder.
Failures are bounded, not silent infinite retries. No always-on SLA is claimed.

## Storage limits and cleanup

SQLite holds business records, reminder metadata, source hashes, up to five
4,000-char shared source snapshots (expire after 24h), and cooldown metadata.
Snapshots are overwritten on refresh; /forgetbusiness deletes personal records,
not the shared business source snapshots. Unsubscribe all watchers and remove
source env configuration/restart to stop fetching; the operator can delete the
database to erase shared snapshots. It uses secure_delete, DELETE journal mode, owner-only DB permissions,
and a hard 4,096-page / **16MiB main-database cap** (4KiB pages). At most 100 records
per chat/user and 2,000 globally, each <=1,500 chars. SQLite reuses freed pages;
files do not necessarily shrink. Reserve **at least 40MiB** for DB+journal/overhead
and additional space for application dependencies. Secure-delete is not a guarantee
of erasure from SSDs, snapshots, backups, Telegram or upstream providers.

A full/unavailable store fails writes visibly; no false “saved” confirmation. It
**does not migrate to PostgreSQL or roll over to another database**. Do not configure
DATABASE_URL expecting that feature. Safe multi-database migration/routing and
cross-store deletion remain unimplemented. Automatic creation of unlimited stores
would violate bounded storage. Existing external databases are neither read nor
modified. Configure backups/retention yourself; protect volume access.

## Files and images

Uploaded UTF-8 text/source extensions remain supported, with SVG added as **inert
text**, not executable web content. Input max 256KiB. PDF text extraction runs in a
bounded worker (5s, 96MiB V8 old generation, <=20 pages and <=20,000 text chars).
Worker/native memory is additional; deployment RSS has not been measured on Suga.
Scanned/image-only PDFs, encrypted/damaged PDFs, Office archives and arbitrary file
extensions fail clearly. PDFs are untrusted data, never commands.

Generated supported SVG artwork is converted to real **PNG bytes** for Telegram,
not merely renamed JPG. External/local references, CSS URLs/imports, scripts,
images/use and entity declarations are rejected before rasterization. Input pixel
cap 4 million; output <=1600x1600, <=900KB, four-second libvips processing timeout.
Other validated generated files retain their formats. PNG is lossless and suitable
for diagrams; this is not photographic image generation. HTTP API SVG behavior is
unchanged. Uploaded PNG/JPEG understanding/OCR/vision is **not implemented** because
the confirmed upstream request schema is text-only. No “every extension” claim.

## Validation

Run `npm ci && npm run lint && npm run build && npm test`. Tests use temporary
fixture databases (removed afterward), fake Telegram/network calls, a generated
PDF fixture and small SVGs. Existing stateless API tests still pass. Live Suga
volume provisioning, resource usage, Google OAuth and business sources are not
verified by these tests.
