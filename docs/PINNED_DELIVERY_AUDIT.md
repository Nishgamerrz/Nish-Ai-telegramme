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
