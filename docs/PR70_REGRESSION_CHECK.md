# PR70 repeated-image regression check

**Subsequent finding:** a separate all-file current-request contract mismatch was
reproduced and repaired after this investigation. See CURRENT_REQUEST_CONTRACT.md.
The live-error attribution limits below still apply.

## Scope and status

Checked Telegram repo base/PR70 merge `1a75e213113a3d20601e7dfd034b99d0f3a17c0c`.
Read PR70 diff and pre-merge bot source at
`b82f2bba991e8a488368161365837830e8cf22b1` through GitHub (the local checkout has
shallow history). No upstream repo writes, credentials or production requests.

**Live repeated failures remain unclassified.** The all-attempts-fail behavior
was not reproduced from normal mocked API events, even at actual elapsed ~76s
per turn. This is not evidence of a healthy deployed provider, nor proof of a
particular deployed revision. No claim that production is fixed.

## Two messages: related but not equivalent paths

- `I couldn't finish this reply because the reply service is temporarily
  unavailable. Please retry shortly.` was the pre-PR70 bot presentation wrapper.
  It flattened STREAM_ERROR, NETWORK_ERROR, STREAM_INTERRUPTED, INCOMPLETE_STREAM
  and some TIMEOUT errors, subject to existing cooldown/weather exceptions.
  That exact fallback is absent from current runtime source.
- `The reply service could not finish this response. Please retry shortly.` is
  the NishAiClient's safe STREAM_ERROR message for an explicit SSE `type:error`
  event. The remote message/code is not trusted or shown. PR70 removed the
  presentation wrapper so the specific local error is now visible.

Thus one SSE error could have produced the first message before PR70 and the
second afterwards; they do **not** necessarily identify distinct root causes.
The old text could also have represented a different failure. Its appearance
suggests checking deployed version/replicas or replayed content, but cannot prove
lag on its own. No provider outage is inferred from fixture-injected errors.

## Pipeline comparison

PR70 tool filtering applies to `content`/`delta` prose, not `artifact` JSON content,
`pinned_files`, tool-event parsing, byte matching, sharp or Telegram upload.
The new raw prose buffer/checkpoint is bounded; the inline artifact registry is
separate. Tests split wire chunks through SVG JSON as well as split tool prose,
confirm matching pins still reach a real PNG multipart upload.

The give/send/show matcher now sets `fileOutputRequested` and enables actual
selection instead of discarding pins. Correctly spelled repeated requests
succeeded. **Confirmed additional gap before edits:** `Give an sunset iamge`
still had `files:false`. A failing regression captured that third request after
two successful identical requests. Added narrow `iamge` normalization in the
intent parser, preserving no-files/instructional rules; this is not evidence of
a PR70-introduced failure for the correctly spelled request.

Error-specificity changes only affect error presentation. They did not change
initial gateway retry rules, safe read-only recovery, file-generation deadlines,
continuation replay policy or preservation of already collected selected bytes.
An image-generation mutation is not replayed automatically after stream error.
Errors before files fail honestly; errors after verified pins still validate,
render and upload the selected artifact. Added explicit repeated tests for both.
Default overall turn budget is 180s; generation reserves up to 30s for delivery.
An active 76s chain with stream activity within the idle budget fits those limits.
Longer silence, provider errors or a shorter operator configuration can still fail.

## Reproduction evidence

`test/repeatedImageDelivery.test.js` uses one bot/chat across consecutive requests.
Each stage uses real promises/timers; the success flow models 1s headers, 25s tool
progress, 25s to inline SVG (with split tool markup), 20s to pin, 2s to done, then
3s photo upload. Renderer and multipart encoding are real; API/Telegram endpoints
are fixtures. IDs vary per turn, filename and picture bytes deliberately repeat.
Every request must produce exactly one PNG, return the chat slot, retain the
file rule, avoid raw tool prose, and issue no extra/replayed API call.

- Before correction, scaled run: **1 pass / 1 fail**, failing on `iamge` after two
  successful correctly spelled requests; explicit SSE-error reproduction passed.
- Real elapsed run after correction:
  `NISH_TEST_IMAGE_LATENCY_SCALE=1 node --test --test-name-pattern='same-chat consecutive' test/repeatedImageDelivery.test.js`
  **1 pass / 0 fail / 0 skipped**, ~228.1s total for three sequential turns.
- Normal suite defaults stage scale to 0.001 to avoid adding four minutes to CI.
  Added before-file and after-pin explicit SSE-error repeat cases. Injected
  before-file errors reproduce the current quoted message, not an actual outage.
- Full suite: **318 passed / 0 failed / 0 skipped**; lint/build/diff pass.

## Deployment evidence and next diagnostic

The repository's GitHub workflow installs, lints, builds and tests; it has no
deployment step. GitHub deployments API returned `[]` during inspection. That does
not exclude external hosting/manual deploys; it means no deployed SHA or runtime
health was established here. Production API network/credentials and host logs
were unavailable, so cannot choose between deployment lag and live API failure.

Bot failure logs previously recorded only numeric status (STREAM_ERROR has no
HTTP failure status). They now include an allowlisted local `code` with status,
never remote error text, prompts, IDs, arguments, URLs or secrets. For a fresh
failed request the operator needs the hosting deployment SHA/configured deadlines
and this local failure code at the approximate time. STREAM_ERROR means the bot
received an error event, not whether it was a model, quota, timeout or API bug;
that narrower root cause requires matching server-side evidence. Unknown codes
log UNKNOWN, not arbitrary exception content.

No further artwork-quality changes. Original sparse SVG remains unavailable.
