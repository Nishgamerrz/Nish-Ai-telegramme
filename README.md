# Nish AI Telegram bot

Lightweight Node.js bot using native `fetch` and SSE streaming with Nish AI.
**Optional PostgreSQL memory, or SQLite on an explicitly configured persistent data volume.**

## Run / Suga setup

Use Node 22.13+ (latest Node 22 patch recommended). Set the following environment variables as **Sensitive** in Suga:

- `TELEGRAM_BOT_TOKEN`: bot token from BotFather
- `TEMPAICHAT_API_TOKEN`: fresh token matching the Nish AI API

Optional configuration is listed in `.env.example`. Never commit `.env` or tokens.

```sh
npm ci
npm run lint
npm run build
npm test
npm start
```

On Suga, connect this repository, use `npm run build` and `npm start`.
Use one Node service. Use external managed PostgreSQL or mount a persistent volume as described below. A reasonable
starting allocation is 0.1 CPU and 128–256 MiB RAM, subject to your plan's shared
limits. `HOST=0.0.0.0`; honor Suga's `PORT`. Health: `GET /health`.
Polling is the default and needs no incoming Telegram webhook URL. For webhooks,
set `TELEGRAM_MODE=webhook`, `TELEGRAM_WEBHOOK_URL=https://your-host/telegram/webhook`
and a strong `TELEGRAM_WEBHOOK_SECRET`. Keep exactly one bot replica.

## No PostgreSQL? Use your assigned data volume

Backend selection is explicit:
1. Any configured `DATABASE_URL` / numbered URL → PostgreSQL.
2. No PostgreSQL URLs + `DATA_VOLUME_PATH` set → SQLite on that directory.
3. Neither configured → temporary RAM context only (no durable saving).

In Suga, attach the assigned persistent volume to the bot service and note its
**actual mount path**. If you mount it at `/data`, set:

```env
DATA_VOLUME_PATH=/data
VOLUME_MAX_MB=64
MAX_CONCURRENT_CHATS=1
AI_TOTAL_TIMEOUT_MS=90000
```

`/data` is an example, not an auto-detected Suga path. The directory must already
exist and be writable; a bad/missing configured directory fails startup instead
of silently saving to ephemeral disk. Remove **all** PostgreSQL URL variables to
select volume mode. A configured-but-failing PostgreSQL service does not silently
switch to a separate local history. No automatic migration between backends.

The file `nish-memory.sqlite` contains consent, saved chat text, bounded readable
upload text, and explicit business submissions. Files/photos/PDF binaries and
created-file bytes are still processed transiently, not archived. Each user runs
`/privacy on` to save future conversations, just as with PostgreSQL. Existing
privacy, isolation, /clear, /forget and business membership rules still apply.
SQLite is an embedded local database: no external database URL/server is needed.

`VOLUME_MAX_MB` (8–1024, default 64) caps the SQLite main database, **not the entire
mounted volume**. Leave at least twice that amount plus other application/platform
headroom: SQLite rollback journals can temporarily use additional space. At the
cap or on disk-full errors, new saves fail visibly—old records are not silently
pruned. `/clear` and `/forget` free pages for reuse (the file may not shrink).
Increase the limit only after confirming volume capacity. No finite volume can
save everything forever. Back up this volume securely (stop the service for a
file-copy backup); user data is not encrypted by this application. SQLite file
permissions are restricted to the service user. Keep a single replica and use a
volume filesystem supporting SQLite file locks. Node's built-in SQLite may emit
an experimental-feature warning on Node 22; it is not itself a crash.

Local volume tests cover actual writes/reopen, isolation, deletion, storage cap
and page reuse. Suga mounting and live production traffic have not been tested.

## Replies stuck on “Thinking…”

AI errors/timeouts now edit the original status message instead of leaving it
stuck and sending only a separate error. A reply deadline also aborts stalled AI
work and ignores late callbacks, releasing the per-chat slot. If the final Telegram
edit fails, the answer is sent as a new message. Use `AI_TOTAL_TIMEOUT_MS=90000`
for a 90-second AI deadline (default 180 seconds); Telegram delivery itself can
add its own request timeout/backoff. Telegram outages can still prevent editing
or sending an error, and this cannot repair already-stale historical status
messages. Report logs/time of a failing request if it recurs; no claim is made that
all possible upstream/network failures are eliminated.

## Optional persistent PostgreSQL memory

Set `DATABASE_URL` to a PostgreSQL provider connection URL, then optionally add
`DATABASE_URL_2`, `DATABASE_URL_3`, etc. Numbered URLs are sorted numerically;
`DATABASE_URL` is first. Use distinct, dedicated databases with permissions to
create tables/indexes. Use your provider's TLS settings (do not disable certificate
verification). All configured databases must be reachable at startup. Tables
`bot_consent` and `bot_records` are initialized automatically; no old schemas are
imported or modified. No migration of old bot history is implemented.

Users must run `/privacy on` to save **future** messages and AI replies. Input
messages are saved before the AI request. Readable uploaded text is saved within
the existing file limits, not raw binary files or generated file bytes. `/privacy off`
stops saving/retrieval but does not delete records. `/clear` deletes private records
for the current chat; `/forget` deletes all your records including shared business
submissions and consent. Those commands do not delete Telegram messages or provider
backups. There is no automatic retention deletion and no full export command yet.
Stored content is plaintext in your database; configure access controls, backups,
encryption and capacity alerts with the provider.

Every configured shard is queried for a bounded recent window plus literal substring
matches to the current prompt. At most 8,000 private + 4,000 shared characters are
sent as database context. This is **not perfect recall or loading an entire database
into the model**. Old records remain stored until deleted, but may not be retrieved
for a particular question. Storage, connection and query costs increase with shards.

New records go to the active database. A definite PostgreSQL disk/quota error
(`53100` or `53400`) advances writes to the next configured database. Generic network,
auth and provider-specific capacity errors are not retried on another database to
avoid ambiguous duplicate writes. Reads and consent/deletion operations require all
shards; partial failures surface a safe failure rather than silently using incomplete
history. Rollover state resets on restart (the first database is tried again).
Consent metadata must be writable on **every** database, even a shard whose record
storage is full: keep headroom or expand its quota. Adding shards does not eliminate
this requirement. Keep old shard URLs configured to retain access to old data.
Capacity is finite; there is no infinite-storage guarantee.

### Authorized business records

Set `BUSINESS_MEMBER_IDS=111111111,222222222` to actual Telegram numeric **user IDs**.
There is one explicitly configured shared workspace, not automatic sharing of private
chats. In private chat only, allowlisted members can `/share <record>` to publish
that exact text and `/business <question>` to query shared records. `/share` is an
explicit publication action, separate from personal-history consent. Other users
cannot submit or query business records. Personal conversations are never included
in other users' context. Membership is operator-managed in env; redeploy after changes.
Do not submit personal information without authorization.

Use external database hosting to avoid storing the database on Suga's bot disk.
Actual PostgreSQL provider quotas, live production credentials and Suga deployment
have not been tested here. Tests use an in-memory PostgreSQL emulator and mock faults.

## Chat and files

- Private chat: send messages, documents, or captions. In groups, use `/ask prompt`,
  `@botname`, or reply to the bot. Unaddressed group messages are ignored.
- Reads delivered text, captions, quotes and up to four reply-chain levels supplied
  by Telegram. Bots cannot retrieve arbitrary historical chat messages. Forwarded
  text delivered as message text is read, not the original sender's private chat.
- Upload text, code, Markdown, JSON, CSV, XML, YAML, HTML, SVG or ZIP containing
  UTF-8 text. Downloads use Telegram `getFile` and bounded in-memory streaming.
- At most three attachments per request, **2 MiB each**; ZIP entries are capped at
  50 with 512 KB decompression limits per entry. Only 20,000 characters per file
  and 24,000 total workspace characters are supplied to the AI. Oversized content
  is truncated; files are not retained for later turns—reply to/reupload them.
- PDF extraction is basic uncompressed literal-text extraction only. Scanned,
  encrypted, compressed, complex-font PDFs and image OCR are not supported. Photos
  are identified but not visually understood; ask with readable text instead.
- Ask Nish AI to create text, PDF, JSON, CSV or SVG files. Server-side creation
  tools emit artifacts which are decoded in RAM and sent using `sendDocument`.
  Base64 PDFs are supported; internal `.design.json` sidecars are omitted.
  Up to eight artifacts per turn, at most 900,000 encoded characters each
  (also subject to the SSE event cap), are accepted. Artifacts over these limits
  are omitted. Unsupported browser tools return a safe failure to the AI;
  workspace `read_file` / `list_files` handoffs are supported.

## Privacy and bounded resources

Without database opt-in, context remains temporary RAM only. A bounded cache holds
at most 64 isolated user/chat conversations, up to 8 messages / 16,000 characters
each, expiring after 15 minutes idle (cleanup every minute), eviction or restart.
File buffers are never cached. With opt-in, bounded PostgreSQL or volume context supplements
recent RAM turns. `/start` is simply “Hi! How can I help you today!”; `/privacy`
provides the storage disclosure and consent controls.

Default: 2 concurrent AI requests, at most 4 waiting, 10 user requests/minute,
and one active request per user/chat. Streams have timeouts, response-size and
message-size bounds. Telegram previews are throttled, tool statuses are concise,
and long final answers split below Telegram's 4096-character limit. No hidden
reasoning, raw tool arguments/results, upstream error bodies or credentials are
intentionally sent to Telegram/logs. Logs go to stdout only (Suga controls their
retention). Telegram and the AI provider have their own storage/privacy policies;
this is **not** a promise that Telegram, providers, images, builds or platform logs
consume zero storage. Only explicitly configured volume mode stores user text on
Suga disk; attachments and generated binaries are not written to disk.

API: `POST https://nishproductions.pages.dev/nishaichat/api/`, bearer auth,
SSE content/tool/artifact events with checkpoint/reset/continuation support.
Health and webhook tests plus mocked SSE/file tests run without production secrets
or real Telegram/Nish AI requests. No heavy framework. `pg` is the runtime database driver; `pg-mem` is test-only.
