# Telegram reliability audit

## Resource baseline and bounded buffers

Measured in this sandbox with Node 22, empty in-memory business storage, mocked
Telegram/AI network calls and listener, actual application initialization:
imports RSS 64.85 MiB; immediately after startup and after 1 second idle RSS
72.69 MiB, heap used 9.55/9.64 MiB. That RSS is 28.4% of 256 MiB, **not** near
85%. This environment reported 3811.89 MiB constrained memory, not a Suga
256 MiB container. These measurements exclude production data, HTTP/TLS traffic,
PostgreSQL clients and native media/OCR worker peaks. They do not establish Suga's
baseline or explain a SIGTERM. SIGTERM alone is not evidence of an OOM kill.

Low-memory admission now defaults to 70% for detected limits <=256 MiB (about
76.8 MiB left at the threshold), otherwise 85%; explicit RESOURCE_MEMORY_PERCENT
still overrides it. Remove an existing explicit 85 setting to use auto defaults.
Admission defers new work with a clear message, without killing the process or
deleting memory. It cannot stop sudden allocation spikes or an external kill.

Actual audit findings:
- savedFiles stores original buffers as base64 in SQLite, capped at 2 MiB/input
  and 4 MiB total accounted file/extraction data. It is not a streaming store.
- tieredStorage captures whole bounded 8 MiB checkpoints; serialization and
  cross-store startup comparisons can temporarily duplicate them. No unbounded
  file stream was found. This architecture cannot honestly be called streaming.
- chatHistory limits per-user and total rows/bytes (512 KiB/user, 2 MiB total).
- richFiles buffers uploads and worker messages; SVG raster/PDF and OCR allocate
  native image buffers. Parsers are lazy and heavy jobs serialized, but worker
  V8 limits do not bound all native allocations.
- An actual waste was found: saved-file extracted text was loaded into workspace
  even for unrelated questions that did not send file context. It now loads only
  on file-context turns, reducing unnecessary RAM/JSON parsing.

On Suga, verify idle RSS/container memory after a clean deploy, after restoring
real data, and during one maximum-size PDF/OCR job. Check platform restart reason
and memory graphs rather than assuming SIGTERM means OOM. If native-media peaks
still exceed the plan, lower upload/concurrency limits or use a larger plan;
thresholds are not an unlimited-memory guarantee.

## Stream, branding, delivery and outage verification

Existing tests confirmed bounded SSE parsing, transport activity callbacks,
generated-only credit stripping (not uploaded bytes or opaque binary PDFs),
byte-hash artifact deduplication and correction of failed final delivery claims.
New tests exercise delayed comment-only heartbeats past the idle interval,
base64 SVG footer cleanup into the actual PDF renderer, and the exact repeated
Delhi/Cc/Cxd/Ddd/Ds/Sss sequence with arbitrary API error codes.

One real delivery-timing bug was found: final success was delayed correctly,
but streaming previews could already repeat a model's "PDF is ready/attached"
claim or completed file-tool status before Telegram delivery resolved. File
requests now show neutral preparation text during streaming, then publish final
text only after delivery. A deferred sendDocument test covers both success and
rejection. This avoids claiming delivery from provider text alone.

Remote SSE error-code normalization, one safe pre-output retry and scoped
15-second cooldown were intact. They are not a provider/API repair. The repeated
sequence test confirms two API attempts on the first eligible weather question,
zero new attempts for the burst during cooldown, one cooldown notice, and a new
bounded attempt pair after expiry. Real live weather still needs provider access
and verified source evidence on the deployed service.

## Current PDF intent

A real false negative existed: every "make it better" follow-up was rejected,
even immediately after a successful PDF delivery. The current requirement now
allows narrow referential design edits when the application confirmed the last
turn delivered a PDF, within five minutes. An intervening ordinary turn consumes
eligibility even if it fails; failed delivery and older saved history never
authorize it. Explicit inline/no-file/no-PDF requests override the follow-up.
Tests cover immediate edit success, expiration, intervening question/greeting,
failed delivery and explicit fresh creation. A missing stale-claim form,
"Just created old.pdf", is now removed on non-PDF turns. Existing generated-file
branding rules are unchanged; no unconditional file prompt was reintroduced.

## PDF generation deadline follow-up

Found a hidden 90-second outer Telegram deadline despite a configured default
180-second AI stream budget. Both now use one bounded timeout helper, honoring
AI_TOTAL_TIMEOUT_MS (default 180000, maximum 300000). Time spent on attachments
and delivery remains inside the outer budget; this is not an unlimited request.
Idle/heartbeat checks and cancellation remain enabled. PDF generation is never
automatically repeated after timeout, since tool execution may already have
occurred. Unit coverage confirms the former 90-second truncation is gone; an
exact five-page-request silence test confirms safe termination and no retry.
Provider/hosting deadlines can still terminate requests earlier; no live provider
or Suga recovery is established by these tests.

## Explicit multipage delivery

The exact request "Can you create an pdf about trees 5 pages" now passes a
five-page requirement into the live prompt and distinguishes pages from separate
PDF files. Explicit numeric counts from 1–40 are checked against the actual PDF
before Telegram delivery. A one-page SVG no longer takes precedence over a
returned multipage PDF. Wrong-page-count PDFs are withheld with an honest
incomplete-result notice, not announced as the requested document. Tests deliver
a real five-page fixture and reject a real one-page substitute. SVG conversion
remains single-canvas/single-page; this change does not add a multipage layout
engine or guarantee the upstream generator is available. Page-count inspection
does not establish content accuracy, typography quality or complete coverage.

## Five separate SVG artifacts follow-up

Found two concrete remaining defects: artifact retention stopped at four, and
there was no local multi-SVG assembler. Explicit numeric 2–12-page requests now
retain the bounded complete set and assemble real pages sequentially in arrival
order into one PDF. Full tests verify five real SVG artifacts produce one PDF
with five ordered, distinct page dimensions. Aggregate artifact/output byte and
page bounds, safe SVG validation and cancellation still apply. This supersedes
the earlier single-canvas-only local conversion limitation for complete page sets.

Also found that prose-only PDF replies could be considered completed if they did
not match the narrow completion regex. All explicit PDF requests without actual
PDF delivery now remain incomplete. Placeholder non-PDF artifacts are rejected,
model sandbox/success prose is not echoed as delivery confirmation, and cached
history records the verified final reply rather than the unverified model text.
The client still cannot produce meaningful SVG page content from prose claims
alone; upstream must send actual artifact bytes.

## Custom extensions and emphatic file retries

The generated-text extension allowlist rejected legitimate text formats such as
WGSL/Nix/GDScript. Custom safe extension names now work for validated UTF-8 text,
including base64 transport; known binary extensions, invalid UTF-8 and control/
binary signatures remain rejected. There is no universal binary encoder. Explicit
custom filename requests now enter the file-output path. Prose-only file replies
are incomplete, including for non-PDF files. Tests updated a history fixture to
actually return its claimed JSON artifact and assert the verified attachment is
what is cached. Intent-only emphatic spelling normalization covers pdffffff,
fileeeee and giveeeee. A current explicit PDF retry retains the recent requested
page count, never a delivery claim or permission inferred from old history.

## PDF artifact intake/fallback recheck

Full baseline: 214 passed, zero failures/skips. Found that distinct SVG pages
sharing a filename were discarded by filename deduplication. Multipage intake
now retains distinct page bytes even with reused names, and drops identical SVG
retransmissions. Existing aggregate byte/page limits still apply. Regression
confirms five ordered pages survive a reused filename plus duplicate events.

Also found that preferring SVG discarded the native PDF before rendering the SVG.
An unsafe/unrenderable SVG could therefore lose a usable fallback. SVGs are now
tried first without destroying native candidates; normal delivered-PDF count
limits prevent duplicate delivery on success. Tests cover both artifact arrival
orders and preserve existing successful-custom-layout preference tests.

## Inline/no-file intent recheck

Found false positives: the non-PDF file detector matched action words inside
explanatory questions, and explicit no-file/inline-only instructions did not
reliably override artifact permission. No-file negation now wins over PDF/file/
saved-file offers, and instructional questions (including greeting/bro prefixes
and tell-me-how) do not authorize generated attachments. Positive tests preserve
explicit JSON/SVG/PDF requests and distinguish a text-only PDF from an inline-only
answer. Integration tests inject unsolicited PDF/SVG/JSON events and confirm no
files are delivered on these explanatory/no-file turns. This is bounded intent
recognition, not a guarantee of understanding every possible phrasing.

## Saved PDF retrieval receipt follow-up

Found a false-negative delivery path: successful send_saved_file tool calls were
not included in final PDF delivery accounting, so a user could receive the saved
file and still see "No PDF was delivered". Application-owned post-send receipts
now count; failed sends never do. Explicit page requirements are checked before
sending a saved PDF, and the turn cancellation signal reaches the send.

Bare scoped requests such as "Broo can u give pdf fi/file" now bypass generation:
one saved PDF is delivered directly, multiple PDFs produce authorized selection
buttons, and no saved PDF produces a topic/source clarification. Topic-bearing
requests still use creation; no cross-user file is substituted. Tests cover zero,
one, multiple, another user, page mismatch, successful receipts and failed send.
Full suite after this group: 222 pass, zero failures/skips. This does not create
an artifact from a provider's prose or repair an unavailable generation service.

## Client-owned generation handoff and narration failure follow-up

Found another concrete handoff defect: create_text_file/create_svg_image were not
in the delegated client-tool dispatch set, so such calls fell into an unavailable
browser-tool fallback. They now route through strict client-owned inert artifact
handlers with explicit current-request permission, safe filename/schema/content
validation and existing per-turn quota collection. They never write host paths
or execute generated content. Their result says rendering/delivery remains
pending. Tests exercise actual mocked SSE handoff/continuation through client,
bot, Markdown attachment and five-SVG-to-five-page PDF delivery.

A related loss path discarded valid artifacts if a later narration continuation
failed. Eligible transient stream failures now retain already-received requested
bytes for normal validation/delivery, without repeating generation. Cancellation
still prevents sends; incomplete PDF sets fail page-count validation. Tests cover
successful Markdown delivery after provider continuation failure and rejection
of a one-page candidate for a five-page request. No claim that provider availability
was restored: absent artifact bytes or provider failure before generation remains
an external failure requiring API-side investigation.

## Bounded real Office encoders

Added client-owned DOCX/XLSX encoders using fflate for OOXML ZIP packaging. Local
handoffs enforce strict schemas, path-safe names, 18k-character arguments, 80
paragraphs or 100x20 literal cells, and explicit non-PDF file permission. Application
secret redaction precedes binary encoding. Text renamed as DOCX/XLSX remains
rejected. Binary artifact admission now recognizes only corresponding MIME/base64/
ZIP signatures, and existing resource-bounded Office readers validate before send.
Tests roundtrip actual generated documents through those readers and assert XLSX
formula-looking values remain inline strings. No all-binary-generation claim,
host execution, macro support or new external provider is introduced.

## Read-only tool concurrency

Previously all delegated calls were sequential. Added a three-wide scheduler
only for a fixed set of independent read operations. Contiguous read groups
finish before mutation/file/loading barriers; results preserve request order,
cancellation is checked before launches, and thrown failures drain existing reads
without starting later side effects. Progress now uses callId when id is absent
so simultaneous calls to the same tool do not collapse into one status entry.
Tests verify concurrency peak/order, barriers, cancellation/failure, and an actual
SSE read-three-sources-then-write-file continuation. Tool-use instructions require
relevant available tools and fetched citations, not use-all-tools, invented search
success or private reasoning exposure. This is not an upstream search-engine or
provider-availability repair.

## PPTX/ODT/EPUB encoders

Added actual packaged document encoders and corresponding strict client handoffs,
not extension renames. Tests inspect PPTX relationship targets, slide/theme parts,
ODT/EPUB first uncompressed mimetype entry, EPUB navigation/spine ordering,
readable-content roundtrip through bounded workers, escaping and quotas. Bot tests
confirm downloadable binary attachments. No external app renderer was available
for visual/desktop compatibility confirmation; text-reader/package validation is
not proof of visual quality in PowerPoint or ebook apps. Full suite: 238 passed,
zero failed/skipped, lint/build/diff checks passed.

## Client-owned search follow-up
Added bounded `search_web` handoff dispatch and keyless public HTML retrieval,
with fixed endpoint, redacted query, turn quota, cancellation, pinned public DNS,
size/deadline limits and untrusted normalized result snippets. Fixture tests cover
parsing, unsafe result URLs, challenges, cancellation, invalid args, turn quota
and transport query opt-in/host/private-DNS rejection. External search access was
not verified (sandbox outbound policy excludes the endpoint); fixtures do not
prove service availability. Upstream must still request a client handoff; this
patch does not change upstream tool definitions or override server-owned calls.

## Telegram repeated-reply failure follow-up
Removed the unconditional 15-second per-chat lockout following network/stream
errors. A transient failed turn no longer prevents a new unrelated request.
Explicit upstream Retry-After delays for 429/503 remain enforced (bounded to one
hour), and stream recovery must not bypass a requested delay. Existing active
turn, rate and resource admission controls remain. Explicit read-only public
search and distance questions may reconnect once before any output/tool evidence;
vague retries and file/mutation requests remain non-replayable. No upstream/API,
website or deployment changes were made. These client fixes cannot restore a
server-owned browser or make an unavailable provider succeed. Tests use fixtures,
not live Telegram/provider traffic.

## Tool failure isolation
Client handoff adapters that throw or return malformed/empty success results no
longer crash the complete chat stream. Each becomes a failed, unconfirmed tool
result while successful sibling evidence is retained for model continuation.
Cancellation still stops continuation. No action is automatically replayed:
throwing mutations may already have executed. Private exception details are not
included in tool results. This is failure containment, not a guarantee that
external tools/providers succeed, nor an automatic alternate-provider search.
Validation: full suite 246 passed, 0 failed, 0 skipped; lint/build passed.

## Multipage PDF media admission
Reproduced a five-page assembly failure when the resource admission sampler allows
the document initially but reports CPU pressure after its first rasterization.
Previously each page re-entered admission; now the bounded 2–12-page assembly
holds one process-wide media slot, renders sequentially and releases it on exit.
Initial resource checks, SVG validation, pixel/time/byte/page limits and between-
page cancellation remain. No guarantee of OOM prevention or visual quality is
implied. A failed complete-set assembly no longer retries each SVG as an invalid
single-page substitute, and total delivery failure emits one notice instead of a
second generic skipped-artifacts message. Genuine PDF fallback is still checked.
Tests simulate changing CPU pressure and verify five real PDF pages, initial
pressure rejection, slot release and one failure notice. Original production SVGs
were not supplied, so this is a reproduced defect, not proof of that incident's
specific cause. Full suite: 248 passed, 0 failed, 0 skipped; lint/build passed.

## Direct current weather
Added client-owned geocoding/current weather so simple temperature requests do
not depend on a successful upstream search/tool handoff. Strict narrow request
routing (including dehli typo and tempp follow-up), scoped five-minute location
context, bounded fixed-host HTTPS, current units/time/range validation, explicit
model-condition provenance and cancellation/no-late-send tests. Failed lookup
falls back without inventing data. Existing document and complex-query paths
remain unchanged. No production access verified: sandbox outbound policy excludes
Open-Meteo. The reported PDF cancellation was inspected but not reproduced; no
claim of fixing its cause is made. No upstream API or website edits.

## Expanded bounded public data tools
Added client-owned location/timezone, current local time, published currency
reference rates and current modeled air quality, and exposed existing weather as
a handoff. Narrow direct routing works without upstream handoff support; complex
AI tool use still requires the API to emit matching handoffs (upstream unchanged).
Fixed source set, bounded HTTPS responses/deadlines, argument validation, freshness
checks, evidence labels, cancellation and four-call turn quota. Public coordinates
are never advertised as device tracking; server clock assumes host clock accuracy;
FX rates are explicitly daily reference data; air quality is model output, not a
station reading or medical advice. Tests cover parsing, freshness/units/ranges,
no arbitrary endpoint injection, transport options, tool continuation, quota,
direct routing, honest fallback and cancellation. Full suite: 261 passed, 0 failed,
0 skipped; lint/build pass. External source reachability and production behavior
remain unverified because sandbox outbound policy excludes these source hosts.
No website/upstream API/deployment changes or universal live-data claims.

## Compact default live-data replies
Removed default source/provider labels and URL appendices from direct weather and
other supported live-data presentation. Retained source URL fields internally,
unit/timestamp/freshness validation and model/reference-rate qualifiers. Scoped
source-line/link filtering covers recognized live-data AI fallback replies only;
explicit source questions and unrelated responses remain unfiltered. No generic
citation/link deletion from documents or all chat output. Added direct recognition
for “Can you give the location for dehli”. Existing short weather followups still
require a successful, scoped recent weather place; no default city is invented.
No provider availability, PDF, API or website changes are claimed.

## Cross-topic retained-message recall
Fixed ordinary saveTurn not completing chat_history, independent of the smaller
business records quota. Expanded model recall beyond its hard-coded two archived
turns (still bounded by the existing output limit). Added authenticated paged
user-message archive retrieval and deterministic natural recall routing, plus
bounded redacted RAM prompts for setups without accessible archive. Cross-topic
requests and direct live-data questions no longer disappear from explicit session
recall when the model's execution-context cache is replaced. Recall runs without
model reconstruction, marks pagination/excerpts/limits, preserves auth/scope and
never replays historical actions. Temporary history expires and clear/forget are
covered. Existing durable quotas remain; never-saved Telegram history cannot be
backfilled. Tests: ordinary completion without a second saveRequest, saved history
restart, user isolation, paging across standalone/direct-weather turns, no file or
tool execution, temporary expiry/deletion. Full suite 270 passed, 0 failed, 0 skipped;
lint/build passed. No live storage/Telegram, upstream API or website changes.

## Idle database wake-up prevention
Business reminder ticks query in-process SQLite, not Neon. Found and removed an
empty nextCheck checkpoint heartbeat written every configured business-check
interval even without sources, image jobs or schedules. Idle ticks now cause no
storage.save after initialization unless actual state changes (including real
expiry cleanup). Reminder timing remains unchanged; slowing the local tick would
unnecessarily delay reminders. Existing PostgreSQL pools release idle connections
after one second, with five-second connection/query timeouts for cold starts.
No Neon sleep/quota/cold-start-duration guarantee: user activity, other apps and
real scheduled work can wake it. Full suite 271 passed, 0 failed, 0 skipped.

## Detailed multipage PDF aggregate size rejection
Reproduced five safe SVG canvases (~170 KB source each) rendering to individually
valid ~530 KB PDF pages, then failing because assembly reused the single-page
900 KB output cap. Multipage assembly now has a separate 3 MB aggregate allowance,
with cumulative page-byte admission and final serialized-byte validation. The
900 KB per-page, 3 MB SVG-source, 2–12 page, sequential-media, pixel/time and SVG
resource restrictions remain. Detailed fixture tests verify real five-page PDF
attachment delivery above 900 KB and rejection above the aggregate bound. No
claim of universal rendering success or production incident diagnosis: the user's
original failing SVGs were not available. Joined “currentweather” now normalizes
to the existing direct current-weather route; forecast/file exclusions remain.
Retained-history recall fixes from PR60 are already in this branch; this patch
does not invent old missing chat turns. Interrupted daily-summary work was not
present in this branch at investigation time.

## Resumed optional daily summary work
Completed the interrupted daily-summary feature separately from the PDF fix.
Owner-only /dailybrief on/off/status, off by default, first attempt after 24h,
reserved durable next-attempt timestamp before a summary-only API call. Reads only
owner-scoped in-process saved chat/notes; no remote all-database scan. Records a
short redacted unverified memory, never private reasoning or an action receipt.
Existing 25-second summary API timeout and 90-second scheduler deadline apply.
No client tools/artifact creation/Telegram broadcast. Logout, pause, uncertain or
temporary storage, quota and off/forget prevent writes; late results after off are
discarded. Tests cover owner authorization, scope, restart, no catch-up storm,
failure backoff, disabled/logout/memory mode and off during in-flight summary.
The local scheduler does not require Telegram activity but depends on a running
process. Existing storage precedence/mirroring preserved; no live Neon credentials,
deployment or database-wide queries used. No sleep/compute quota guarantee.

## Complete-page generation cutoff and delivery budget
Reproduced a stalled narration after all five accepted SVG page artifacts: file
generation used to keep waiting for stream completion even though local assembly
could begin. A distinct generation signal now stops that stream once the exact
2–12-page safe SVG set is collected, without cancelling the parent delivery turn.
Rendering/page-count checks/actual Telegram delivery still determine success;
unsafe/missing pages do not trigger the cutoff, and user cancellation still wins.
File generation receives total-turn time minus a bounded delivery reserve (20%,
at most 30 seconds). No unlimited timeout increase or repeated file generation.
Configured idle timeout is honored rather than silently clamped to 45 seconds.
Tests cover stalled fake narration, actual handoff with no redundant continuation,
reserved-budget native-PDF delivery and unsafe/incomplete page rejection.

Explicit history recall now supplements a partial authorized saved page with
additional known current-session prompts, labeled separately with possible overlap
rather than inventing a deduplicated total or silently hiding RAM-only messages.
Unrecorded old Telegram messages remain unrecoverable. Full suite 283 passed,
0 failed, 0 skipped; lint/build pass. The production failing response/timeout cause
cannot be identified from pasted text alone; no live deployment verified.

## Tool-free greetings and cosmetic callback failure isolation
Added narrow whole-message local small-talk handling (not prefix matching),
including greetings that reply to old upload messages. No AI call means no
server-owned or client-owned tool calls on those turns. New attachment requests
and real greeting-prefixed actions remain on normal paths. Authentication,
rate/resource/active-turn controls and exact /start response preserved. Existing
AI-execution tests now use real non-greeting questions; dedicated tests assert
zero greeting AI/tool/file activity and scoped recall retention.

Reproduced progress callback rejection interrupting an otherwise successful SSE
response. Cosmetic onToolStatus and onActivity failures are isolated; cancellation
is explicitly rechecked before execution. No tool/mutation replay, raw diagnostics
or fake success. Full suite: 288 passed, 0 failed, 0 skipped; lint/build pass.
External outages and upstream tool policy remain outside this client-only fix;
no live Telegram/provider, API repository or website edits.

## Pinned delivery and SVG photos
Implemented guarded proposed pinned_files selection/download flow, selected-only
artifact collection, private same-origin fixed-route bearer transfer, DNS pinning,
byte/MIME/time/count limits and no redirect/cross-origin auth forwarding. Correct
actual-file receipts; safe total/mixed failures; no-file turns cannot download.
SVG rendering/fonts already existed; added real PNG/JPEG photo multipart sends,
image signature admission and bounded dimension validation, without duplicate raw
SVG by default. Checked upstream read-only: pin tool/event absent; browser stored
PDF route needs account authentication. See PINNED_DELIVERY_AUDIT.md for source
revision, complete current server deliverable-tool audit and integration gaps.
No actual deployed pin/Telegram/credential verification or upstream edits.

## PR66 existence and deployed-contract recheck
Verified PR66 merged as 686c3ce3f5856ef86295c8af1576cedd4f5a0ec9 and prior pin
implementation tracked in this branch's base; no lost work. Remote upstream main
and twelve visible ai-chat.js branch versions still lack the proposed pin symbols.
Deployed TLS/page requests failed; live schema/authentication remain unverified.
Added actual downloader-to-renderer-to-multipart fixture integration plus stalled
transfer cancellation/resource/chunk cleanup. No invented new schema or relaxed
origin/ownership checks. Full suite 300 passed, 0 failed, 0 skipped; lint/build pass.
See PINNED_DELIVERY_AUDIT.md for exact evidence and the remaining contract blocker.

## Current inline pin contract fixed
New upstream source at ada80e9d81f1cccdbb06cc4d2e9e0257f6670cfa does ship pins.
It uses mediaType and matching inline artifact bytes for ordinary files, not the
previous assumed mimeType + mandatory URL contract. Fixed selection by ID plus
exact filename/type/UTF-8 or decoded byte length; bounded per-turn cache, conflict
and encoding rejection, no invented downloads. Existing SVG renderer/fonts and
photo transport reused. Provider 503 retains safe explicit upstream status.
304 tests passed, 0 failed, 0 skipped; lint/build clean. Source and end-to-end
fixture verified, no live deployed authenticated SSE/Telegram verification.
See the top of PINNED_DELIVERY_AUDIT.md; older absent-event findings are historical.

## Sparse sunset illustration follow-up
User-provided raster showed mostly white canvas and one dark wave after successful
photo delivery. Original SVG unavailable; no claim of a proven renderer defect.
Added subject-specific composition guidance to existing file-only rule, preserved
through bounded context/continuations, respecting explicitly minimal artwork and
avoiding fixed templates, fake visual inspection, retries or host execution.
Found validator accepted undefined local references (which can silently omit
fills). Now reject missing local definitions and duplicate IDs before rendering;
forward definitions/local gradients remain supported. No repainting of user SVGs
or arbitrary nonwhite/shape-count beauty threshold. A real raster regression checks
sky, sun, sea and foreground RGB locations in a known portable composed fixture.
Full suite 307 passed, 0 failed, 0 skipped; lint/build pass. No live provider design
quality or original-source diagnosis asserted; deployment still required.

## Give-image intent / streamed tool leakage / error specificity
Confirmed three client-side issues: give/send/show image verbs were excluded from
file generation; sanitizing each accumulated *already-sanitized* snapshot lost
opening tool delimiters and could leak later chunks; broad failure presentation
flattened known error causes. Added bounded image delivery phrasing (respecting
saved/instructional/capability/no-file exclusions). Maintain bounded raw content
with aligned reset/checkpoint state, filter completed/unclosed XML-style protocol
blocks and JSON tool envelopes before every callback/final answer, and use generic
progress labels. No tool execution from model prose. Specific safe timeout,
response-format, rate-limit and connection messages survive Telegram presentation;
unknown provider stream causes are not invented, and weather qualification stays.

Exact “Broo give an sunset image” regression asserts file-generation guidance in
outbound request and actual matching inline pin -> sharp -> Telegram PNG multipart,
with tool markup deltas and arbitrary network SSE boundaries; every captured
Telegram message excludes protocol/argument markers. Two/three-delta boundary
and character-by-character client tests also check every content preview, Unicode,
ordinary JSON, unclosed tags, dedup and following visible prose. Failure tests
assert no phantom files/replay and preserve distinct messages. First complete run
exposed two older expectations (raw tool-name progress and weather diagnostics);
updated progress fixture, kept weather stream-error diagnostic suppression, then
reran full suite: **314 passed, 0 failed, 0 skipped**, lint/build/diff pass.

No live credentials, authenticated deployment, long-chat outage reproduction or
original failing sunset SVG was available. Sparse illustration case remains
unresolved beyond PR69's existing checks; no additional speculative art fixes.
No promise of outage elimination or complete detection of arbitrary prose leaks.

## PR70 immediate repeated-image investigation
See PR70_REGRESSION_CHECK.md for message provenance, source diff review, negative
and positive reproductions and explicit live-evidence limits. Confirmed `iamge`
intent gap before edits; corrected narrowly. Repeated correctly spelled images
worked locally, including real elapsed ~76s stages (three turns ~228s, real SVG
renderer and Telegram multipart, mocked endpoints). Cannot attribute live failures
to lag/outage/PR70 from transcript alone. Added repeated before-file SSE-error and
after-pin error coverage, and allowlisted failure code logging without raw remote
diagnostics. No new mutation retry, timeout increases or fake success. Full suite
318 passed, 0 failed, 0 skipped; lint/build/diff pass. Live issue remains unresolved
pending runtime deployment revision and matching failure-code/server evidence.

## Current request lost behind application guidance (all-file contract bug)
New read-only upstream evidence: validator infers the last user paragraph when
currentUserRequest is absent, while our client ended every file request with the
file-generation rule. Contract regression failed before changes with policy as
intent instead of exact TXT request. Fixed separate currentUserRequest field and
API-required exact latest-message suffix, with guidance/context before real task,
on every continuation. Preserve current request before optional guidance in the
8k limit; invalid explicit fields fail locally. No new auth/retries/fallback files.
Repeated TXT/image/PDF actual-byte delivery and multiline/long-input/continuation
contract tests pass; full suite 321/0/0, lint/build clean. See
CURRENT_REQUEST_CONTRACT.md. Confirms a real client mismatch, not proof of the
root cause of every live SSE error; deployed runtime/provider remains unverified.

## TXT handoff schema and icon-intent follow-up
Confirmed local adapter rejected valid optional create_text_file arguments
mediaType/append/final (read-only upstream schema at 07e05c8ca53fda7a36f80ef5fafc1d2262235108).
Regression failed before changes: 1 pass/1 fail. Added validated text MIME support
and per-generation-turn chunk assembly, bounded to 15k explicit chunks, 180k held
characters and four pending files. No pending file sent; state cleared on every
generation exit. Reject overwrite, missing initial chunk, type changes, unsafe
formats and excess arguments; preserve earlier accepted chunks on failure.
Existing one-shot and artifact/signature limits remain. Redaction/validation run
before actual collection. Icon/illustration/drawing intent now enables requested
outputs without requiring the word image. No permission broadening for questions,
no-files requests, PDFs, host execution or private reads.

Reported TXT phrases tested through real handoff/continuation flow, exact he
attachment bytes and repeated same-chat requests. Gear-icon request tested through
actual SVG->PNG rendering. Pending/final and subsequent-turn failure isolation,
MIME/filename restrictions and total-chunk quotas covered. Full suite **329 passed,
0 failed, 0 skipped**; lint/build/diff pass.

Important evidence limit: current upstream ordinarily executes text tools on its
server, not through Telegram handoffs. These tests reproduce real local defects
but do not establish that the pasted live TXT failure used a handoff. No API
provider credentials/runtime trace/deployed version was available; genuine SSE
error and no-artifact provider responses can still occur. The prior current-turn
contract repair remains present; no new blind retries, file inference from prose,
fixed-artwork fallback or invented success. Only Telegram repo edited.

## Post-PR73 verification and dependency patch
Reviewed current-request suffix construction, text handoff metadata/chunk lifecycle,
artifact/pin selection and current file-intent implementation on the PR73 base.
Initial clean install/lint/build/full suite: 329 passed, 0 failed, 0 skipped.
No additional application failure was reproduced in this check; this is not an
exhaustive correctness proof or a live provider/deployment verification.

`npm audit --omit=dev` reported one moderate advisory for direct dependency
fflate 0.8.2, GHSA-px8p-9vwx-vf98 (malformed ZIP64 unzipSync infinite loop).
Updated package range/lock to fflate 0.8.4. Runtime fflate imports use zipSync for
Office/document generation; unzipSync references are in tests. Upload ZIP reading
uses a separate implementation. Therefore no claim the advisory caused prior live
chat/file failures, and no exploit fixture was executed in the bot process.

After patch: clean npm ci, lint (101 JS files), build, full tests **329 passed,
0 failed, 0 skipped**, git diff --check clean. Both production-only and final
all-dependency npm audits reported **0 vulnerabilities** at check time. Existing
DOCX/XLSX/PPTX/ODT/EPUB package parsing and file-generation tests passed against the
new package. No tool authorization/safety limits removed, no fake success or new
retries, no upstream repo changes. Production runtime/hosting remains unverified;
zero current audit findings is not a guarantee of zero security defects.

## User-scoped server/client failure attribution check
No runtime changes. Added FILE_FAILURE_ATTRIBUTION.md and matrix regressions for
seven positive same-chat file requests (including 2-byte he text), four distinct
upstream-response/selection cases and five mixed circle/failure/icon/TXT turns.
Current matcher, request suffix, pin bytes and rendering accept all positive
fixtures; no stuck failure cooldown or replay. Explicit SSE errors before bytes
remain STREAM_ERROR, not text-only no-artifact receipt; errors after valid pins
preserve actual delivery. No evidence for weakening validation or changing image
complexity policy. Server post-tool synthesis issue is consistent with the error
pattern, not established as cause of all live receipts. Search-plus-file issue
left to parallel upstream investigation, no upstream edits. Targeted 3/0/0; full
332/0/0; lint/build/diff pass. No authenticated live deployment trace available.
