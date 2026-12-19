# File creation: current-turn request contract repair

## Confirmed failure, not a guessed provider outage

Read-only inspection of `Nish12345678910111/Robloxstudio` main
`07e05c8ca53fda7a36f80ef5fafc1d2262235108`, `functions/api/ai-chat.js`, found:

- `validateCurrentUserIntent` defaults to the final blank-line-separated segment
  of the latest user message when `currentUserRequest` is omitted.
- When present, `currentUserRequest` must be the entire latest user message or
  its exact final `\n\n` suffix (with a separate authorized resume exception).
- Server tool/policy checks use this current intent, including SVG subject checks
  and PDF generation authorization. The field is in the accepted direct request.

The bot placed live/output guidance after the actual user text, and the client
then appended GENERATED_FILE_RULE as the final paragraph. No separate field was
sent. Thus the API saw the **policy**, not the user's task, as current intent.
This affects file requests broadly, including the reported simple TXT request;
it is not another image-verb typo. Even non-file request guidance could become
current intent on the old fallback path.

A new contract-aware API fixture implements these precise suffix/fallback checks
and returns text without an artifact when the actual task is absent. Before code
changes the test failed on the first request, with actual intent beginning
`Generated-file requirements:` rather than `Can you create an txt fiel written he`.
This reproduces the client/server contract mismatch and its no-artifact path,
**not** a live provider response or the root cause of every pasted SSE error.

## Repair

Bot supplies its current redacted request separately (within its existing 7,200
character bound). The client sends `currentUserRequest` on every round, places the
exact same text as latest-user final suffix, and moves application guidance before
it. Optional older context is bounded first. Invalid/empty/oversized explicit
intent is rejected locally. Standalone client callers without an explicit field
use their latest normalized user content as the request, before adding any rule.

Full file guidance is included when it fits; for unusually long current requests
that cannot fit both inside 8,000 characters, optional file guidance is omitted
rather than truncating the current request or lying about a suffix match. Existing
local authorization, validation, no-branding cleanup and byte limits still apply.
Earlier history/tools/notes cannot silently become the current request. The field
is request context, not new permission to run a tool, access files or bypass auth.
No new retry, continuation replay, fallback file template or fake success added.

## Results and remaining limits

- Before repair: contract fixture **1 failed / 0 passed**; wrong final paragraph.
- After repair: real bot -> API-contract fixture -> pinned inline bytes -> actual
  sharp PNG or PDF rendering -> Telegram multipart. Same-chat repeated TXT, gear
  image, sunset image, one-page PDF and TXT again all deliver actual expected
  file bytes. Text content `he` is checked, not inferred from a filename.
- Added multiline/current-request, 8,000-character boundary, context pressure,
  spreadsheet request field, invalid intent and client-tool continuation tests.
- Existing repeated timing/pin/privacy/error tests continue to pass.
- Full suite **321 passed, 0 failed, 0 skipped**; lint/build/diff clean.

Upstream was read only; no website/API changes. No real credentials, live API
provider or live Telegram sends were used. The no-artifact path is reproduced with
an API-contract fixture; a deployed provider can still return no artifact or an
error even with a correct request. The old generic text in pasted history remains
historical; this patch does not establish the live deployment SHA or retrospectively
classify its server errors. Deployment and fresh runtime validation are still
needed. Original sparse artwork diagnosis remains unresolved; no art heuristics
or renderer visual changes in this patch.
