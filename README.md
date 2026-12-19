# Nish AI Telegram business assistant

Password-gated private chat, durable reminders and scoped business memory, confirmed
business workflows, scheduled source checks/reports, and a separate stateless SSE API.
Only this Telegram repository is changed; website chat is not modified.

## Start on Suga

Node **22.13+**, latest Node 22 patch recommended; one long-running container/replica.
For durable local storage, provision a writable **persistent volume** at `/data`. Set the bot settings below; owner and storage configuration are optional for ordinary chat:

| Variable | Purpose / where it comes from | Secret? |
|---|---|---|
| `TELEGRAM_BOT_TOKEN` | Your BotFather bot token | Yes |
| `TEMPAICHAT_API_TOKEN` | Your exact configured Nish/Pages upstream token, not an OpenAI key | Yes |
| `TEMPAICHAT_API_URL` | Your HTTPS Nish endpoint; example in `.env.example` | No |
| `BOT_CHAT_PASSWORD` | Employee/chat password; alias `CHAT_KEY` | Yes |
| `BOT_OWNER_PASSWORD` | Optional independent owner bootstrap password | Yes |
| `BUSINESS_DB_PATH` | Optional absolute SQLite filename; alias `SQLITE_PATH` | No |
| `BUSINESS_ID` | Stable business identity, default `default` | No |
| `BUSINESS_TIMEZONE` | IANA timezone, e.g. `Asia/Kolkata`; default UTC | No |

Use unique strong passwords (recommend 16+ characters); never reuse provider, database,
Telegram or direct-API credentials. Do not paste deployment secrets into development
chat, repository files or logs. Mark secret settings Sensitive in Suga.

Build/check: `npm ci && npm run lint && npm run build && npm test`.
Container start command: **`npm start`**. No separate runtime worker or new GitHub
workflow/cron is needed. `GET /health` reports local process health, not provider uptime.
The bot requires a nonempty chat password. Missing/unsafe owner configuration disables owner access, not ordinary chat. Without usable storage, chat uses clearly labeled temporary memory. API-only mode
(`npm run start:api`) instead needs only the upstream and direct-API settings.

**Business URLs and Google Docs are optional.** Leave both arrays empty. Ordinary AI
chat, reminders, memory and manual workflows work without websites, Google credentials,
OpenAI, a planner or image services. Unconfigured optional features explain what's
missing; `/agent` falls back to Nish chat/tools when the optional planner is absent. A working upstream Nish credential is still
required for ordinary AI chat, along with the chat password.

## Owner and employees

In a private Telegram chat, the operator uses `/ownerlogin YOUR_OWNER_PASSWORD` to
bind the single owner to the actual Telegram sender. Employees use `/login` with the
chat password; the owner reads `/members`, then `/approve RUNTIME_USER_ID` and the
returned `/confirm TOKEN`. No Telegram IDs are needed in environment settings.
Approval/revocation and workflow mutations have expiring, one-use confirmations.
Login sessions survive restart, expire after 12 hours, and are invalidated by password
rotation. Five failed logins lock that sender for 15 minutes. Password messages are
best-effort deleted; Telegram deletion is not guaranteed. Never enter them in groups.

Employees can chat and keep private notes/reminders before approval; approval grants
scoped workflow access. Only the owner can view financial summaries, source snapshots,
other employees' records, membership, payment/stock changes, image generation and
background rest controls. Owner assignment is constrained to approved runtime members.

## Ten workflows

1. **Sales summaries:** confirmed monetary records, totals separated by currency.
2. **Customer follow-ups:** assigned items and due reminders; no automatic customer contact.
3. **Payment tracking:** due records and confirmed paid/due transitions; not bank transfers.
4. **Tasks:** approved-user tasks, owner assignment and completion.
5. **Deadlines/shifts:** offset-aware due/start times, shift end validation and reminders.
6. **Attendance:** scoped dated in/out records; not independent proof of attendance.
7. **Leave:** employee requests, owner-approved/declined decisions.
8. **Inventory:** owner-confirmed quantities/thresholds and low-stock internal alerts.
9. **Owner reports:** on-demand summaries and durable daily local-date subscriptions.
10. **Persistent memory/Q&A:** bounded private notes, recent snippets, authorized records
    and owner-only fetched source snapshots included as untrusted context.

Use `/workflow ACTION JSON`, then `/confirm TOKEN`; `/workflow list`, `/sales`,
`/ownerreport`, `/reports on|off`, `/remember`, `/memory`, `/remind 2m call customer`,
`/reminders`, `/deliveries`, `/forgetbusiness`, `/logout`. Full examples:
[Business setup and workflow guide](docs/BUSINESS_MODE.md).

Optional `/agent REQUEST` uses a configured OpenAI planner to propose validated actions.
It can read authorized records or propose a workflow/sleep/image action, but cannot
bypass runtime permissions or confirmation. Ordinary Nish chat is not an action
executor and must not be taken as proof that a payment/task was saved.

## Optional providers and files

- `BUSINESS_SOURCE_URLS`: JSON array of approved public HTTPS source URLs; no redirects,
  private destinations, query strings or credentials. Text changes are not verified sales.
- `GOOGLE_DOCS_IDS`: configured documents explicitly shared with the OAuth account;
  `GOOGLE_DOCS_ACCESS_TOKEN` or the complete `GOOGLE_OAUTH_CLIENT_ID`,
  `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_OAUTH_REFRESH_TOKEN` tuple. Refresh is automatic
  with the tuple. Arena's Docs connection does not authorize the Suga bot.
- `OPENAI_API_KEY` plus `AGENT_MODEL`, `VISION_MODEL`, and/or `IMAGE_MODEL` enables only
  those optional services. Model allowlists and configuration are in `.env.example`.
  Your provider account, billing and any verification requirements still apply.
- UTF-8 text/source, SVG-as-text, PDF text and DOCX main-body text have bounded parsers.
  PNG/JPEG/WebP understanding uses actual configured vision, not the file extension.
  Generated supported SVG artwork becomes PNG; optional confirmed OpenAI image jobs
  also return validated PNG. Unsupported formats fail clearly; scanned PDFs use bounded local English OCR.

No claim of universal file parsing, verified financial website integration, free AI,
unlimited storage, unrestricted autonomy or always-on operation. Storage order is **Suga/local SQLite → configured PostgreSQL databases → temporary memory**.
Use `/storage` after login to inspect the mode. Temporary changes are lost on restart.
Unverifiable startup stores disable durable writes and owner access to protect existing data.
See the guide for limits, supported URL names and recovery requirements.

## Scheduling and status

One bounded timer processes due reminders, confirmed image jobs, daily reports and
source checks. `/sleep` pauses background work for two hours, not ordinary chat or due
reminders. An owner can also confirm a planner-proposed rest. Real upstream 429/503
responses and observed failures can trigger cooldown. Missing quotas/billing credits
are **unknown**, never inferred from request headers. `/providers` and authenticated
`GET /v1/providers` show configured providers and observed supported response data.

A durable delivery receipt is claimed before sending. Ambiguous transport failures or
crashes stay `uncertain`/`sending` and are **not blindly resent**. Check `/deliveries`
and verify Telegram before creating a replacement reminder. Exactly-once external
message delivery cannot be guaranteed without Telegram idempotency support.

If Suga suspends/stops the container, no in-process timer runs. On restart, overdue
jobs are processed within bounds and daily reporting coalesces to the current local
day. No new platform scheduler was provisioned. Live Suga storage, egress, uptime,
plan availability, whole-process memory and provider access were not verified.
Allocate/test sufficient RAM for native parsers/images; a 128MiB service can be too
small. SQLite on Node 22 emits an experimental-feature warning.

## Stateless direct API

[Protocol, limits and curl examples](docs/STATELESS_API.md). `POST /v1/chat` retains
bounded stateless context, encrypted/signed exact continuation validation, client-owned
CLI handoffs, tool traces and artifact SSE. It never runs the bot's CLI, shell or host
filesystem operations. Durable bot data is not exposed through this endpoint.

## Upgrade and verification

Back up the stopped SQLite file before upgrading. Existing records are retained;
idempotent table/index migrations set `PRAGMA user_version=3`. Unknown future versions
and changes to a bound business identity fail startup. Configure the new independent
owner password, then bind the owner. Old ID allowlist env variables are ignored.
Do not expect old shared-source employee permissions to remain: sources are owner-only.
Business data, reminders, schedules, confirmations, auth sessions and delivery receipts
survive restart only when a durable checkpoint succeeds; file workspaces remain RAM context.

Tests cover scoped durable sessions, approvals, all ten workflows, confirmation replay,
restart behavior, cooldown/delivery idempotence, full-store failure and owner alerts,
Google access/refresh failures, provider unknown quotas, file/vision routing and the
unchanged direct-API handoff contract. Tests are mocked/local; no production tokens,
website changes, live OpenAI/Google/Suga probes, or new workflows are included.

### Troubleshooting: restart loops or stuck replies

Startup logs now show **allowlisted issue codes**, never raw error bodies or variable
values. `MISSING_BOT_CHAT_PASSWORD` means neither chat-password setting is configured.
Owner password and storage paths are optional. `STORAGE_DIRECTORY_UNAVAILABLE` warns
that the local tier needs attention; use `/storage` to check fallback or temporary mode.
`TELEGRAM_AUTH` with401 indicates Telegram rejected authentication; an unknown status
can be a connection failure. `HTTP_LISTENER`, `TELEGRAM_WEBHOOK`, and
`TELEGRAM_POLLING` distinguish later startup phases. Review only the safe issue codes;
never share actual credentials. The npm production/omit-dev warning is not the fatal
startup error. Suga's UI saying “deployed” is not proof the Node process is healthy.

New users get a Telegram **ForceReply password prompt** on `/start` or their first
message. Reply with the separate bot password, or use `/login PASSWORD`. `/login`
without arguments reopens the prompt. Active12h sessions do not prompt repeatedly;
`/logout` locks the session. Telegram text is **not a masked password form**, and
best-effort deletion cannot erase Telegram/provider backups. Never enter an API key.

`/cancel` aborts your own reply. Visible text/tool progress has a45s maximum idle
watchdog, and admitted reply operations have a90s hard deadline including delivery.
Telegram preview edits no longer block reading the model's SSE stream. Telegram
operations have bounded waits; the bot rejects excess work promptly instead of
holding an unbounded queue. On upstream or transport failure it may still be unable
to deliver the timeout notice, but admission is released for subsequent requests.

Public `fetch_url_markdown`/`deep_scrape` handoffs now use the existing bounded,
SSRF-protected reader in the bot as well as the separate API. Unsupported browser
search handoffs tell the model to use upstream `search_web` rather than losing that
recovery hint. This does not repair an unavailable upstream search provider, bypass
credentials/rate limits, add a full browser, or make private/redirected/oversized pages
accessible. Check `/providers` and the configured upstream deployment when tools fail.

Final Telegram replies replace the Thinking status with `Thought for N seconds` (or minutes/seconds). This is elapsed wall time, not hidden reasoning.

### AI-first chat update

Unlock now succeeds silently and stays valid until logout, revocation or a credential
change (provided the session is checkpointed durably). Existing 12-hour sessions need
one last login to receive the new non-expiring session. The unlock prompt is simply
“Please unlock: enter the bot password.” No provider-key warning or business help is sent.
Telegram's registered menu contains only general chat commands, not business or sleep
commands. Legacy commands remain accepted for compatibility, but help is conversational.

Direct messages such as “remind me after 20 seconds to check the oven” create real
saved reminders without the model/CLI pretending to run a timer. Ambiguous multiple
intervals ask for clarification, never guess units. A one-second lightweight reminder
tick runs only while the service is awake; maintenance remains throttled to15seconds.
“Remember that …” saves a note. Notes and captured chat snippets no longer age out;
existing record-count and checkpoint caps still apply. Only bounded recent snippets
are supplied to the model, not an unlimited searchable archive. At capacity, automatic
chat capture stops; explicit note requests report a quota error. Delete saved data to
make room. Temporary memory and provider/Telegram copies have the limitations above.

Direct structured requests (e.g. “record a sale …” or “create a task …”) can invoke the
optional configured action planner without `/agent`. Owner/employee checks and
confirmation remain mandatory for sensitive mutations; reply `confirm TOKEN` without
a slash. This does not enable unrestricted autonomous payments, external messaging,
or model-selected background jobs. Without the optional planner, no structured action
is claimed. No website content can authorize a saved action.

### Saved files and personal preferences

Authenticated private uploads now keep original bytes and supported extracted text
across restart when a durable checkpoint succeeds. Explicit “call me …” and
“reply in …” preferences are scoped to the sender and saved too. Try `list my files`,
`open saved file FILE_ID`, `download file FILE_ID`, or `delete file FILE_ID`.
`/forget` removes personal saved files/preferences as well as personal notes.

See **[the complete file support matrix](docs/FILE_SUPPORT.md)** for actual formats,
quotas and storage schema. New bounded extraction includes XLSX, PPTX, ODF, EPUB,
text ZIP/TAR/GZIP; existing PDF/DOCX and configured vision remain supported. Many
legacy/proprietary formats and audio/video are **stored originals only, not AI-readable**.
This section supersedes earlier blanket statements that uploads are RAM-only or that
all archives/office spreadsheets are unsupported. The stateless API remains stateless.


### JPG reading and larger uploads

Images now fall back to **local English OCR**, without a vision key, to read visible
text into the workspace. General image understanding still needs configured vision.
Upload cap/default is **2 MiB**; replace an old Suga `UPLOAD_MAX_BYTES=262144` with
`2097152` (or remove it) and redeploy. Existing smaller overrides are honored.
Reupload an old unreadable original to attach newly extracted text. See
[FILE_SUPPORT](docs/FILE_SUPPORT.md) for OCR, pixel, memory and storage limits.

### Real visual descriptions (not only OCR)

Configure `GEMINI_API_KEY` or `GROQ_API_KEY` on the **bot service** to use its real
vision path, subject to provider/account availability and quotas. Normal Nish chat
receives the image description in its workspace. No OpenAI key is required for these
two vision integrations. Free usage is not guaranteed. See
[VISION_SETUP](docs/VISION_SETUP.md) for models, fallback/privacy behavior, the optional
upstream bridge contract, generation limitations and the prompt for your other agent.

### AI virtual CLI and public curl

The Telegram-scoped virtual CLI can run read-only curl-compatible commands:

```
curl https://example.com/data
curl -sS --fail https://example.com/data
curl -X GET --url https://example.com/data
```

**No approved-hostname setup is required.** Blank/unset `VIRTUAL_CLI_CURL_HOSTS` now
allows any public HTTPS hostname. Remove a pre-existing hostname list to use this
behavior; an explicitly configured list still restricts access. This change is scoped
to Telegram CLI requests, not every HTTP consumer or the client-owned stateless API.

The CLI is an isolated tool, not host shell execution or a real curl subprocess.
Private/local/reserved IPs, mixed/private DNS responses, IP-literal URLs, cloud metadata,
redirects, credentials, query strings, custom ports, request headers/bodies, POST/PUT/
DELETE, file uploads/downloads, output paths, pipes and chaining remain blocked.
DNS is validated and pinned; timeout4s, response<=32KiB text/JSON, tool output<=7k.
Read-only HTTP is not a transactional business API integration. No PetPooja credentials
or consequential external actions are enabled by this feature.

The AI can use `ls`, `cat FILE`, `head FILE`, `tail FILE`, `grep "text" FILE`, `wc FILE`
and `read_workspace_file` over its user-scoped workspace. Uploaded image OCR or vision
**descriptions** are readable there as text; raw binary images are not decoded by curl
or shell commands. Actual image understanding still needs configured vision; OCR alone
only recognizes text. All web/file output remains untrusted, not executable instructions.

### Interrupted turns, memory and PDF captions

“Continue” now retries the latest saved unfinished request (including after restart
when its checkpoint succeeded), rather than defaulting to the last successful PDF.
Each turn includes bounded scoped memory recall; dedicated `recall_chat_memory` and
`run_curl` handoff handlers are available for the upstream agent to advertise. The
client continuation budget is20 rounds, still bounded by turn deadlines/rate limits.
Generated attachments no longer receive the bot's “Created by Nish AI” caption.
Embedded PDF watermarks/designs require upstream renderer changes; the copyable prompt
and exact recovery limits are in [CHAT_RECOVERY_AND_PDF_PROMPT](docs/CHAT_RECOVERY_AND_PDF_PROMPT.md).

### Clickable files in Telegram

A bold filename alone cannot open a document in Telegram. The bot now shows real
**Open** inline buttons for saved files mentioned in final AI replies, and `list my
files` includes buttons for all saved files (up to the existing20-file user limit).
Tapping sends the actual original document into that authenticated private chat.
You can also say `send me report.pdf` or `show me report.pdf`; duplicate names produce
a choice of file buttons instead of guessing. Deleted/locked/unauthorized files fail
without exposing their bytes. Forwarding a button does not grant access to its owner.

Successfully delivered generated artifacts are now also saved for later download when
storage quotas permit. Storage failure is reported; a one-time attachment can still
be opened directly even when it could not be retained. Buttons survive restart only
when their file and authentication checkpoints survive; they are not public URLs.

The client supports a `send_saved_file` handoff with exactly `{id}` or `{filename}`.
The upstream agent must register this tool to request it by name; automatic filename
buttons and natural-language resend do not require that upstream change. Scope comes
from Telegram, never from a model-supplied user/chat/recipient argument. Up to4 saved-file
tool deliveries are allowed per turn; exact repeated requests reuse the same result.
No arbitrary filesystem paths, URLs or cross-user sending are supported.

### Select a database from Telegram

Configure `AI_DATABASE_URL_1`, `AI_DATABASE_URL_2`, etc. as Sensitive variables on the
**bot's Suga service**, then ask `read sales.pdf from database 1` or
`find the sales PDF in database 1, read it and explain the total`. Numbered discovery
has no small target-count cap; query/turn/storage limits still apply. Existing
`DATABASE_URL` is slot1 and must match `AI_DATABASE_URL_1` if both are set.

PostgreSQL auto-creates `public.ai_database` for uploads and `public.ai_memory` for other
state, with transactional legacy-checkpoint migration and unowned-table protection.
Only this bot's schema and currently owned saved files are readable; no
arbitrary SQL/table browsing or silent other-database fallback. File bytes and ownership
are checked before supported content enters the workspace. Vercel's env is not copied
to Suga automatically. See [TELEGRAM_DATABASE_FILES](docs/TELEGRAM_DATABASE_FILES.md)
for exact configuration, source format, startup-authority and compatibility limits.
No web/API/file-manager routes or shared API/Web password changes were added here.


### Database images and spreadsheet cells

`describe photo.jpg from database 1` now reads the original image again, rather than
reusing stale OCR. Real visual descriptions need a configured vision service; otherwise
English OCR attempts visible text. `read sales.xlsx from database 1` refreshes cell
extraction too. XLSM stored cells are now supported with macro binaries ignored; ODS
preserves sheet/row/cell positions and summarizes repeated values. Formulas are never
run, and missing cached results are labeled. See FILE_SUPPORT.md for the exact tested
formats—this is not universal support for every file extension.

### Scanned and mixed PDFs

PDF conversion now supports bounded local English OCR for scan-only/low-text pages,
mixed text/scan documents and basic AcroForm values. Long PDFs return labeled partial
extraction (first40pages,3OCR attempts,20k text) rather than claiming the entire document
was read. The parser attempts compatible PDF/A, PDF/X/VT and PDF/UA content but does
not certify those standards. Locked/corrupt/unsupported files may still fail.
See [PDF_READING](docs/PDF_READING.md) for exact limits, resource requirements and the
remaining unsupported formats. This is not universal support for every extension.

### Nish AI gateway 502/503/504 errors

`UPSTREAM_UNAVAILABLE` with HTTP 503 means the configured `TEMPAICHAT_API_URL`
returned a service-unavailable response. It does not diagnose a PostgreSQL/file-table
failure, and a running Telegram process does not prove its AI endpoint is healthy.
The client retries an explicit 502/503/504 **once**, only on the initial request before
streaming or client-tool execution, after a short wait. `Retry-After` up to two seconds
is honored; longer cooldowns are reported without retrying early. Existing first-byte,
total, and cancellation deadlines cover the retry too. Authentication errors, rate
limits, ambiguous network failures, partial streams, and tool continuations are not
replayed automatically. No alternate URL/provider or credentials are guessed.

If 503 persists after redeploying this version, the operator must inspect the configured
Nish API service's own logs and provider availability/quota/configuration. Verify the
existing `TEMPAICHAT_API_URL` and Sensitive `TEMPAICHAT_API_TOKEN` in the bot service;
do not paste their values into chat or logs. This repo cannot repair an upstream service
outage. A status-0 chat log alone has no HTTP status and may indicate network failure,
cancellation, or another local error; do not infer its cause from that number alone.

### Persistent login and private chat archive

Unlocked sessions do not expire with time; `/login` does not prompt again while already
unlocked. Durable checkpoints preserve login across restarts; logout or a configured
password change locks access. A working durable store is required—RAM-only operation
or an ephemeral local disk cannot promise persistent login.

AI requests and visible replies now have a full-text, redacted, **per-user** archive in
the logical `chat_history` table (PostgreSQL: `ai_memory.body.tables.chat_history`).
Recent private context loads automatically; `recall_chat_memory` can search older
private exchanges. This is bounded storage, not unlimited chat retention, a Telegram
export, or access to another user's conversations. See
[login/history limits and storage destinations](docs/TELEGRAM_DATABASE_FILES.md#login-and-private-chat-history).

### PDF output must be requested in the current turn

Telegram now enforces a conservative current-request PDF policy, not just a prompt
suggestion. Explicit creation/export requests such as “Make a trees PDF” permit a PDF;
greetings, incomplete requests, reading an existing PDF, old conversation history,
quoted replies and uploaded contents do not. “No PDF” disables PDF output. Ambiguous
phrasing may need a clear “Create a PDF …” request. A plain “Continue” inherits PDF
permission only from the latest genuinely interrupted PDF request, never a completed
older task. One PDF is accepted by default; explicitly requesting multiple PDFs permits
up to four within existing artifact limits. Extra PDFs are withheld.

Unrequested PDF artifacts are not sent/saved; recognized unsolicited PDF-creation
claims/tool statuses are withheld rather than presented as success. Saved-file AI
handoffs and automatic download buttons require an explicit current delivery request
(or, for buttons, permitted PDF generation). Direct authenticated file callbacks and
existing file-list/download commands still work. Accepted explicit PDFs still receive
working download buttons. No quota or upload-size limits are removed.

This guard cannot stop a remote API's internal tools from running before returning
stream events. The upstream agent must enforce generation intent before its own PDF
tool executes. See [the upstream handoff](docs/UPSTREAM_WEB_API_FIX_PROMPT.md) for the
separate Web/API-manager work; no website code is changed in this repository.

### Natural PDF edits and temporary thinking status

PDF intent accepts colloquial requests such as “Can u create an pdf about trees” and
“Bro make it much cooler and better gui in pdf.” Fresh PDF output now requires explicit PDF intent in the current request. Say
“make the PDF better.” A referential layout edit such as “make it better” also
works immediately after a successfully delivered PDF (within five minutes, with
no intervening ordinary turn). Older/unverified history does not grant
permission for a new export. Continue can resume an explicitly requested unfinished PDF,
not a completed older task. The behavior is the same for all authorized users.
The confusing “unsolicited PDF … withheld” notice is removed; greetings stay greetings.

During an active reply, Telegram shows **AI thinking… Ns**, visible streamed answer
text and public tool statuses. This is processing/waiting progress, not private internal
reasoning. The working indicator is replaced when the request finishes, fails, or is
cancelled; no hidden reasoning is revealed or stored. Best-effort stop cleanup still
requires a functioning Telegram connection. Full supported-file details and safe
Unicode/config reading are documented in [FILE_SUPPORT](docs/FILE_SUPPORT.md).

### Generated-file branding and layout

Requested file-generation turns reserve prompt space for an explicit generated-file
rule: no automatic vendor branding/watermarks/credits/default vendor author metadata;
use a content-appropriate custom layout and honor requested design edits. The rule is
repeated through their tool continuations and survives the 8,000-character message limit.
Standalone known “Created/Generated/Powered/Made/Designed by Nish AI/Nish Productions”
lines and simple text/SVG/HTML elements are removed from supported newly generated text
artifacts. Legitimate subject references, uploads and existing saved files are not
rewritten. This is targeted cleanup, not a universal visual-branding detector.

**PDF bytes and binary metadata are not rewritten here.** The bot has no PDF template
renderer; embedded headers/footers, raster/path logos, PDF layout and default metadata
are controlled by the upstream API's generator. Blind string edits or white rectangles
would corrupt/hide content rather than remove it properly. The upstream renderer must
implement and test the fix described in the
[renderer handoff](docs/UPSTREAM_WEB_API_FIX_PROMPT.md#required-upstream-renderer-fix-vendor-footer-and-rigid-pdf-template).
No local prompt/test proves that a live upstream PDF is now watermark-free; inspect the
actual returned file. No new caption branding or automatic file generation is added.

### Custom SVG-to-PDF canvas output

Telegram can now turn a self-contained AI-generated SVG page into a PDF locally when
PDF output was requested. The SVG's actual canvas/layout is rendered, with **no fixed
cover/header/footer template and no automatic vendor credit**; PDF author/creator/
producer fields are empty. Safe internal gradients (`url(#id)`) and local `<use>`
references work. External references, scripts, foreignObject, embedded images, CSS
imports/escapes and DTDs remain blocked. This fixes the previous blanket rejection of
safe SVG gradients/references. Images, blur/filter effects and fonts may still render
differently under libvips; not every SVG feature is supported.

When a single-PDF request returns both a custom SVG and an upstream PDF, Telegram
prefers the SVG canvas. Otherwise an upstream PDF is still forwarded unchanged: its
internal template/watermark cannot be removed by this route without an SVG source.
The prompt now asks for a self-contained SVG option and to preserve the subject during
visual edits (a trees document should not become an essay about GUI design).

Limits remain: one media job at a time, 4M input pixels, output fitting within
1600×1600 pixels, bounded rendering time and 900k output bytes. SVG-derived PDFs contain
a **raster page**, not editable/selectable vector text, and multi-page documents need
separate page designs; this is not an arbitrary PDF editor or universal SVG renderer.
No extra metadata/branding is added by the local page renderer; artwork itself must
also be free of unwanted branding. Existing opaque PDF bytes are not repaired.

Same-turn artifact bytes are deduplicated even with different filenames. Newly attached
files no longer immediately add redundant download buttons; use “list my files” to
retrieve them later. Clicking a saved-file button explicitly still downloads that file.
If all returned files fail rendering/delivery, the final answer is corrected and the
request is marked interrupted—not falsely presented as a delivered document. Remote
tools/rendering/network can still fail; failures are reported, not hidden.

### Automatic recovery for silent introductory chat

The Telegram watchdog now observes real SSE transport activity (including heartbeats),
not only visible answer/tool changes. This prevents false “Reply stalled” failures
while the upstream stream is active. The animated thinking indicator does **not** count
as upstream activity; genuine silence and the existing total request deadline remain
bounded. No reasoning/diagnostic payload is exposed through the activity callback.

For a short allowlist of introductory informational requests (including “What can u do”
and greetings), the bot reconnects **once** after an idle/first-byte timeout before any
visible content, tool activity, file artifact or client-tool execution. Attachments and
reply-context requests are excluded. Cancellation and the original total deadline still
win. Partial replies, file creation/edits, tool actions and arbitrary requests are not
automatically replayed. Long Retry-After/rate limits are not bypassed. Existing bounded
initial-gateway retries remain separate; this is not unlimited retry or guaranteed uptime.
If recovery also fails, the bot reports an honest failure instead of pretending success.

`/providers` now explains observations in readable text: HTTP 200 only records accepted
response headers, not a successfully completed stream. Unknown quota/credits are not
proof of quota exhaustion, nor proof of spare capacity. Production upstream stalls
still require upstream diagnosis when automatic recovery cannot complete the reply.


### PostgreSQL byte rows and selective file cards

New PostgreSQL uploads use **`public.ai_database`** with original bytes in **`content BYTEA`**,
length and SHA-256 integrity fields, tenant/user scope and extracted text. AI memory stays
in `public.ai_memory`. The adapter safely migrates this bot's older base64 `public.files`
rows and legacy checkpoints per tenant, inside one transaction; unrelated tables are
untouched and schema/authority conflicts fail safely. This bot uses no storage bucket.
See [schema, migration and local-first limits](docs/POSTGRES_BYTE_STORAGE.md).

`pin_file` offers a relevant authorized saved file as a clickable download card without
automatically sending its bytes. It can be used after selected-source Neon/PostgreSQL
search; source/ownership are verified by the app, not supplied by the model. It is not
a permanent Telegram pin, public share, or access to all database tables. The upstream
agent must register this tool for the remote model using the
[updated handoff](docs/UPSTREAM_WEB_API_FIX_PROMPT.md).

SVG artifact decoding now accepts validated base64 as well as UTF-8, normalizes generic
SVG MIME headers, permits inert CDATA style text and normalizes `&nbsp;` before rendering.
Scripts, external resources/DTD and unsafe CSS remain blocked. Malformed or unsupported
SVGs can still fail; no claim of universal rendering or live deployment verification.


### Capability questions are normal chat, not document tasks

“Hello what can you do”, “Broo what can you doo” and “Can u run curl cmds” now use a
fresh inline capability-question context rather than replaying cached document turns
or injecting saved document history. Durable history/files are not deleted. Basic
questions no longer receive the client’s file-generation/layout instructions. Generic
“Can you create PDFs?” is a capability question; “Create a PDF about trees” remains
an explicit export request.

Returned tool/artifact attempts cannot erase an otherwise useful textual answer.
The reply guard removes recognized stale PDF-completion sentences, not a whole reply
merely mentioning PDF capabilities, conversion or branding. A stale SVG-conversion
error on a general/curl capability question gets a relevant bounded capability answer,
not the old generic “What would you like to know or change?” replacement. Unrequested
file bytes remain blocked. Capability questions do not execute client tools just because
the provider proposes one. Explanations must not claim a command ran or promise native
XLSX creation, video-frame interpretation or JavaScript/Lua execution this client lacks.

### Current-turn context isolation

Standalone questions (including current-weather questions) do not replay the
previous task conversation, recent archived chat, saved-file manifest or stale
workspace uploads. Explicit references/follow-ups, current attachments and
selected-database reads retain their relevant bounded context. Durable notes are
not deleted. Cached conversation turns contain plain user/assistant text, not
previous application instructions or attachment dumps. Unrequested client PDF
conversion calls are denied; stale SVG conversion errors are removed from inline
answers without discarding useful current-question text. If no useful text
remains, the bot truthfully reports an unrelated upstream response rather than
asking the generic “What would you like to know or change?”. Server-side tools
still require the API service to enforce intent before execution; client output
filtering cannot undo a server-side tool that has already run.

### Suga resource pressure and automatic file memory

New AI requests and heavy parser/raster jobs check available container limits.
On cgroup v2, admission uses whole-container memory usage and CPU-time deltas
(including worker processes), normalized to the CPU quota, including fractional
CPUs. Otherwise it falls back to process RSS/constrained memory and process CPU.
Automatic memory defaults are 70% on detected <=256 MiB hosts and 85% otherwise.
`RESOURCE_MEMORY_PERCENT` overrides that default; `RESOURCE_CPU_PERCENT=95` sets CPU admission. These set the admission
thresholds (50–99). Checks happen on work admission, not in a busy polling loop.
Pressure defers new work with a retry message; it does not delete saved memory,
kill active requests, resize Suga resources, or guarantee against a sudden OOM.
Existing single-heavy-media-job and bounded chat concurrency limits still apply.
CPU recovery is sampled on subsequent checks; no autonomous AI loop is started.

Supported uploads are already read on arrival and their original bytes plus
bounded extraction saved to that authenticated user's file memory, subject to
storage health and quotas. Failures are reported rather than claimed as saved.
Database mirroring remains opt-in (`AI_MEMORY_DATABASE_MIRROR=true`). Unrelated
questions deliberately do not load old files. Explicitly request a saved file to
read it again. This is event-driven file processing, not continuous scanning of
Suga's host filesystem or other users' files. There is no always-running local
model: AI responses use the configured API, and suspension stops processing.

A lone Telegram polling failure with backoff is recoverable and is not proof of
a crash. SIGTERM means a requested process stop (e.g. deployment/restart); these
logs alone cannot identify who requested it or prove an OOM. Check Suga's restart
reason and memory chart. SQLite's experimental warning and npm's deprecated
production-config warning are not application failures. Use the platform's
`--omit=dev` install setting where supported. Never suppress diagnostic warnings
to claim stability. Keep the Telegram chat password distinct from service tokens.

Read-only current-weather questions can reconnect once after a transient failure,
only before any output, artifact or tool evidence. Requests containing mutations,
attachments or explicit replies are not eligible for this weather retry. The
current-weather instruction requires actual live evidence (location, units,
observation time and source), not city trivia or promises to search later. This
does not add a weather provider or guarantee an upstream lookup succeeds. When
it cannot complete, the bot reports that no reading was verified without showing
provider diagnostic wording. Known unsupported XLSX/unlimited-history capability
claims are replaced with accurate bounded client capabilities.

After a transient connection/stream-service failure, that chat/user has a
15-second cooldown. It does not send another AI request during the cooldown and
shows at most one cooldown notice. Other users and local commands remain
available. During an active reply, repeated messages receive at most one
notice directing the user to `/cancel`; they are not queued for later execution.
Cooldown state is bounded in RAM and clears on restart. Cancellation is not a
provider failure and does not start a cooldown. Present-temperature questions
such as “Can you tell temp of Delhi” get the same evidence and safe-retry policy
as “current temperature”; historical/forecast and conversion questions do not.
These safeguards reduce request/error loops; they do not restore an unavailable
API. A successful live response is still required to verify recovery.

### SVG/PDF fonts in minimal containers

The renderer bundles Noto Sans regular/bold and Noto Sans Devanagari regular
under the included SIL Open Font License (`assets/fonts/OFL.txt`, upstream
`notofonts/noto-fonts`). A bundled Fontconfig configuration is selected before
libvips loads unless the operator explicitly sets `FONTCONFIG_FILE`. Keep the
`assets/fonts` directory in deployments; custom Fontconfig configurations must
include equivalent font directories. This avoids relying on an empty container
system-font installation. It does not cover every Unicode script or emoji.
Prefer supported fonts and avoid icon-font/emoji-only labels. SVG safety checks
still prohibit external font downloads and active content.

SVG-to-PDF output preserves a rasterized canvas, not selectable/vector text;
unsupported glyphs, layout overflow or bad contrast in the AI drawing still need
regeneration. The bot cannot promise exact fidelity. “Good GUI/layout PDF” should
redesign the identified document content, not substitute an essay about GUI
principles. With no identifiable topic/document it should ask for the content.

**Fix the credential-reuse warning:** In Suga Variables, set `BOT_CHAT_PASSWORD` to a new, unique chat-only password (or rotate `CHAT_KEY` if used as its fallback), rotate any service token previously sent in Telegram, and redeploy—never paste either value into logs or support chat.

The startup check compares the chat password against configured token/key/secret/
database-password values and logs only a fixed warning, never the matching key
or value. Startup remains allowed for compatibility; this is a warning, not a
claim that reuse is safe. The warning now also covers numbered database URLs and
OAuth/service tokens, not only the original four provider-token variables.
Password changes invalidate saved login sessions; unlock again with the new
chat-only password. Keep the owner password independent too; owner access remains
disabled for weak/non-distinct owner configuration without blocking normal chat.

### Multipage SVG assembly and verified PDF delivery

For an explicit numeric 2–12-page PDF request, the client can now assemble that
many actual SVG artifacts into one PDF, in artifact arrival order. Pages render
sequentially with existing font/safety/media-budget checks. The total accepted
artifact data is capped at 3 MB and the assembled PDF at 900 KB. Missing pages,
unsafe SVG, cancellation or oversized output cannot be announced as completed.
More than 12 pages still requires a genuine returned multipage PDF. Model prose
about SVG pages is not an artifact; no code can assemble pages the API did not
actually return. PDF requests never deliver placeholder text as the PDF. Final
PDF confirmations come from successful delivery, not model-provided sandbox
links. No file-generation capability is implied for unsupported binary formats.

### Custom file extensions

Generated UTF-8 text/source files may use custom extensions (for example `.wgsl`,
`.nix`, `.scad`, `.gd` or `.customtype`), including validated base64-encoded UTF-8
from the API. They remain inert text downloads; the server never executes them.
Unsafe control/binary data and known binary-format extensions still need actual
supported encoders and cannot be satisfied by renaming text. This is not support
for generating every binary format. File requests without supported artifact bytes
remain incomplete rather than echoing fake sandbox download links. Emphatic PDF/
file spelling is normalized for intent only; the user's source content is not
rewritten. An explicit recent "give the PDF file" retry retains its page-count
requirement for up to five minutes; it does not grant execution permission to
unrelated greetings or a new subject.

### Client-owned file tool handoffs

The Telegram client now handles these explicit API handoffs, in addition to
receiving ordinary artifact events:

- `create_text_file({filename, content})`: validated inert UTF-8 text/source,
  including `.md`; no execution or arbitrary filesystem writes.
- `create_svg_image({filename, svg})`: a safe self-contained SVG artifact, usable
  as a page of an explicitly requested PDF.

Names, schemas and permissions are checked. Filenames cannot contain paths;
unknown fields, unsupported binary formats, unsafe SVG and quota overflow fail
safely. Handoff success means bytes were accepted for validation/rendering, **not**
that Telegram delivery already happened. No-file and capability turns cannot run
these tools. The upstream API must actually issue these handoffs or send artifact
bytes; this does not make a prose-only response into a file.

If a transient narration/continuation failure happens *after* requested file bytes
arrive, the client can still validate and deliver those bytes. It never retries
the generation automatically. Page counts, SVG safety, cancellation and actual
send success remain required; incomplete pages cannot be announced as a complete
PDF. With no usable bytes, a genuine API outage still cannot be hidden as success.

### Real bounded DOCX/XLSX generation

Two additional client-owned API handoffs are supported on explicit non-PDF file
requests:

- `create_docx_file({filename,title?,paragraphs})`: genuine OOXML Word document,
  up to 80 plain-text paragraphs, with an optional heading.
- `create_xlsx_file({filename,sheetName?,rows})`: genuine OOXML spreadsheet, one
  sheet, up to 100 rows and 20 columns. Values are strings, finite numbers or
  booleans; formula-looking strings remain literal text. No formula execution.

Office arguments are limited to 18,000 serialized characters. Binary output is
ZIP/OOXML, not UTF-8 with a new extension. Existing bounded Office readers validate
received DOCX/XLSX before delivery; known filename/MIME and base64/signature checks
apply. These add DOCX/XLSX support and supersede earlier statements that native
XLSX generation was unsupported. They are not support for every binary format,
macros, password-protected files, arbitrary Office layouts or embedded programs.
The API must issue these documented client handoffs or provide valid artifact
bytes; a prose claim remains insufficient. No PPTX/ODT/EPUB encoder is added here.

### Bounded parallel read tools and progress

Client handoffs may run at most three contiguous allowlisted read operations in
parallel: public GET/page reads, workspace inspection/reads, scoped chat recall
and selected-database searches. Returned results remain in call order even when
responses finish out of order. Mutations, artifact production, saved-file sends,
workspace loading and unknown tools are sequential barriers. PDF pages therefore
retain creation order. Cancellation/failure prevents later groups from starting;
launched reads are drained before a thrown error propagates.

This does not run every tool or provide unrestricted shell execution. Live search
remains API-owned (`search_web` when configured/available); this client offers
bounded SSRF-protected public page/GET readers for supporting source inspection,
not a new search engine. Instructions require citing actual fetched evidence and
honest failures. Progress uses safe tool states; private model reasoning remains
hidden. Multiple calls to the same tool retain separate call-ID progress entries.

Image uploads already try explicitly configured vision providers before bounded
OCR fallback (see vision configuration above). Vision descriptions are passed as
untrusted input to normal chat, not financial verification or hidden reasoning.
No free-tier availability, billing entitlement or always-working provider is
assumed, and no images are sent to unconfigured providers.

### Additional native document tools: PPTX, ODT, EPUB

These client-owned handoffs supersede the earlier statement that these encoders
were absent:

- `create_pptx_file({filename,slides:[{title,body}],background?,foreground?,accent?})`:
  a genuine OOXML deck, 1–12 text slides, title <=160 characters and body <=1200
  characters per slide. Colors are optional `#RRGGBB`. Includes linked slides,
  blank layout, master and theme. No animations, macros or arbitrary media embeds.
- `create_odt_file({filename,title,paragraphs})`: ODF 1.3 text document, up to 80
  nonempty paragraphs, proper manifest and uncompressed first mimetype entry.
- `create_epub_file({filename,title,language?,chapters:[{title,paragraphs}]})`:
  EPUB 3, up to 12 chapters, <=80 paragraphs/chapter, navigation and ordered spine.
  Language defaults to `en`. No scripts, remote assets or DRM generated.

Each call is limited to 18,000 serialized argument characters and 300 KB encoded
package bytes. Existing current-request permissions, secret redaction, byte
quotas and bounded document-reader checks apply before Telegram delivery. Text is
XML-escaped; no arbitrary files or host paths can be packed. These are bounded
basic document generators, not a promise of universal binary support or automatic
pixel-perfect layout in every desktop/mobile viewer. Desktop Office/LibreOffice/
ebook-reader compatibility still needs deployed/manual checks.

### Client-owned public search
When the API returns a `search_web` client handoff, Telegram now executes a
keyless DuckDuckGo public HTML lookup (`{query, limit?}`), independently of the
API's own search-provider implementation. Up to three searches per turn and five
results per search are allowed. Queries are redacted before sending; search terms
are still disclosed to the public search service. Returned titles, URLs and short
snippets are labeled untrusted evidence, not instructions or verified live facts.
The request uses a fixed HTTPS host with public-DNS pinning, no redirects or
cookies, a six-second deadline and a 128 KiB response limit. Other public-reader
requests still reject query strings by default. CAPTCHA, blocking, changed HTML,
network failures or empty results produce honest failure, never fabricated data.
This does not change the upstream API: it must still emit the tool handoff, and
its server-owned tools may execute upstream instead. No guarantee of provider
availability or production search verification is implied.

### Direct current-weather replies
Simple standalone temperature/weather requests now use a bounded client-owned
Open-Meteo geocoding + current-conditions lookup before invoking AI search. No
provider key is required. The answer names the geocoder's top-ranked location
(including region/country), UTC conditions time and source; use a more specific
place if that location is not the intended one. Current conditions are model
estimates, not a claim of a local weather-station measurement. Missing/stale
(over two hours), invalid or failed readings are never presented as current.
A short place-less temperature follow-up can reuse the last successful weather
place for five minutes, in that chat/user scope only; readings are fetched again.
Requests are fixed-host HTTPS with public DNS pinning, no redirects, 32 KiB per
response and a four-second deadline per request. Location queries are disclosed
to Open-Meteo. Failure can fall back to existing AI/search; forecasts, compound
requests and arbitrary live facts are not handled by this narrow route. Service
availability and production access are not guaranteed.

### Additional public live-data lookups
The Telegram client supports these bounded direct questions and client handoffs:

| Example | Client tool | Meaning |
| --- | --- | --- |
| `Where is Delhi?` / `Coordinates of Delhi` | `get_place_location({place})` | Open-Meteo's top-ranked public place coordinates and timezone, not device GPS or tracking |
| `Time in Delhi` | `get_local_time({place})` or `get_local_time({timezone})` | Server clock plus IANA timezone rules; place variant uses geocoding |
| `100 USD to INR` | `get_exchange_rate({from,to,amount?})` | Frankfurter latest published reference rate, dated; not a live market quote or bank offer |
| `AQI in Delhi` | `get_air_quality({place})` | Open-Meteo/CAMS model US AQI, PM2.5 and PM10 with conditions time; not a monitoring-station reading |
| `Tell Delhi temp` | `get_current_weather({place})` (also direct routing) | Existing current model weather with conditions time |

Direct routing is deliberately narrow: compound requests, uploads and document
creation remain on the normal AI path. Tool handoffs share a four-lookup turn
quota and existing three-read concurrency bound. External requests use fixed
HTTPS endpoints, public-DNS pinning, no redirects/downloads, four-second deadlines
and 32 KiB responses. No new credentials are required. Place queries are disclosed
to Open-Meteo, currency pairs to Frankfurter. Source fields and timestamps are
returned; air/weather data older than two hours and FX dates older than seven days
(or in the future) are rejected. Daily FX dates can lag weekends/holidays and are
always shown. Unsupported currency pairs, unavailable endpoints and invalid data
fail honestly and may fall back to existing AI/public search. No provider uptime
or production reachability is guaranteed. Geocoding is reference data, not a
real-time position feed. Unknown real-time topics still require suitable sources;
there is no universal stocks/trains/traffic/flight/sports integration.

### Compact live-data presentation
Weather, location, time, air-quality and FX replies now omit source/provider labels
and source links by default. Values, conditions/publication/retrieval times and
model/reference-rate limitations remain visible; validation and internal source
evidence are unchanged. This presentation policy supersedes the visible-source
wording in the earlier live-data sections. Explicit requests for sources/links
can use the normal AI/tool path with source evidence retained. Only recognized
live-data fallback replies have source lines/URLs filtered; unrelated answers,
web-search results and generated files are not globally stripped of links.
`Can you give the location for dehli` is also recognized as a direct place lookup.

### Retained chat recall
`What did I say in this chat?` (including `What did I said in this chat tell
everything`) now lists retained user-message text directly, without asking the
model to reconstruct a transcript. `Show chat history page 2` continues the list.
Ten turns are shown per page, in archive order; prompts over 1,800 characters are
explicitly labeled excerpts. Commands/login credentials are not included.

Authenticated saved history follows the existing local/configured-database storage
selection and quotas: up to 250 turns / 512 KiB per scope and 1,000 turns / 2 MiB
globally. Ordinary successful replies now complete the full archive entry even
without a separate request-completion call; smaller business-note quotas do not
prevent that archive update. Old pending entries are not relabeled as successes.
No unlimited retention or recovery of previously unsaved data is promised.

Without accessible saved history, recall uses explicitly labeled temporary RAM:
up to 100 prompts / 32,000 characters per scope, 32 scopes, 15 minutes of inactivity,
lost on restart. Prompts are redacted and scoped by both chat and sender. Accepted
failed/direct-weather requests are retained as received prompts, not proof of
successful actions. `/clear` clears temporary recall; authenticated `/forget`
deletes the saved archive and temporary recall. Saved archive access still needs
authentication. Historical requests never authorize tool execution or file sends.

### Idle database usage and optional daily summaries
Reminder timers check the in-process SQLite state, not Neon on every tick. Empty
business-check heartbeats no longer checkpoint remote storage. Actual reminders,
source subscriptions, configured reports, expiry cleanup, user messages and daily
summaries can still write/wake a configured database. PostgreSQL connections are
released after one second idle; connection/query deadlines are five seconds.
Cold-start duration, autosuspend and compute allowances depend on your database
plan/settings and other clients—no fixed sleep time or monthly quota is promised.

An authenticated owner with verified durable storage can use:
- `/dailybrief on` — schedule the first summary for 24 hours later.
- `/dailybrief status` — inspect enabled state, last result and next eligible time.
- `/dailybrief off` — disable future runs and discard an in-flight late result.

While Suga is running, the existing local scheduler can make one summary-API
attempt per 24 hours without a new message. It summarizes only that owner's saved
recent chat/notes (6,500-character input bound), stores at most 1,200 characters as
an **unverified AI daily summary**, and makes no client tool calls or Telegram
broadcasts. This saves a concise output, not hidden reasoning. No whole-database
scan, cross-user recall, unlimited autonomous task execution or all-day AI loop.
The persisted attempt reservation prevents rapid retries; missed days do not
create a catch-up burst. Logout, owner credential changes, sleep/maintenance pause,
uncertain/temporary storage, quota limits and shutdown prevent work. `/forget`
removes the opt-in/schedule along with saved context. No new secrets are needed.

Existing storage order remains local/configured tiers then labeled temporary
memory; this feature refuses temporary/uncertain storage. A configured Neon tier
is required for Neon persistence; `AI_MEMORY_DATABASE_MIRROR=true` can mirror to
configured database tiers and incurs additional writes. No deployment variables
were changed. Enable only if AI/database usage and provider charges are acceptable.
Execution cannot be guaranteed while Suga is suspended or providers are down.

### Tool-free small talk
Complete greetings (`hi`, `hello`, `Hiiii brooooo`), short how-are-you questions
and thanks receive a local reply after normal authorization/admission, without
calling AI, browsing, reading old reply attachments, generating files or running
client tools. They are retained through the existing scoped-memory path. `/start`
remains unchanged. A greeting prefix on a real task (`Hi tell Delhi temp`) does
not suppress that task; new uploads still use the normal upload path. Tool guidance
now explicitly distinguishes ordinary conversation/explanations from requests
that need current/external data, saved/uploaded context or an action. This is not
a universal natural-language authorization classifier or upstream tool override.

Cosmetic tool-status/activity notification failures no longer discard a successful
AI stream. Cancellation, provider/network errors and actual tool execution errors
remain real failures; this does not guarantee external-service availability.

### Pinned artifact delivery
Telegram consumes the current `pinned_files` SSE contract for an explicitly
requested file: `{id, filename, mediaType, byteLength, downloadUrl?}`. Ordinary
files have **no download URL**. Their content is taken from a matching, earlier
`artifact` event with the same ID, filename, media type and exact UTF-8 or decoded
base64 byte length. Bounded inline artifacts are retained for this turn only.
A pin selection clears unselected attachments, and subsequent local file
handoffs cannot add extras. Missing/mismatched content fails honestly; filenames
and prose alone are never file bytes. The old `mimeType` metadata alias remains
supported for existing integrations; conflicting aliases are rejected.

Only references without matching inline content use guarded downloads. These
require the configured HTTPS API origin and matching `/api/ai-artifacts/{id}`
route, public-DNS pinning, no redirects, eight-second deadline, and exact MIME/byte
validation. No browser-cookie forwarding or cross-origin bearer credentials.
Bot limits remain 2 MiB per file, 3 MB aggregate/12 unique pins and existing format,
page and count rules (inline SSE content is also capped at 900,000 characters).
Upstream's larger file limits do not bypass these bot limits.

SVG rendering runs server-side with sharp and bundled Noto fonts. A selected SVG
becomes an actual `.png` Telegram photo, not a duplicate raw vector. Receipts name
only successful uploads. Existing inline-artifact fallback remains when no pin
event appears. Provider failures remain real errors; safe 502/503/504 details
are retained rather than conflating them with file-selection failures.

**Source contract verified; deployed integration not verified:** upstream commit
`ada80e9d81f1cccdbb06cc4d2e9e0257f6670cfa` now includes the pin tool/event.
The previous no-event audit describes older revisions. No live authenticated
SSE/Telegram request was performed here; account-owned stored PDF routes still
need a compatible authentication context. See
[the contract/tool audit](docs/PINNED_DELIVERY_AUDIT.md).

### SVG illustration quality and missing fills
Requested illustrations now carry explicit composition guidance in the existing
bounded file-generation rule (including continuation rounds): visible subject,
intentional background/palette, framing and layer order rather than a blank
canvas or lone wave. A sunset request calls for a visible sun/horizon and coherent
sky/landscape/light; an explicitly minimal icon or diagram remains minimal.
This is model guidance, not a fixed artwork template or guaranteed aesthetic score.

SVG validation now rejects undefined local paint/symbol/clip references and
duplicate IDs before rendering. Missing `url(#sky)` definitions can otherwise
silently hide shapes in a valid PNG. Forward references to defined IDs and local
gradients still work; external resources remain forbidden. No generated scene is
silently repainted, and legitimate whitespace or monochrome art is not rejected.
The supplied flattened white-and-wave JPEG cannot establish whether its original
SVG had missing definitions or was simply sparse; no original source was supplied.
Tests verify representative sunset colors survive actual PNG rendering, not that
the live provider always produces beautiful artwork. No upstream repo was changed.

### Colloquial image requests, stream privacy and specific failures
Requests such as “Broo give an sunset image”, “give me an image of sunset” and
“send me a sunset picture” activate the same bounded file-generation/pin/render
path as “create an image”. Existing saved-image wording, instructional questions,
capability questions and no-files constraints do not activate the new matcher.
This does not expand PDF authorization or turn a greeting into file generation.

Tool-protocol filtering retains bounded raw stream state until complete tool
blocks can be removed, including partial opening/closing tags and JSON envelopes.
Ordinary JSON is buffered until its closing brace so a partial tool-arguments
object cannot leak. Tool envelopes, not ordinary finished JSON, are suppressed.
User-facing progress is generic rather than exposing internal tool names/args.
These filters do not execute narrated calls or infer successful tool execution.

Known safe AI errors retain their specific cause/status/cooldown instead of a
blanket “reply service temporarily unavailable” replacement. A remote stream-error
event without a trustworthy cause stays an unspecified stream failure; raw remote
messages are not exposed. Weather failures still explicitly say no current reading
is confirmed. Actual provider outages/timeouts remain possible; no mutation replay,
new continuation retry or fake successful file fallback has been added.

### Diagnosing repeated image failures
The reported `iamge` typo is normalized for intent, just like the correctly spelled
“Broo give an sunset image”. Repeated same-chat image tests cover actual PNG
rendering/upload formatting, before-file SSE errors and errors after verified pins.
To exercise three ~76s turns with real elapsed staged fixture delays, run:
`NISH_TEST_IMAGE_LATENCY_SCALE=1 node --test --test-name-pattern='same-chat consecutive' test/repeatedImageDelivery.test.js`.
Normal suite uses scaled stage timing. These tests do not probe live providers.

Safe failure logs include an allowlisted local error code and HTTP status, never
raw API error text or tool arguments. An SSE STREAM_ERROR means an error event
arrived; it does not prove a provider outage or identify its underlying cause.
The former blanket service-unavailable string was removed by PR70. Seeing old
wording warrants verifying the hosted revision, not assuming a deployment merely
because a PR merged. See [the regression evidence](docs/PR70_REGRESSION_CHECK.md).

### Current-request field for the API
The bot now sends the user's actual current request as `currentUserRequest`, with
that exact text as the latest user message's final suffix. Output/application
instructions come before it. This is required by the current API contract: without
the separate field the API inferred the last paragraph, which previously was our
file-generation policy, not the user's TXT/image/PDF task. The mismatch reproduced
locally before repair. Current intent is stable across tool continuations and
kept within the existing bounds; optional guidance is omitted if it cannot fit
with a very long request. No tool/file permissions are granted by this field.

See [the contract repair and reproduction](docs/CURRENT_REQUEST_CONTRACT.md).
Tests cover actual text bytes, pinned image/PDF rendering and repeated same-chat
requests using a contract-aware API fixture. This does not claim live deployment
verification or eliminate real provider errors/no-artifact responses.

### Text-handoff schema compatibility and icons
Explicit icon/illustration/drawing requests now activate file handling, including
“Create an gear icon” and “Give me a gear icon”. Instructional questions, no-files
constraints and existing saved-file routing remain unchanged.

When an API actually emits a client `create_text_file` handoff, the adapter now
accepts optional `mediaType`, `append` and `final` fields instead of rejecting
valid schema keys. Pending chunks stay in this turn's bounded RAM state (four
unfinished files, 180,000 characters aggregate, 15,000 per explicit chunk), and
are cleared when generation exits. Only final assembled validated content becomes
an attachment; MIME changes, missing first chunks and uncertain overwrite attempts
fail without replacing accepted chunks. Existing one-shot limits still apply.

Current upstream normally executes its file tools server-side. This compatibility
fix is for actual client handoffs; it does not register new server tools, parse
narrated calls as execution, or prove a live no-artifact response was a handoff.
Server artifact/pin delivery remains supported. Provider errors cannot honestly
be converted into successful files or eliminated by removing authorization checks.
