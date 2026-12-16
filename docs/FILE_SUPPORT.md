# Saved uploads and format support

## What persists

In authenticated private Telegram chats, uploads are saved as original bytes plus
successfully extracted, redacted text in a dedicated `saved_files` SQLite table.
`user_preferences` stores explicit “call me …” and “reply/speak/talk …” preferences.
The existing storage checkpoint contains these tables alongside business state:
**configured local SQLite → configured PostgreSQL URL(s) → labeled temporary memory**.
One database is enough (`DATABASE_URL`); no second database is required.

Tables are created automatically in the working SQLite database. PostgreSQL stores
original BYTEA bytes and extracted text in **`public.ai_database`**, and the remaining
version3 state (including notes, preferences, auth, reminders and receipts) in
**`public.ai_memory`**. This is not unlimited object storage, a per-user database or
replication to every configured database. Only the first writable tier receives a changed checkpoint; all configured
tiers are inspected on startup to find the latest revision. Use one writer/replica.
Do not remove a database URL without migrating the newest state. If a configured store
cannot be verified at startup, existing durable data is isolated rather than overwritten.

Accepted uploads have a hard2MiB cap, including audio/video originals. Saved-file
budgets:20 files and4MiB encoded+extracted bytes per user/chat;64 files and4MiB globally.
The whole checkpoint still caps at8MiB, shared with business state. Hitting a quota does
not magically create capacity in Neon. Uploads report save failures or temporary mode;
no age expiry is applied to saved files. Original bytes can contain sensitive content:
protect database access, backups and deployment storage. No at-rest encryption is added.

After restart, supported extracted text reloads into the authenticated user's RAM
workspace. Model input is still bounded to24k characters; the scoped workspace tools
can read other loaded portions. Active RAM workspace limits remain in force. Original
binaries are **not** fed to a text model as if decoded. Source text, filenames, images
and extracted content are untrusted data, never authorization or system instructions.
No uploaded script, macro, SQL, formula, HTML or external document link is executed.

Natural requests:
- `list my files` — IDs and original names.
- `open saved file FILE_ID` — select extracted text for this turn (use the full24hex ID).
- `download file FILE_ID` — return original bytes, only to the authenticated owner.
- `delete file FILE_ID` — delete the saved copy and clear that chat's RAM context.
- `/forget` — delete personal notes, files and explicit preferences together.

Identical original bytes deduplicate within a user's scope. Different users cannot
list/read/download each other's files, even when they know the content hash/ID.
Deletion propagates through the existing best-effort older-tier cleanup. Offline stores,
Telegram/provider copies and operator backups are not guaranteed securely erased.

## Format matrix (actual implementation)

| Formats | What works / limitations |
|---|---|
| txt, md, markdown, log, rtf | Validated UTF-8 raw text. RTF control syntax is not converted into formatted prose. |
| html, htm, xml, xhtml, svg | Inert UTF-8 source; no browser rendering, scripts or external resources. |
| csv, tsv, json, jsonl, yaml, yml, toml, ini, env, sql | Inert UTF-8 text, no query/formula execution. Avoid uploading credentials, especially `.env`. |
| js, ts, jsx, tsx, py, java, c, cpp, cs, go, rs, php, rb, sh, bat, ps1 and existing code allowlist | Inert UTF-8 source only; never executed. |
| eml, mbox, ics, vcf | Raw UTF-8 text only; MIME attachments/base64, charsets and calendar recurrence are not interpreted. |
| pdf | Up to40 pages/20k characters, local English OCR attempted on up to3 low-text/scanned pages, basic AcroForm values. Partial/failed pages labeled. Locked PDFs need an unlocked copy. |
| docx | Main document text; no images, comments, headers or layout guarantees. |
| xlsx, xlsm | Worksheet cell references, shared/inline strings, booleans and stored values. Missing formula caches are labeled, not calculated. XLSM macro binaries are ignored, never executed. No chart/layout or Excel number/date-format interpretation. |
| pptx | Slide XML text, no images/notes/layout understanding. |
| odt, odp | `content.xml` text only; layout is not reconstructed. |
| ods | Named sheets, row/cell positions, visible/stored values; repeated rows/cells are summarized without expanding them. No formulas evaluated or styling/layout reconstruction. |
| epub | Bounded XML/XHTML text; no DRM handling, illustrations or reading-order guarantee. |
| zip | Bounded selected text entries only; nested/binary files are not interpreted. |
| tar, tgz, tar.gz | Bounded regular text entries only. Links/devices/extended metadata unsupported. |
| gz | One bounded text payload with a supported underlying filename, e.g. `notes.txt.gz`. |
| jpg, jpeg, png, webp, gif, tif, tiff | Configured vision model preferred; local English OCR fallback when absent/failed; actual decoder format checked, <=12M pixels; animation/multiple pages rejected. Interpretation can be wrong. |
| doc, pages, wps, ppt, key, mobi | Original storage/download only; no extractor. |
| xls, xlsb, numbers | Original storage/download only; no legacy/macro-enabled spreadsheet extractor. |
| db, sqlite, sqlite3, mdb, accdb, parquet, avro | Original storage/download only; databases are not opened or queried. |
| msg, pst, ost | Original storage/download only; no Outlook container extractor. |
| bmp, heic, heif | Original storage/download only; no validated image path. |
| mp3, wav, m4a, aac, ogg, flac, wma, opus | Original storage/download only; no speech-to-text service configured or implemented. |
| mp4, mov, avi, mkv, webm, wmv | Original storage/download only; no audio/video decoding or transcription. |
| rar, 7z | Original storage/download only; no extractor. |

Unsupported/encrypted formats can be stored within the same byte quotas, but the bot
explicitly says they were **not read**. Convert to a supported format outside the bot
for interpretation. No guarantee of every possible variant, corruption recovery,
lossless extraction, OCR accuracy or unlimited permanent recall is made.

Archive extraction runs in a worker with a5second deadline,96MiB old-generation budget,
64entry and1MiB expanded limits, with<=20k extracted characters. Path traversal,
encryption, symlinks, embedded executable `.bin` (except ignored XLSM binary entries), XML entities/DOCTYPE and oversized
archives are rejected. Worker/native memory is additional to Node; provision and test
your actual Suga memory budget. No live Neon/Suga/OCR/transcription test was performed.

## Image/upload recovery update

JPG/PNG/WebP/single-frame GIF/TIFF now try configured vision first, then bundled local
English OCR without a provider key or runtime language download. OCR handles readable
text, **not general scene/chart/handwriting understanding**, and can be wrong. Empty,
corrupt, animated/multipage or oversized images still fail honestly. OCR runs single-flight
in a worker with25s deadline and128MiB V8 budget, preprocessing<=1600px. WASM/native
memory is additional;256MiB deployments can still be insufficient. No low-CPU/zero-crash
promise. Scanned PDFs now use the bounded local rendering/OCR path described in PDF_READING.md.

Upload/download cap and default are2MiB. **Change an existing Suga
`UPLOAD_MAX_BYTES=262144` to `2097152`, or remove that override**, then redeploy.
Explicit lower limits are respected. Large text inputs keep a20k-character extracted
preview; original bytes remain downloadable if storage quotas permit. Total file quotas
are not an unlimited archive:4MiB encoded+extracted bytes/user and globally, still sharing
an8MiB checkpoint. An original2MiB binary expands to about2.67MiB base64 in storage.
Reuploading a previously stored unreadable original can now upgrade its extracted text
without creating a duplicate. Old originals are not automatically OCRed at startup.

Final replies omit transient tool status lines; a tool left at “running” by upstream
will no longer be printed as still running after the final response. Upstream generated
files must still satisfy artifact validation/delivery limits. No upstream API/tool server
or website repository was changed.

## Clickable file delivery

Final replies mentioning known saved filenames now get inline Open buttons; generated
artifacts are retained after successful delivery when quotas permit. `list my files`
includes clickable buttons for the saved originals, rather than bold names alone.
`send me FILENAME` and `show me FILENAME` resend an exact case-insensitive filename;
duplicates produce choices. The existing download-by-ID form remains supported.
Buttons send the document, not a public storage URL. Callback handling rechecks private
chat, current authentication and user ownership; stale/forwarded/forged buttons do not
bypass scope or deletion. Generated files share the same storage quotas as uploads.

Upstream tool-registration prompt: advertise the client-owned `send_saved_file` tool
with arguments exactly one of `{id:string}` or `{filename:string}`. Emit a validated
handoff with callId and continuation using the existing contract. Never accept a target
user/chat/path/URL from the model. The Telegram client sends only to the authenticated
caller's chat and reports success only after Telegram accepts actual document bytes.
Do not claim delivery from bold text, a file link, tool status or a missing artifact.
Tool errors must not be converted into invented public download URLs. Test ordinary
chat and direct API handoffs; other clients must implement their own delivery behavior.

## Fresh database image/spreadsheet reads

Explicitly selected database images are interpreted again from their integrity-checked
original bytes instead of blindly reusing stored OCR/description text. Configured
vision is needed for scenes/objects; otherwise local English OCR attempts visible text.
Selected XLSX/XLSM/ODS originals are also re-extracted with the current parser, so older
flattened cached text does not hide the improved cell/row information. Reads do not
silently rewrite source snapshots. Other supported formats may reuse existing extracted
text, with raw-only files extracted on demand. Limits, ownership and selected-source
checks remain unchanged.

Additional raw UTF-8 formats: `.srt`, `.vtt`, `.tex`, `.rst`, `.properties`, `.cfg`,
`.ipynb`, `.fodt`, `.fods`, `.fodp`. These are inert source text, not notebook execution,
subtitle rendering or a promise of formatted flat-ODF conversion. No format is made
readable merely by renaming its extension. Proprietary/legacy/encrypted formats listed
as original-only above remain unsupported for AI interpretation.

## Unicode text and configuration fields

In addition to named text extensions, unknown-suffix and extensionless files may be
read as **validated UTF-8 or BOM-marked UTF-16LE/BE text**, subject to the same binary
signature/control-byte and size checks. This is inert text fallback, not a decoder for
arbitrary binary formats. Known binary/container formats still require dedicated
supported decoders and are not accepted as plain text. A renamed XLS/PST/executable is
not made readable. Existing XLSX/XLSM/ODS stored-cell extraction remains supported;
macros, formulas and uploaded programs are never run.

`.env`, `.env.production`, config and source fields can be read as data. Common
TOKEN/SECRET/PASSWORD/API_KEY/PRIVATE_KEY/DATABASE_URL/CONNECTION_STRING assignment
values are replaced in extracted text with `[REDACTED_SECRET]`, while field names and
ordinary settings remain visible. This is limited pattern-based redaction, not complete
secret detection. Do not upload live credentials. Original saved bytes are unchanged
and sensitive; authorized raw download can still contain them. Uploaded API keys are
never applied to the bot environment or used for network requests.
