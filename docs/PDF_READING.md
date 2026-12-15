# PDF conversion for AI: actual support and limits

The same path is used for Telegram uploads and explicitly selected, owned database
PDFs. Database PDFs are freshly extracted rather than blindly reusing old cached text.
The AI receives bounded page-labeled UTF-8 text and extraction warnings, not binary
bytes passed off as text. Original uploaded bytes remain downloadable within storage
quotas. This is a reader, not a layout-preserving PDF editor or standards validator.

| PDF kind | What this implementation does |
|---|---|
| Standard/digital | Extracts selectable text with page labels and basic line breaks. No promise of perfect table/column reading order. |
| Image-only/scanned | Renders low-text pages locally and runs bundled English OCR, within the3-page OCR budget. Does not require a vision API key. |
| Searchable/OCR | Uses the existing text layer; sparse text pages may get another OCR attempt. Does not verify that a hidden text layer is accurate. |
| Mixed text + scanned pages | Keeps selectable text pages and attempts OCR on low-text pages. A small header on an otherwise scanned page may prevent the heuristic from detecting all image text. |
| PDF/A | Tries compatible standard PDF text/rendering. Does not validate archival conformance or convert to PDF/A. |
| PDF/X and PDF/VT | Tries compatible text/rendering. Print profiles, spot colors, variable-data semantics and color accuracy are not certified or preserved as editable design. |
| PDF/UA | Tries text/form extraction. Does not validate accessibility tags or guarantee screen-reader reading order. |
| AcroForm | Includes up to100 visible annotation field values per processed page, bounded by the text limit. Does not run form scripts. XFA is disabled. |
| Signed | Ordinary compatible text may extract. Signatures are not authenticated or certified. |
| Password-protected/encrypted | Password-required files are rejected. Supply a permitted unlocked copy; do not send passwords in chat. No password-cracking/bypass functionality. |
| Corrupt/unsupported | Parser attempts some recoverable cases, but can still reject. No fabricated read success. |

## Bounds and reporting

- Upload cap remains2MiB, subject to a smaller explicit UPLOAD_MAX_BYTES override.
- Process at most the first40pages and20000characters. Text truncation is labeled.
- Attempt OCR on at most3low-text pages (currently fewer than16letters/digits in the
  extracted text). Failed attempts also consume the budget to prevent expensive loops.
- Render longest edge<=1600pixels, canvas<=2.6M pixels; PDF images over12M pixels may
  be omitted by the PDF engine. OCR is English, error-prone and not general scene,
  handwriting, mathematical notation or chart understanding.
- PDF worker deadline45seconds;128MiB V8-old-generation budget. Cancellation terminates
  the worker. Native canvas, image decoding and OCR WASM memory are **additional**;
  this is not an RSS guarantee. A256MiB service may be insufficient—verify/provision
  memory and CPU for your deployment. Expensive media processing remains single-flight.
- Partial/missing pages and OCR warnings go to the model with the extracted text.
  If no readable text is found, extraction fails instead of claiming success.
- PDF JavaScript/eval and XFA are not executed. Links, embedded files, audio/video,
  launch actions and uploaded executables are not followed or run.
- No provider, database, deployment or production-memory probe was performed.

## Other requested extensions

See FILE_SUPPORT.md for the full matrix. Modern Office/ODF, selected archives, images
and validated text formats have separate bounded readers. `.tmp` is accepted **only
when its bytes are valid inert UTF-8 text**; `.bat`/`.sh` are text, never executed.
Legacy `.doc`/`.xls`/`.ppt`, `.accdb`, arbitrary database binaries, `.iso`, `.rar`/`.7z`,
HEIC and unsupported audio/video formats remain stored-original/download-only.
`.exe`, `.dll`, `.sys` are not executed, decompiled or presented as readable prose.
Supporting an extension for byte-preserving storage is not supporting its interpretation.

Tests use generated digital, scan-only, mixed, long, corrupt/cancelled and AcroForm PDFs,
including real OCR of raster pixels. These fixtures do not prove every variant of every
PDF standard or every document language works.
