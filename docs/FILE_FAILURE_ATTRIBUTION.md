# File failures: current-client attribution investigation

## Scope / decision

Checked Telegram base `dd383e3d41477047de3888afb58826f7dd0a2120`.
**No production-code change is warranted by this reproduction.** This update
adds regression tests and this evidence record only. No search-result cleanup,
provider fallback, server completion change, validation relaxation, speculative
retry or fabricated attachment was introduced. No website/API repo was changed.

The user reports a parallel server investigation: forced single-tool calls work,
free-form synthesis after tool results fails across providers, with raw HTML in
search snippets as a lead. That is supplied context, not independently verified
here. Search-plus-file failures were intentionally not investigated/fixed here.
No live API credentials, deployed trace or runtime SHA was available.

## Item 1: circle succeeds, gear/sunset fails

The current intent matcher permits the reported circle, gear and sunset requests.
No scene/style quality heuristic or model-provider selection lives in the Telegram
stream client. SVG safety/rendering imposes bounded size/complexity/reference rules,
not a semantic circle-versus-sunset rule. An extremely large/unsafe SVG may still
be rejected; that is distinct from the small tested examples.

A real API SSE `type:error` is mapped to local STREAM_ERROR; this does not identify
whether a provider failed before a tool, during synthesis, on pinning, or inside
the API. With no collected bytes it propagates to the exact service-error receipt.
With an already collected selected artifact, existing salvage still renders and
uploads validated bytes. No remote error text is displayed.

A current STREAM_ERROR has no retry-after value and does not install a cooldown.
Image mutations do not qualify for generic read-only retry. Only explicit
RATE_LIMITED/UPSTREAM_UNAVAILABLE with retryAfterSeconds installs the scoped
cooldown. This investigation's mixed same-chat fixture verified no extra API
calls, no stuck busy state and no blocked follow-up after scene failure.

**Result:** no current-client complexity/retry-state regression reproduced. A
server error after a tool result reproduces the visible failure, making the
reported server issue a compatible explanation, not a proven attribution. An
adjacent circle success does not establish which subsequent server phase failed.

## Item 2: tiny TXT / icon "no requested file" receipt

The current reported requests all set fileOutputRequested. Outgoing fixtures
assert actual currentUserRequest and latest-message suffix, so policy text is not
mistaken for the task (the earlier defect is already repaired in this base).

The text validator requires nonempty bytes, not a minimum prose length. A matching
artifact + pin with text/plain, filename he.txt and byteLength=2 passes unchanged
through the real matcher/buffer/Telegram multipart code. Both reported TXT phrases
and “write he in a txt file” pass. A simple icon is accepted and rendered too.
Earlier handoff-schema defects are also already covered in the base suite.

Current non-PDF receipts are distinct:

| Controlled API response | Evidence / result |
| --- | --- |
| Content + done; no tools/artifacts/pins | No requested file delivered / no supported artifact receipt |
| Error before tools | STREAM_ERROR service receipt; zero artifact callbacks |
| Complete tool status + tool_result + error, no artifact | Same STREAM_ERROR receipt; tool status alone is not an artifact |
| Ordinary artifact + mismatched pin byteLength | Selection-failure receipt; ordinary buffer discarded; no send |
| Valid matching artifact + pin | Actual TXT/document or PNG/photo upload |
| Valid artifact + pin + later error | Actual upload preserved, factual attachment receipt |

Thus, when the current code receives the explicit error before bytes, it does
**not** silently convert it to the text-only no-artifact path. A normal text-only
done produces that path without any validator seeing a file to reject. The generic
no-artifact sentence cannot by itself prove the live model skipped the tool:
an older deployment, unsupported/missing event envelope or rejected input could
also leave no collected artifact. Production event evidence is needed to choose.
No assertion that live TXT failure used the server synthesis path or handoff.

## Tests / execution

New `test/fileFailureAttribution.test.js` exercises real bot, NishAiClient, SSE
parser, file/pin checks, sharp SVG rendering and Telegram multipart formatting.
Only external API and Telegram endpoints are mocked. SSE wire chunks are 37 bytes
and split framing/inline JSON. The new tests use no real provider latency; the
existing staged repeated-image timing suite remains unchanged.

- Seven consecutive positive turns in one chat: reported circle, settings gear,
  both TXT phrasings, “write he in a txt file”, sunset and gear creation.
  Each gets exactly one matching file, correct current request and one selected
  artifact. TXT upload contents are exactly `he`; photo bytes have PNG signature.
- Four negative-path turns differentiate text-only, pre-tool error, post-tool
  error and wrong-byte pin, with zero uploads, expected callbacks and receipts.
- Five mixed turns: circle success, scene post-tool failure, gear success, TXT
  success, scene post-pin narration failure with successful upload. Exactly five
  API calls, one failure warning, no secret/error text leakage or false cooldown.
- Targeted new tests: **3 passed, 0 failed, 0 skipped**.
- Full suite: **332 passed, 0 failed, 0 skipped**; lint (102 JS files), build and
  git diff --check passed.

## Honest conclusion / remaining evidence

Neither a current-client short-content rejection nor a current-client scene-state
failure was reproduced. Tests support keeping validation unchanged. The server
synthesis-completion issue can explain the error-after-tool pattern, but has not
been proven to explain every pasted message, especially text-only done receipts.
No live fix or healthy-deployment claim is made. A failing request's deployed SHA,
time, local failure code and API-side tool/artifact/pin/error event sequence would
let the parallel server investigation confirm the exact stage. Any production
trace must remain scoped/redacted, not expose raw tool arguments or credentials.
Original sparse artwork remains unresolved without its source SVG.
