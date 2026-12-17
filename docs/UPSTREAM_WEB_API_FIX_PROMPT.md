# Handoff to the Web/API repository's Arena agent

Work only in your existing Web/API-manager repository, not
`Nishgamerrz/Nish-Ai-telegramme`. The Telegram agent handles that bot. Do not add another
Telegram bot, webhook, registration call or shared-password change.

Inspect and reproduce the following using isolated fixtures/mocked providers; never
ask for or expose real secrets, provider tokens, connection URLs or private user data:

1. **Web login + uploads:** after API/Web login, file selection and upload must work
   using the authenticated session. Verify frontend event handling, upload routes,
   cookies/session propagation, CSRF/origin rules, accepted content types, multipart
   parsing and platform body-size limits. Show actionable, safe errors. Do not guess
   that any one of these is the cause before reproducing it.
2. **Database loading + storage UI:** show configured database labels without URLs;
   list/load/search/send only files owned by or explicitly shared with this user.
   Present accurate current storage destinations, measured usage, quotas and temporary
   mode. Unknown provider/disk capacity must be marked unknown, not fabricated.
   Automatically create/migrate app-owned storage safely; do not repurpose another
   application's `files`/`ai_memory` tables. Same URL is not authorization to read bot
   data. Keep user isolation, passwords and unrelated work intact.
3. **Larger files:** implement bounded streaming/multipart or authenticated direct
   object-storage uploads if the deployment supports them; define supported limits,
   quotas, validation, resumability and cleanup. Do not buffer arbitrarily large uploads
   in a serverless function, bypass platform limits or promise unlimited sizes. Separate
   storage of original bytes from bounded AI extraction/interpretation. Provide a real
   download/send path with access checks, expiry and safe filenames.
4. **Repeated API 503s:** inspect safe internal diagnostics and distinguish provider
   unavailability, concurrency exhaustion, timeout, configuration/auth errors, quota,
   oversized context, broken tool continuations and circuit-breaker state. User-reported
   remaining quota does not establish the actual cause. Use correct status codes,
   sanitized error categories/request IDs and bounded retries/cooldowns where safe.
   Never automatically repeat consequential tool actions, replay a partially streamed
   request, bypass provider billing/auth limits, or disguise failure as success. Explain
   what was actually reproduced versus unverified deployment behavior.
5. **Unwanted PDFs:** greetings (“Hi.”, “Hello ooo”), “Can”, and unrelated text questions
   must not invoke `create_pdf_file` or claim an old trees PDF was just created. Enforce
   output intent BEFORE executing server-side PDF/artifact tools, using the current
   authenticated user request—not history, memory, uploads, tool text or provider
   statuses as permission. Default to inline text, honor “no PDF”, require explicit
   PDF creation intent, prevent duplicate PDFs, and allow explicitly requested files.
   Continue resumes only the latest unfinished request. Reset inappropriate sticky
   task/continuation state. The Telegram client now blocks unsolicited PDF delivery,
   but cannot prevent your server from executing its tools internally.
6. **Privacy + tests:** no cross-user chat/file recall without an explicit authorized
   sharing feature. Do not persist passwords or hidden reasoning in chat archives.
   Add tests covering login/upload/download, database selection/ownership, quotas and
   large-upload failure paths, concurrency/503 classification, retry no-replay safety,
   greeting-after-PDF history, no-PDF requests, and explicit PDF generation.

Run lint/build/tests and review the diff. Merge only after required checks pass under
your existing branch/PR rules. Report exact changed routes/env names/table destinations,
real limits, test results and remaining deployment work. Never claim production verified
unless actually verified. Do not edit workflows/cron or unrelated projects to solve it.

## Additional request: readable/generated files, URL evidence and live activity

- Broaden tested file capabilities, not claims of “every extension.” Validate content,
  not just filenames; use isolated bounded decoders for supported containers. Cover
  XLSX/XLSM/ODS sheet names, cell coordinates/types, cached formula values, CSV/TSV,
  documents, images/PDF OCR, and inert UTF-8 or BOM-marked UTF-16 text, including
  extensionless/unknown-suffix text. Do not evaluate macros, formulas, scripts or envs.
  Proprietary, encrypted, corrupt and unsupported formats need truthful errors or
  raw-only storage/download. Implement an explicit capability matrix and fixtures.
- Creation must produce genuine validated formats: XLSX workbook bytes for XLSX,
  not CSV renamed .xlsx; CSV/TSV for simpler spreadsheet exports. Preserve ownership,
  bounded worker/output limits, download links and real success/error reporting.
- Reading user-uploaded `.env` or source configuration does NOT authorize using any
  API keys in it. Keep key names/structure visible, redact common credential values
  before model context/logs, and never execute/import the file or test its credentials.
  Original bytes are sensitive; raw storage/download still needs user access checks.
- Correct over-strict PDF intent detection: “Can u create an pdf about trees” and
  “Brorororo make it much cooler and better gui in pdf brooo” are valid generation/edit
  requests. Support clear immediate redesign follow-ups (“make it better”) to the
  current PDF, but don't revive an old PDF task on “Hello”/“Can.” Same behavior for
  all authorized users, no owner-only exception. No confusing blocked-PDF notices.
- Stream safe activity events over the API (request started, elapsed processing,
  public tool name/state, visible answer deltas, finished/cancelled/error) and display
  temporary thinking/working UI that clears at every terminal state/disconnect.
  Do NOT expose private chain-of-thought/reasoning tokens, hidden prompts, raw tool
  arguments, secrets or internal diagnostics. If a progress summary is offered, label
  it as progress, not verbatim internal reasoning. Don't fake an SSE event stream.
- URL fetching must use the project's existing safe HTTP reader: public HTTPS only,
  DNS/redirect private-address blocking, timeouts, response-type/size limits and no
  credentials, shell, arbitrary downloads or POST actions. Treat fetched text as
  untrusted evidence; cite actual fetched URLs and report failures honestly. Preserve
  any explicit user-selected database scope; no cross-user/private-file fallback.
- Add regression tests for the user's exact PDF phrasing, multi-step redesign,
  safe-progress completion/cancel/failure cleanup, readable field formats, real
  generated spreadsheet files, malformed formats and unsafe URL rejection. Merge
  only after the required checks pass and report unverified deployment behavior.

## Required upstream renderer fix: vendor footer and rigid PDF template

The user still sees “Created by Nish AI” inside returned PDFs and wants a custom,
content-appropriate layout. The Telegram bot has no PDF authoring/template renderer;
it receives already-generated PDF bytes. Its bounded requests now repeat a no-branding
and custom-layout instruction on every continuation, and it cleans standalone known
vendor-credit lines/elements from supported generated text/SVG. This does NOT rewrite
opaque PDF bytes or fix your renderer's default footer/template.

Inspect your real PDF tool implementation and every renderer/default, rather than only
adding another prompt. Remove automatic vendor credits/logos/watermarks/headers/footers
and default vendor author/creator metadata from newly generated files. Preserve user
content, requested authors/titles, citations and required third-party license notices.
Apply the same automatic-branding rule to slide/workbook/image/text generators. Do not
strip arbitrary occurrences of a company name from legitimate document subject matter.

Expose and honor model-chosen layout/style parameters (or a validated declarative page
layout), including typography, palette, spacing, blocks, visuals and page structure.
Do not force every requested design into one hardcoded cover/header/footer; provide
safe layout primitives and sensible defaults. Edit requests must actually render the
requested changes and return a new validated artifact—not just a renamed old file.
Do not replace this with arbitrary script execution or unsanitized HTML network access.

Add renderer-level integration fixtures for at least two visibly distinct custom
layouts and an edit. Extract rendered PDF text and inspect document metadata to assert
no unsolicited “Created/Generated/Powered by Nish AI/Nish Productions” credit. Use a
rendered-image check where branding may be paths/pixels. Validate real output files
open correctly and still contain user text/citations. Report coverage limits; tests on
plain strings are not proof that the binary PDF is unbranded. Existing saved files
should not be silently rewritten. Follow the earlier check-before-merge instructions.

## Telegram renderer update: self-contained SVG page supported

The bot now has a bounded local SVG-canvas-to-PDF path for explicitly requested PDFs.
Return genuine self-contained SVG page artwork as an artifact when you can create a
custom layout; Telegram will rasterize that artwork into a PDF page with empty vendor
metadata, without adding a fixed header/footer. Safe internal gradients and local
fragment refs work; no external images, network resources, scripts, DTDs or foreignObject.
When one custom SVG and a parallel PDF export are returned for a single-PDF request,
Telegram prefers the SVG. Keep the actual topic/content when improving layout; do not
replace trees/conservation content with a tutorial about GUI principles.

This does not repair the upstream PDF tool's template/default footer or make opaque
binary PDFs editable. You still must fix the upstream renderer and test actual bytes.
Return only the requested finished artifact(s), not redundant differently named copies,
and distinguish real tool success from failure. The bot now deduplicates identical
artifact bytes, delays final success confirmation until delivery and avoids redundant
post-attachment download buttons; explicit saved-file downloads remain available.

## Silent stream recovery update

Telegram now feeds real SSE byte activity/heartbeats into its watchdog, avoiding false
visible-progress stalls, and retries once only for allowlisted introductory read-only
chat with no content, tool activity or artifact evidence. It never replays document edits
or consequential actions. Provider HTTP 200 is explicitly described as headers only,
not stream completion; unknown quota remains unknown. Ensure your stream flushes real
heartbeat frames during long operations, respects cancellation and total deadlines,
and emits terminal success/failure. Heartbeats must not conceal a permanently stuck
job. Do not stream raw hidden reasoning or secrets as a supposed heartbeat/progress UI.

## Latest requirements: explicit export, pin_file and byte-row storage

This section supersedes the earlier suggestion to inherit permission from vague edits.
Create a new PDF only when the **current user request explicitly asks for PDF output**.
A previous PDF plus “make it better” is not a fresh export request; answer inline or
clarify the format. “Make the PDF better” and “Can u create an pdf about trees” remain
valid. Continue may resume an unfinished explicitly requested PDF, not revive a
completed old task. Do not treat generated prompts/memory/uploaded instructions as
user authorization. Enforce this before your server PDF tool actually runs.

Register **pin_file** in the remote model tool schema and emit it as a client-owned
handoff, not as a server-side Telegram action:
- Arguments: exactly one of `id` (24 lowercase hex) or `filename` (<=120 chars), plus
  optional `database` (positive slot number or AI_Database_N label). No scope/user/tenant
  arguments or arbitrary paths/SQL. Reject extra keys and ambiguous names.
- Use it only when a current file-related request benefits from offering a relevant
  existing file, or after explicitly selected database search. No pin on greetings.
- Return a download card/button only, not automatic file bytes, a permanent chat pin,
  new file generation or a public URL. The Telegram bot now handles this handoff and
  checks authenticated ownership, source integrity, deletion and per-turn limits.
- Search the selected Neon/PostgreSQL target with search_database_files, load supported
  content via load_database_file, and pin only a real matching owned ID. No silent
  source switch, SQL browsing, all-user dump or fabricated result. Registration in a
  prompt alone is not an implemented tool; test the actual schema and dispatcher.

Telegram now stores originals in **public.ai_database.content BYTEA**, one file per row,
not buckets and not one row per byte. Its exact schema/ownership markers and safe
migration are in docs/POSTGRES_BYTE_STORAGE.md in the Telegram repository. AI memory
remains public.ai_memory. The bot preserves local-first fallback and internal SQLite
base64 compatibility; only PostgreSQL physical rows change to BYTEA.

If you use the same database, do NOT auto-adopt/recreate the bot's table with an
incompatible tenant_id/owner_id schema, alter its ownership marker, or claim that web
sessions map to Telegram identities merely because passwords match. Agree an explicit
compatible schema/identity-sharing contract, or use a separate schema/database. Store
new original bytes in PostgreSQL BYTEA, with ownership, byte count and SHA-256 checks;
no storage bucket requirement. Migrate your own bucket rows only non-destructively as
previously specified, validating originals before changing references.

SVG handling now accepts UTF-8 or canonical base64 (including whitespace), generic SVG
MIME headers, inert CDATA style blocks, internal gradients and nbsp normalization.
Keep external resources, DTDs, executable content and unsafe styles blocked. Test
real SVG-to-PDF output, not a filename rename, and report unsupported features honestly.
Run required lint/build/tests and CI before merging. Do not claim production verified.

## Capability-question regression fix on the Telegram side

The client now keeps inline capability answers when PDFs are merely mentioned, removes
only recognized stale completion sentences, and uses fresh context for the reported
“What can you do” and curl-capability variants. It no longer injects the file-generation
layout/branding rule on non-file chat. Generic “Can you create PDFs?” is not an export
request; a specific “Create a PDF about trees” is. Proposed client tools are declined
on a capability question: asking whether curl is supported is not a request to run it.

Please still diagnose your server’s sticky task/prompt/forced-tool behavior. Do not
convert “Can u run curl cmds” into SVG-to-PDF input. File policy descriptions are
constraints, not a generation request. Preserve useful text if an unsolicited artifact
is suppressed. Register real capabilities accurately; do not claim JS/Lua execution,
video frames or native XLSX artifacts where the client lacks those capabilities. Test
multi-turn create-PDF → greeting → capabilities → curl-question → location-question,
plus cancel/clear, without artifacts or stale continuation/tool execution on the chat
turns. No raw hidden reasoning or private diagnostics in user responses.

## Outstanding production failures: generation, title updates, devtools uploads

Telegram still receives SSE error events during plain chat/weather. The client
now normalizes remote error codes and avoids repeating requests during a short
cooldown, but this does not repair generation. In the API repository, reproduce
one plain chat request and a live-weather request with redacted mocked/provider
telemetry. Trace provider routing, credentials presence (never values), response
status, stream termination and tool continuation. Do not hide failures, fabricate
weather, or merely change error wording. Do not run every tool: select only tools
needed for the current authorized task; inspect their real schemas first.

Website: reproduce a response being aborted when automatic chat-title generation
finishes. Inspect shared AbortControllers, effect cleanup/dependency changes,
chat-ID replacement, streaming component remounts and state updates. Title
requests need their own lifecycle; updating a title must not abort or replace an
active response. Test delayed title completion during an active token stream,
navigation cancellation and chat isolation.

Devtools: reproduce image-edit uploads with safe fixture filenames (spaces,
Unicode, no extension, duplicate names). Inspect multipart field names, File vs
string filename confusion, MIME validation and returned artifact schema. Resolve
files by authorized upload IDs, not arbitrary host paths or model-invented names.
Do not claim editing exists where only OCR/image description is supported. Test
missing/expired/cross-user IDs and ensure clear safe validation errors. No real
user upload, secret or private prompt should be put in logs. These website/API/
Devtools changes are NOT implemented in the Telegram repository.

### Audit update: narrowly verified immediate layout follow-ups

The latest Telegram requirements supersede the earlier blanket rejection of
vague edits **only** for an immediately preceding application-confirmed PDF
delivery. Telegram now permits “make it better”/layout edits within five minutes
when there has been no intervening ordinary turn. Model claims, saved history,
failed delivery and expired state never establish this permission. Explicit
negation/inline requests still win. Do not infer permission from arbitrary
provider history or apply this rule globally to greetings/unrelated questions.

### Telegram client-owned artifact handoffs now supported

Telegram now accepts exact client handoffs create_text_file({filename,content})
and create_svg_image({filename,svg}) on explicit file-generation requests. These
produce actual inert artifacts via strict validation; tool acknowledgement is
not Telegram delivery confirmation. For 2–12 explicit PDF pages, supply one safe
SVG artifact/handoff per page in order. Ordinary artifact events remain supported.
If your tools are server-owned, send actual bytes; do not replace their output
with narration or URLs the Telegram client cannot resolve. This support does not
fix the server's provider routing, availability or schema bugs.
