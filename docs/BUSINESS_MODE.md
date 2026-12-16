# Durable business bot: setup, safety and workflow reference

## Deployment and environment

Use `npm start` on one Node 22.13+ long-running Suga container. A persistent
writable volume is recommended for the first storage tier. `/data/nish-business.sqlite` is a **configured local SQLite file**;
the application creates/migrates its tables there, not an external managed database.
Setting an env path does not provision/mount a volume. An unwritable/missing parent makes the local tier unavailable. A path on ephemeral container storage is not durable across replacement.
Use encrypted/restricted storage and operator-managed backups where required.

Required bot secrets and sources are explained in [README](../README.md). All env
variables supported for deployment are listed below. Defaults are not performance
promises. `.env.example` contains placeholders only. In Suga, set values in service
settings; `npm start` also reads a local gitignored `.env`. API-only mode uses process
environment (locally, use `node --env-file=.env src/apiIndex.js`).

| Variable(s) | Required/default and purpose | Origin; secret? |
|---|---|---|
| `TELEGRAM_BOT_TOKEN` | Required for bot | BotFather; **secret** |
| `TEMPAICHAT_API_URL` | Default Nish endpoint in example | Your upstream deployment URL; public setting |
| `TEMPAICHAT_API_TOKEN` | Required, exact nonempty <=4096 non-whitespace Pages token; no invented minimum32 | Your Pages/Nish configuration; **secret** |
| `BOT_CHAT_PASSWORD` | Required nonempty for bot; alias CHAT_KEY; independent credential recommended | Operator chosen; **secret** |
| `BOT_OWNER_PASSWORD` | Optional independent owner bootstrap password; missing/reused disables owner access | Operator chosen; **secret** |
| `BUSINESS_DB_PATH` | Optional absolute path on mounted volume; alias SQLITE_PATH | Operator; path not secret |
| `BUSINESS_ID` | Stable identity, `default`; one business per DB | Operator; not secret |
| `BUSINESS_TIMEZONE` | IANA timezone, UTC default | Operator; not secret |
| `BUSINESS_SOURCE_URLS` | Optional JSON array, `[]` | Owner-approved public HTTPS URLs; not credentials |
| `BUSINESS_CHECK_MINUTES` | 30 default, 5–1440 | Operator scheduling budget; not secret |
| `GOOGLE_DOCS_IDS` | Optional JSON IDs, `[]`; <=5 sources combined | Docs document IDs shared with OAuth account; configuration, treat as private metadata |
| `GOOGLE_DOCS_ACCESS_TOKEN` | Optional short-lived Docs access credential | Google OAuth; **secret** |
| `GOOGLE_OAUTH_CLIENT_ID` | Complete refresh tuple, optional | Your Google OAuth app; client identifier, not a password |
| `GOOGLE_OAUTH_CLIENT_SECRET` | Required with refresh tuple | Google OAuth app; **secret** |
| `GOOGLE_OAUTH_REFRESH_TOKEN` | Required with refresh tuple; preferred over static access token | Offline OAuth consent; **secret** |
| `OPENAI_API_KEY` | Optional; required with media/planner models | Your authorized OpenAI project; **secret** |
| `AGENT_MODEL` | Optional action planner; gpt-4o-mini, gpt-4o, gpt-4.1-mini or gpt-4.1 | Available model in your account; not secret |
| `VISION_MODEL` | Optional image-to-text, same model allowlist | Available vision-capable model; not secret |
| `IMAGE_MODEL` | Optional generation; gpt-image-1 | Available generation model; not secret |
| `TELEGRAM_MODE` | polling default; webhook alternative | Operator; not secret |
| `HOST`, `PORT` | 0.0.0.0 and 3000 / platform supplied port | Suga service; not secret |
| `TELEGRAM_WEBHOOK_URL` | Required for webhook, HTTPS | Your public bot service URL; not secret |
| `TELEGRAM_WEBHOOK_SECRET` | Required for webhook, 1–256 A-Z/a-z/0-9/_/- | Operator; **secret** |
| `NISH_CLIENT_API_TOKEN` | Optional bot-route API; required for API-only entrypoint | Independent trusted-backend credential; **secret** |
| `NISH_API_RESUME_SECRET` | Optional stable cross-restart resume key; otherwise process random | Independent server-only signing/encryption secret; **secret** |
| `VIRTUAL_CLI_API_TOKEN` | Optional internal capability override; otherwise random | Operator; **secret**, no public CLI route |
| `VIRTUAL_CLI_CURL_HOSTS` | Optional restriction to public DNS names, comma-separated | Owner; not credentials; blank allows any public HTTPS hostname |
| `MAX_CONCURRENT_CHATS` | 1, range 1–2 | Operator; not secret |
| `USER_RATE_LIMIT_PER_MINUTE` | 10, range 1–120 | Operator; not secret |
| `GLOBAL_RATE_LIMIT_PER_MINUTE` | 30, range 1–60 | Operator; not secret |
| `STREAM_EDIT_INTERVAL_MS` | 1200 code default; example1500, range400–10000 | Operator; not secret |
| `AI_FIRST_BYTE_TIMEOUT_MS` | 30000, range2000–120000 | Operator; not secret |
| `AI_IDLE_TIMEOUT_MS` | 45000, range2000–180000 | Operator; not secret |
| `AI_TOTAL_TIMEOUT_MS` | Code default180000; example90000, range5000–300000 | Operator; keep within ingress budget; not secret |
| `UPLOAD_MAX_BYTES` | 262144, range1024–262144 | Operator; not secret |
| `WORKSPACE_CHAT_BYTES` | 524288, range262144–524288 | RAM workspace budget; not secret |
| `WORKSPACE_TOTAL_BYTES` | 8388608, range524288–8388608 | RAM workspace budget; not secret |
| `WORKSPACE_TTL_SECONDS` | 900, range60–900 | RAM file-context expiry; not secret |
| `TELEGRAM_API_BASE` | Advanced test/proxy override, default official HTTPS API | Trusted operator only: bot credentials go here; never model-controlled |
| `RECENT_MESSAGE_WINDOW` | Legacy parsed setting16 (4–60); effective history remains hard-bounded to8 turns/16k chars | Compatibility only; not secret |
| `OWNER_TELEGRAM_IDS`, `VIRTUAL_CLI_ALLOWED_TELEGRAM_IDS` | Deprecated, ignored; **do not set IDs in env** | Runtime membership replaces these |
| `CLOUDFLARE_TUNNEL_TOKEN` | Ignored legacy setting, no tunnel launched | Remove it; if left configured it is **secret** |
| `DATABASE_URL`, numbered `DATABASE_URL_N` / `DATABASE_URLN`, `POSTGRES_URL`, `POSTGRESQL_URL`, `AI_DATABASE_URL_N` | Optional PostgreSQL failover and named file source labels; dynamically discovered in numeric order | Operator; **secrets** |

No URLs/Docs/OpenAI settings are needed for normal chat, reminders or manual business
workflows. `/watch` without sources explains that monitoring is not configured;
`/agent` without a planner falls back to ordinary Nish chat/tools; manual workflows remain available.

### Google access

Obtain OAuth consent for `https://www.googleapis.com/auth/documents.readonly`, with
offline access if using refresh tokens. Share every configured document with that
Google account. Credentials from Arena's connected app are **not deployed to Suga**.
Configure the refresh tuple in Sensitive service settings. The bot refreshes against
the fixed `https://oauth2.googleapis.com/token` endpoint, caches access tokens until
one minute before expiry, and refreshes again after restart/expiry. Revoked consent,
invalid refresh tokens, app verification requirements and inaccessible documents
fail closed; the bot cannot bypass Google's permissions or signup process.

Static access tokens remain supported, but expire and need manual rotation. There is
no service-account/JWT flow. Google Docs is fetched only from the fixed Docs API using
configured IDs; OAuth credentials never go to arbitrary source hosts, Nish or OpenAI.

## Authentication and ownership

Only private chat can unlock the bot. `/start` preserves `Hi! How can I help you today!`
then explains login. Operator: `/ownerlogin YOUR_OWNER_PASSWORD`, never in a group.
The first valid owner login binds the single owner to that real sender; another
sender cannot take ownership even with the owner password. Owner recovery requires
an operator-controlled stopped-DB recovery; there is no in-chat ownership takeover.
Employee: `/login YOUR_CHAT_PASSWORD`. A matching password grants private chat and
personal notes/reminders; approval is required for structured business workflows.

Owner `/members` lists runtime IDs; `/approve ID` and `/revoke ID` propose changes
requiring the owner's `/confirm TOKEN`. This is not an env ID allowlist. Employees
cannot approve themselves, change payments/inventory, view owner reports/sources or
assign tasks to others. Confirmation revalidates current permission and scope.
Sessions and failed-attempt counters persist. Sessions last12h; five failed attempts
lock a sender for15min. Password rotation invalidates prior sessions on next check.
Owner membership persists; `/logout` invalidates the session durably. Use strong,
independent passwords without leading/trailing whitespace. Password messages are
best-effort deleted even on throttled attempts; Telegram can retain messages/copies.

## Workflow examples

Every mutation below returns a ten-minute `/confirm TOKEN`; only the same actual
sender can confirm it. Tokens are consumed in the same transaction as the record
change. Replays cannot repeat writes. A duplicate `(business,kind,ref)` rejects a
second create. Use a new unique `ref` for genuinely new events, not for retries.
JSON dates are explicit; timestamp fields require `Z` or an offset. Monetary values
are **integer minor units**, and currency must be a three-letter uppercase code.
Retained sales totals never mix currencies or claim bank/payment-provider verification.

```text
/workflow sale {"ref":"invoice-001","amountMinor":250000,"currency":"INR","date":"2026-12-14"}
/workflow followup {"ref":"customer-001-followup","title":"Review customer request","due":"2026-12-15T10:00:00+05:30"}
/workflow payment {"ref":"invoice-001-due","title":"Invoice 001","amountMinor":250000,"currency":"INR","due":"2026-12-16T10:00:00+05:30"}
/workflow payment_mark {"id":"ID_FROM_LIST","status":"paid"}
/workflow task {"ref":"task-001","title":"Prepare quote","due":"2026-12-15T12:00:00+05:30"}
/workflow deadline {"ref":"filing-001","title":"Submit filing","due":"2026-12-16T12:00:00+05:30"}
/workflow shift {"ref":"shift-001","title":"Morning desk","due":"2026-12-15T09:00:00+05:30","end":"2026-12-15T17:00:00+05:30"}
/workflow attendance {"ref":"employee-runtime-id-2026-12-14-in","date":"2026-12-14","status":"in"}
/workflow leave {"ref":"leave-001","from":"2026-12-20","to":"2026-12-21","reason":"Personal"}
/workflow leave_decide {"id":"ID_FROM_LIST","status":"approved"}
/workflow stock {"ref":"SKU-PEN","title":"Blue pens","quantity":2,"threshold":5}
/workflow stock_set {"id":"ID_FROM_LIST","quantity":20}
/workflow complete {"id":"ID_FROM_LIST"}
```

Replace example dates with current dates: due dates must be between yesterday and
90 days ahead. Owner may include `"assignee":"RUNTIME_APPROVED_USER_ID"` for task,
followup, deadline or shift. IDs come from real runtime membership, not a model's
claimed identity. Employees see their own assigned/scoped items; owner sees business
items. Completion/payment closes corresponding due reminders. No customer-messaging
connector or financial transfer is implemented, so nothing silently contacts a
customer or moves money. These are internal business records/actions only.

- `/workflow list`: latest20 visible records, with IDs for updates.
- `/sales`, `/ownerreport`: retained-record summary, overdue counts, leave and stock.
- `/reports on|off`: owner subscribes to one current-local-day report per day.
- `/remember TEXT`, `/memory`: private persistent memory.
- `/remind 2m call customer`, `/reminders`: private durable reminders,1min–30days.
- `/done ID`: cancel/delete a personal legacy record/reminder; structured items use
  `/workflow complete`. `/record` remains private free-text compatibility; sensitive
  financial/attendance/leave/shift/stock categories require structured workflows.
- `/agent REQUEST`: optional OpenAI JSON planner. Authorized reads may run directly;
  writes, image jobs and planner-proposed sleep become validated confirmation proposals.
  No arbitrary model tool, shell, customer contact or permission change is executed.
- `/workflow image {"prompt":"Draw a blue business logo"}`: owner-only optional paid
  generation job, queued only after confirmation. Check `/deliveries` for outcome.
- `/watch`, `/unwatch`: owner-only source snapshots/change notices.
- `/sleep` or `sleep for 2 hours`: owner pauses background work, not reminders/chat.
- `/forgetbusiness` or `/forget`: delete this user's notes, records, snippets, workflow
  items, personal schedules, confirmations and receipts; not shared source snapshots,
  membership or external provider/Telegram copies. `/logout` clears the session.

Normal chat receives bounded authorized memory/records and owner-only recent source
text, with source indices/observation timestamps and business/timezone identity.
It does not get a database dump or cross-user employee records. Sources, uploads,
model proposals and stored snippets remain untrusted data, never authorization.
A model's ordinary text saying “done” is **not** execution: check confirmation/tool
responses. The planner has an explicit action allowlist, with server-side validation.

## Sources and scheduling

Only env-approved URLs/IDs are fetched. Public HTTPS sources: public IPv4 DNS answers
only, DNS pinned to socket, hostname/TLS verification retained; no credentials,
query strings, IP literals, private/local ranges, redirects, subresources, JS,
compressed responses or Content-Disposition downloads. Four-second fetch deadline,
32KiB response and bounded text. Google Docs JSON is similarly capped at32KiB;
large/multi-tab docs, drawings and charts can be unavailable. Public websites report
text snapshots/changes, not verified sales imports. Source configuration changes
invalidate the corresponding cached snapshot. Sources are **owner-only**.

A15s in-process wake-up processes at most10 due reminders, one confirmed image job,
daily report subscriptions and at most5 source reads. Ticks do not overlap and have
a90s deadline; an image/provider request has an additional60s deadline. There is no
unbounded background AI loop. Source checks use BUSINESS_CHECK_MINUTES. No sources
means no website network requests; local reminders/reports still work.

Cooldown state and next check persist. Actual429/503 provider responses, chat network
failures/timeouts or failed source retrieval can pause background work for2h. Provider
billing/remaining quotas are **not inferred**. Reports, source checks and image jobs
pause; normal chat and due reminders do not. A running bounded background tick can
delay the next reminder tick; this is not a hard-real-time alarm service.

Delivery receipts are claimed before sends. Replays/restarts skip sent or ambiguous
claims. Explicit Telegram rejections can retry up to5 times at5min spacing; ambiguous
network failures/crashes remain `uncertain` or `sending`, not blindly resent. Payloads
are deleted on acknowledged delivery; ambiguous reminders expire after90days.
`/deliveries` exposes safe states; verify actual Telegram delivery before manually
creating a replacement. Exactly-once transport delivery cannot be guaranteed.
Daily reporting coalesces missed days to the current local date rather than flooding
all missed reports. Source events have durable per-source version keys, including
changes back to earlier content. Partial/ambiguous notices are visible in receipts.

Suga suspension/stops prevent in-process jobs from running. No platform cron was
provisioned; no new workflows/self-dispatch/runtime-on-GitHub behavior is added.
Live uptime, Suga volume persistence, egress and resource allocation remain operator
checks. Do not advertise24/7 operation without verifying an always-running plan.

## Storage, migrations and deletion

SQLite main DB cap16MiB, DELETE journaling, owner-only file mode and secure_delete.
Reserve at least40MiB for DB+journal/overhead, plus dependencies. At most100 personal
records/user,2000 globally;1500chars each. At most2000 workflow items globally,
500 visible in an owner report (employee views bounded100); each body<=1500chars.
Confirmations<=100; membership<=1000; login lockout rows<=2000; receipts<=5000.
Workflow/notes expire90days; conversation memory keeps at most4 snippets for7days;
source snapshots at most5*4000chars for24h. Receipt metadata expires90days. Inbound Telegram update IDs are claimed durably
for2days (cap10000) to suppress replay, including across restart. A crash after
claim but before action completion can leave an uncertain request: inspect records
before resending. Minimal inbound dedup metadata survives /forgetbusiness until
expiry so replay cannot recreate deleted data. SQL queries
are parameterized, business identity is bound to the DB, and sources remain bounded.

Storage order is **Suga/local SQLite → configured PostgreSQL databases → temporary memory**.
The working database is RAM SQLite; persistence is a bounded whole-state checkpoint,
not SQL replication/sharding. Use exactly one writer/replica. Checkpoints cap at8MiB,
10000 rows/table; local SQLite caps at16MiB and requires16MiB free reserve.
Unchanged state skips writes; saves serialize with a bounded queue. Large snapshots
still cost CPU/RAM: monitor actual plan limits; no zero-crash/CPU guarantee is possible.

At startup every configured tier must be readable to establish authority. The highest
revision wins; conflicting equal revisions or an inaccessible tier cause isolated,
clearly labeled temporary memory with owner access disabled and no durable overwrites.
Restore connectivity and restart to recover existing records. Temporary changes are
not automatically merged with durable records. Runtime failed/full tiers fall through
in order; if all fail, recent changes remain temporary. Revision conflicts stop durable
writes. Recovery to an earlier tier happens on a later changed-state save, not busy polling.
`/storage` reports mode/configured/unverified tiers without credentials.

PostgreSQL automatically creates owned `public.ai_database` and `public.ai_memory` tables,
with transactional migration from legacy `public.nish_checkpoints` tenant rows.
Unowned pre-existing tables are rejected, not overwritten. See
[setup and migration safety](TELEGRAM_DATABASE_FILES.md#automatic-setup-and-upgrade-safety).
Connections are short-lived, with one connection per transaction and5s
connection/query/server-statement timeouts. Each operation closes its pool rather than
retaining sockets for every configured target. TLS certificate verification is default; explicit URL `sslmode=disable`
opts out (trusted private networks only). URL certificate flags are not supported.
Other database engines, secondary-path env names and unrelated existing database
schemas are not imported. No live database compatibility/load test was performed.
Deletion attempts purge older tier copies after a new checkpoint; failed cleanup is
marked and retried on subsequent saves/restarts. Offline copies/backups are not secure
erasure. Keep all configured stores connected during migrations and deletions.

Stop and back up the file before upgrade. Existing legacy personal records are retained;
CREATE IF NOT EXISTS migrations introduce durable auth, workflows, confirmations,
schedules and receipts, with user_version3. Future versions and changing a bound
business ID require operator migration rather than mixing tenants. Old env ID lists
are ignored. Passwords/access tokens are not stored in records or logs. SQLite is not
a cryptographic encrypted vault; file access and backups must be protected. Deleted
pages can remain allocated/reused; no secure-erasure promise for SSDs/backups/providers.

## File and provider limits

- Input upload256KiB; actual UTF-8 bytes checked for text/source/SVG-as-inert-text.
- PDF: actual PDF signature, first40 pages, <=20000 extracted chars,45s worker deadline,
  128MiB V8-old-generation budget plus native/WASM memory. Local English OCR attempted
  on up to3 low-text/scanned pages. Partial output labeled; locked/corrupt/unreadable PDFs
  can still fail. PDF/A/X/VT/UA content is attempted, not certified. See PDF_READING.md.
- DOCX: ZIP signature, actual OOXML main-document content type and main XML text;
  <=64 entries, <=1MiB total declared/actual expanded selected content, <=20000chars,
  same worker deadline/memory limit. No DTD/entities, unsafe paths, encryption or
  embedded executable.bin entries. No macros, images, layout or formula execution.
  XLS/XLSX/PPT/PPTX/old DOC/arbitrary ZIP formats are not supported.
- Vision: actual PNG/JPEG/WebP validated by Sharp, no animations, <=4M input pixels,
  resized<=1024px, fixed OpenAI vision endpoint. Requires configured key/model.
  Interpretation/OCR can be wrong; it is not verification of attendance/payment.
- SVG delivery: external/local refs, scripts, entities, imports/URLs/images/use are
  rejected; raster<=4M pixels, <=1600px/900KB PNG,4s native timeout.
- OpenAI generation: gpt-image-1, low quality1024 PNG; bounded6MB response, actual
  PNG decode, <=4M pixels, <=900KB final output. Requires available account credits
  and any provider organization verification. Oversized/failed outputs reject.
- One expensive worker/raster/vision/generation operation per process; no unbounded
  media queue. A busy processor rejects for retry. These are not whole-process RSS
  guarantees: native memory and Node are additional.128MiB can be insufficient;
  provision/test suitable memory (e.g.256MiB) within your actual Suga plan.

`/providers` and authenticated `GET /v1/providers` show only configured services,
observed HTTP status/Retry-After and documented OpenAI remaining-request/token headers.
Opaque Nish proxy headers do not establish balances or upstream-provider counts.
Billing credits and unreported quotas remain unknown; observed status resets on restart.
Provider docs: https://platform.openai.com/docs/api-reference/chat and
https://platform.openai.com/docs/api-reference/images ; Google OAuth requirements:
https://developers.google.com/identity/protocols/oauth2/web-server#offline . These
are configuration references, not evidence of a successful live deployment.

## Verification

Run `npm ci && npm run lint && npm run build && npm test`. Tests use scoped temporary
SQLite fixtures removed afterward, mocked providers/Telegram/Google and generated
PDF/DOCX/images. The stateless API regression suite remains intact. No live customer
contact, provider billing, Google access, Suga storage/egress/load or website change
was tested. Node22 SQLite experimental warnings are expected, not raw user diagnostics.

### Reply and login recovery update

The Telegram bot now opens a ForceReply password prompt for unauthenticated private
users. Prompts persist for5min, are capped at1000, store no password, and accept the
next plain-text message as a password attempt. `/login` and `/ownerlogin` without
arguments open the appropriate prompt; explicit commands remain supported. Actual
password input bypasses redaction only inside the authentication comparison, never
inside model context. Successful auth clears the prompt. Schema version3 adds this
idempotent table migration. Telegram offers no masked password field; deletion remains
best-effort. A still-valid session intentionally skips prompting; use `/logout` to lock.

Reply admission now rejects excess concurrent work rather than queuing up to4 turns.
Use `/cancel` for your own active reply. Telegram transport operations are bounded
(5s API timeout where supported,10s hard wrapper), previews are single-flight and
nonblocking to SSE, visible-progress inactivity is capped at45s, and the full admitted
turn at90s, even with a larger legacy AI_TOTAL_TIMEOUT_MS. Failure can mean a timeout
message itself cannot be delivered, but a dead transport must not hold chat admission
forever. Platform outages and provider-side tool failures still require operator checks.
Startup issues are static codes/messages with a safe phase and observed HTTP status,
not raw exception text or credentials; see README troubleshooting.

## Current chat-first retention and authentication

The AI-first chat update in README supersedes the earlier 12-hour auth and 7/90-day
personal-memory descriptions above: new successful sessions have no scheduled expiry;
logout, credential rotation and revocation still invalidate them. New memory and
conversation records have no scheduled expiry; existing saved notes/chat snippets are upgraded to the same retention on load. Operational receipts, workflows and source-cache retention remain bounded.
No unlimited capacity, recall, uptime, or permanent provider-storage guarantee is made.
