# Current contract correction: inline pins

The findings below labelled historical refer to earlier source revisions, not
the current API. The latest read-only inspection of `functions/api/ai-chat.js`
at upstream main `ada80e9d81f1cccdbb06cc4d2e9e0257f6670cfa` **does contain**
`pin_file_for_delivery` and `pinned_files`. No upstream edits were made.

## Actual source schema

```json
{"type":"artifact","artifact":{"id":"<UUID>","filename":"sunset.svg","mediaType":"image/svg+xml","content":"<svg ...>...</svg>"}}
{"type":"pinned_files","files":[{"id":"<same UUID>","filename":"sunset.svg","mediaType":"image/svg+xml","byteLength":1234}]}
```

`1234` above is illustrative; actual byteLength is the exact encoded UTF-8 length,
not JavaScript character count. Binary artifacts use canonical base64 `content`
and `encoding: "base64"`; byteLength is the decoded byte length. Ordinary files
have **no downloadUrl**. Only secure stored PDFs have a verified private download
reference. The direct API prompt explicitly says ordinary artifacts are not saved
on the server. Tool input is `artifact_ids` (1–20 artifact UUIDs returned in this
exact request). The request registry validates file metadata, rejects conflicting
ID reuse, and emits pins only for previously emitted registered artifacts.

## Root cause and repair

The older Telegram adapter assumed the proposed `mimeType` + mandatory downloadUrl
schema. Real SVG pins use `mediaType` and inline bytes; therefore every such pin
failed the old URL/metadata validator, resulting in the user's “No selected file
delivery is confirmed” message. Repair: normalize mediaType (retain legacy
mimeType alias), retain bounded inline artifacts by ID for the current turn,
match filename/type/exact byte length, reject conflicting IDs and malformed
base64/encoding, then pass selected content into existing validation/rendering.
Only download when inline content is absent and a validated download URL exists.
Never guess a URL for an inline artifact. Cache references are cleared on exit;
selection and content bounds remain enforced across continuation rounds.

Bot bounds are deliberately stricter than upstream: 12 pins and 3 MB total,
2 MiB per artifact, plus 900,000-character inline event admission and current
format/page/count constraints. Unsupported/oversized selections fail honestly.
The no-pin legacy fallback remains. Duplicate IDs do not send twice. SVG photo
rendering reuses existing sharp and bundled fonts, and receipt says sunset.png.
A real upstream 503 now retains its safe status and upstream-failure explanation;
no mutation retry, fake fallback success or provider availability guarantee added.

## Validation and limits of evidence

Full suite: **304 passed, 0 failed, 0 skipped**; lint/build/diff clean. Added the
user's sunset request with actual current-schema inline SVG/pin fixtures through
bot -> renderer -> Telegram photo multipart (no artifactReader download allowed).
Added ID/name/type/byte mismatches, missing content, conflicting ID, invalid
encoding, Unicode UTF-8 length, base64, dedup, stored-reference mediaType and real
HTTP-503 failure receipt tests. Existing proposed-download fixtures still pass.

These are source/fixture checks, **not live authenticated deployment verification**.
No real credentials or live Telegram sends were used. Stored PDF account-owner
authentication still needs deployment validation; do not weaken origin guards or
forward browser sessions to mask that gap. The previous connection checks were
blocked, and this sandbox permits outbound hosts only for GitHub/package access.

---

# Historical audit (superseded contract findings)

# Telegram pinned delivery compatibility audit

## Upstream contract checked read-only

Inspected `Nish12345678910111/Robloxstudio` main,
`functions/api/ai-chat.js` and `functions/api/ai-artifacts.js`, at commit
`50d3bcf23431c0263d5f3887d3c0bdc374803df8`. No upstream files were edited.

**Mismatch:** that revision has neither `pin_file_for_delivery` nor a
`pinned_files` event. It emits inline `artifact` events. Its browser-account stored
PDF variant has `serverStored`, `id`, `mediaType`, `size`, `sha256`, `pageCount` and
`downloadUrl: /api/ai-artifacts/{id}` instead of inline bytes. The download route
uses `getUser` account authentication, not a documented bot-bearer/signed-download
contract. Direct-API PDF artifacts are emitted inline rather than server-stored.
No deployed authenticated response was tested. Therefore this patch implements
**guarded compatibility with the proposed schema**, not a claim that upstream
pin delivery is already live or that a bot bearer can read browser-account files.

## Implemented selection semantics

For a currently requested file, a received `pinned_files` event selects delivery:
previous unselected artifact buffers are zeroed/discarded; later ordinary artifact
events cannot reintroduce files. Downloads are serialized, limited to twelve
unique IDs and 3,000,000 total declared bytes, 2 MiB per download. The normal
request-specific artifact count/format/PDF page rules still apply. Duplicate IDs
and identical output bytes are not sent repeatedly. Empty/invalid selections and
failed downloads, decoding/rendering or sends cannot produce success receipts.
Successful filenames come from actual sends, not model prose. A no-file turn
cannot activate pin downloading/delivery. Legacy artifact delivery remains when
no pin event appears. Raw server SVG events do not prematurely stop a stream
before a possible later pin event; local SVG handoffs retain bounded cutoff.

Only the configured API's HTTPS origin and exact `/api/ai-artifacts/{id}` path are
allowed; the path ID must match metadata. Signed query strings on that route are
allowed but never displayed/logged. Bearer credentials go only to that route.
No cross-origin signed-storage URLs, ports, URL credentials, redirects, IP literal
hosts or private/reserved DNS addresses. DNS is pinned into the socket. Eight-
second timeout, exact declared byte length, response MIME and identity encoding
are enforced. Unknown external signed origins need an explicit reviewed contract,
not a generic URL fetch or credential forwarding. Failed metadata is not proof
that a file exists. Endpoint authentication/ownership must also be enforced by API.

## Current server deliverable tool audit

| Tools in inspected AI_TOOLS | Current source output and Telegram handling |
| --- | --- |
| create_text_file | Final inline UTF-8 artifact; legacy path retained. Pin-compatible for supported text MIME/extensions. Browser/server text chunk buffering is not newly reimplemented in the Telegram local handoff. |
| create_json_file, create_csv_file | JSON/CSV artifacts; inert text delivery path, also generic pin-compatible. |
| create_docx_file, create_odt_file, create_pptx_file, create_epub_file, create_xlsx_file | Real package artifacts; supported Office/EPUB validation and document sends. Pinned downloads up to 2 MiB; local generation schemas retain their own stricter bounds. |
| create_pdf_file, svg_to_pdf | Inline PDF for direct API; genuine signature/page validation and document send. Browser serverStored URLs require a compatible server-to-server auth contract and are not silently treated as downloadable bot-owned data. |
| create_svg_image | Server-side sharp SVG rasterization, bundled Noto fonts, real PNG photo send. No duplicate raw vector by default. |

Browser-only utilities (for example generate_chart_svg, generate_qr_svg,
generate_mermaid_diagram, create_zip_bundle and generate_downloadable_file) are
not evidence of a server artifact or automatic Telegram execution support.
Generic pins can carry supported artifacts **if produced upstream**; unknown
binary formats still fail honestly. No host execution, universal tool claim or
new registrations in the API repo were added.

## SVG and supplied sunset.png

Confirmed existing SVG safety validation, sequential bounded sharp rasterization
and bundled Noto fonts; no browser/website renderer is reused. Added photo multipart
transport and PNG/JPEG binary admission with signature and bounded image metadata
validation. SVG becomes an actual `.png` attachment, with that actual filename in
the delivery receipt. Raw SVG is not additionally sent by default.

The supplied 800×600 sunset PNG is a nonblank rendered illustration with visible
bands/shapes. It does not establish a rendering failure or missing-font issue.
The original SVG/prompt was not supplied, so this work cannot reconstruct intended
visual detail or promise a more sophisticated composition. Renderer tests use
known SVG text, gradients and distinct glyphs; these are not a visual design audit
of every generated image.

## Remaining live verification

The upstream agent must ship a compatible pin event and a download route usable
by the bot's credentials (or a reviewed signed same-origin contract). Then verify
real deployed ownership, expiry, cancellation, byte/MIME correctness and Telegram
photo/document delivery. Fixture tests here do not prove live API/provider access.

## Reverification after PR66

Repository evidence confirmed before new edits:
- PR66 is **MERGED**, merge commit
  `686c3ce3f5856ef86295c8af1576cedd4f5a0ec9`.
- This follow-up branch starts at that merge commit. `src/pinnedDownloads.js`,
  pin-event consumption, photo transport, renderer integration and tests are
  tracked there; the initial working tree was clean. Prior work was not lost.
  “No Changes” against the merged base does not mean those files are missing.

Read-only recheck still returned upstream main
`50d3bcf23431c0263d5f3887d3c0bdc374803df8`. `ai-chat.js` was inspected on all twelve
visible upstream branches, including main; neither pin symbol was present.
This is evidence about remotely visible code only, not the companion agent's
unpublished local commits. A companion commit/PR reference is needed to reconcile
the claimed new implementation with the code visible here. No upstream changes
were made and no upstream branches were checked out or pushed.

A direct TLS request to the configured default deployed API URL failed with
`curl` SSL_ERROR_SYSCALL; the page-fetch tool also failed. The sandbox's outbound
host policy excludes that deployment host. No authenticated deployed SSE response
was obtained, so **the real deployed pinned_files schema remains unverified**.
The JSON schema supported in this repo is still the supplied proposed contract,
not a newly verified live contract. No credentials were requested, read or used.

Follow-up hardening directly rejects stalled downloads on cancellation even when
a transport fails to emit an abort error, destroys response/request resources on
all exits, and clears owned chunk copies without mutating transport-owned buffers.
The added end-to-end fixture runs SSE selection through the actual guarded binary
downloader, SVG/font rendering and Telegram multipart transport. It checks PNG
photo bytes, text document bytes, MIME/filenames, two-file delivery, unauthorized
response failure, no delivery claims on failure and signed URL/credential privacy.
This closes a test-coverage gap; it does not substitute for live integration.

Validation: full suite **300 passed, 0 failed, 0 skipped**; lint/build/diff pass.
