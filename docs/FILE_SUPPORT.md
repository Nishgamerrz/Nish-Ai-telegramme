# Saved uploads and format support

## What persists

In authenticated private Telegram chats, uploads are saved as original bytes plus
successfully extracted, redacted text in a dedicated `saved_files` SQLite table.
`user_preferences` stores explicit “call me …” and “reply/speak/talk …” preferences.
The existing storage checkpoint contains these tables alongside business state:
**configured local SQLite → configured PostgreSQL URL(s) → labeled temporary memory**.
One database is enough (`DATABASE_URL`); no second database is required.

Tables are created automatically in the working SQLite database. PostgreSQL uses the
existing automatically created `public.nish_checkpoints` table, whose JSONB snapshot
contains the logical file/preference tables. This is **not a separate PostgreSQL blob
table, unlimited object storage, per-user database or replication to every configured
database**. Only the first writable tier receives a changed checkpoint; all configured
tiers are inspected on startup to find the latest revision. Use one writer/replica.
Do not remove a database URL without migrating the newest state. If a configured store
cannot be verified at startup, existing durable data is isolated rather than overwritten.

Accepted uploads have a hard256KiB cap, including audio/video originals. Saved-file
budgets:20 files and1MiB encoded+extracted bytes per user/chat;64 files and4MiB globally.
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
| pdf | Existing bounded text extraction, <=20pages/20k characters. No OCR of scanned PDFs or encrypted PDFs. |
| docx | Main document text; no images, comments, headers or layout guarantees. |
| xlsx | Worksheet cell references, shared strings and stored values. No formula recalculation, chart/layout understanding or macros. |
| pptx | Slide XML text, no images/notes/layout understanding. |
| odt, ods, odp | `content.xml` text only; spreadsheet structure/repeated-cell semantics and layout are not reconstructed. |
| epub | Bounded XML/XHTML text; no DRM handling, illustrations or reading-order guarantee. |
| zip | Bounded selected text entries only; nested/binary files are not interpreted. |
| tar, tgz, tar.gz | Bounded regular text entries only. Links/devices/extended metadata unsupported. |
| gz | One bounded text payload with a supported underlying filename, e.g. `notes.txt.gz`. |
| jpg, jpeg, png, webp, gif, tif, tiff | Configured vision model required; actual decoder format checked, <=4M pixels; animation/multiple pages rejected. Interpretation can be wrong. |
| doc, pages, wps, ppt, key, mobi | Original storage/download only; no extractor. |
| xls, xlsm, xlsb, numbers | Original storage/download only; no legacy/macro-enabled spreadsheet extractor. |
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
encryption, symlinks, embedded executable `.bin`, XML entities/DOCTYPE and oversized
archives are rejected. Worker/native memory is additional to Node; provision and test
your actual Suga memory budget. No live Neon/Suga/OCR/transcription test was performed.
