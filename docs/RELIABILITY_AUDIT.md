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
