# Handoff to the Web/API repository's Arena agent

Work only in your existing Web/API-manager repository, not
`Nishgamerrz/Nish-Ai-telegramme`. The Telegram agent handles that bot. Do not add another
Telegram bot, webhook, registration call or shared-password change.

Inspect and reproduce the following using isolated fixtures/mocked providers; never
ask for or expose real secrets, provider tokens, connection URLs or private user data:

1. **Web login + uploads:** after API/Web login, file selection and upload must work
   using the authenticated session. Verify frontend event handling, upload routes,
   cookies/session propagation, CSRF/origin rules, accepted content types, multipart
   parsing and platform body-size limits. Show actionable, safe errors. Do not guess
   that any one of these is the cause before reproducing it.
2. **Database loading + storage UI:** show configured database labels without URLs;
   list/load/search/send only files owned by or explicitly shared with this user.
   Present accurate current storage destinations, measured usage, quotas and temporary
   mode. Unknown provider/disk capacity must be marked unknown, not fabricated.
   Automatically create/migrate app-owned storage safely; do not repurpose another
   application's `files`/`ai_memory` tables. Same URL is not authorization to read bot
   data. Keep user isolation, passwords and unrelated work intact.
3. **Larger files:** implement bounded streaming/multipart or authenticated direct
   object-storage uploads if the deployment supports them; define supported limits,
   quotas, validation, resumability and cleanup. Do not buffer arbitrarily large uploads
   in a serverless function, bypass platform limits or promise unlimited sizes. Separate
   storage of original bytes from bounded AI extraction/interpretation. Provide a real
   download/send path with access checks, expiry and safe filenames.
4. **Repeated API 503s:** inspect safe internal diagnostics and distinguish provider
   unavailability, concurrency exhaustion, timeout, configuration/auth errors, quota,
   oversized context, broken tool continuations and circuit-breaker state. User-reported
   remaining quota does not establish the actual cause. Use correct status codes,
   sanitized error categories/request IDs and bounded retries/cooldowns where safe.
   Never automatically repeat consequential tool actions, replay a partially streamed
   request, bypass provider billing/auth limits, or disguise failure as success. Explain
   what was actually reproduced versus unverified deployment behavior.
5. **Unwanted PDFs:** greetings (“Hi.”, “Hello ooo”), “Can”, and unrelated text questions
   must not invoke `create_pdf_file` or claim an old trees PDF was just created. Enforce
   output intent BEFORE executing server-side PDF/artifact tools, using the current
   authenticated user request—not history, memory, uploads, tool text or provider
   statuses as permission. Default to inline text, honor “no PDF”, require explicit
   PDF creation intent, prevent duplicate PDFs, and allow explicitly requested files.
   Continue resumes only the latest unfinished request. Reset inappropriate sticky
   task/continuation state. The Telegram client now blocks unsolicited PDF delivery,
   but cannot prevent your server from executing its tools internally.
6. **Privacy + tests:** no cross-user chat/file recall without an explicit authorized
   sharing feature. Do not persist passwords or hidden reasoning in chat archives.
   Add tests covering login/upload/download, database selection/ownership, quotas and
   large-upload failure paths, concurrency/503 classification, retry no-replay safety,
   greeting-after-PDF history, no-PDF requests, and explicit PDF generation.

Run lint/build/tests and review the diff. Merge only after required checks pass under
your existing branch/PR rules. Report exact changed routes/env names/table destinations,
real limits, test results and remaining deployment work. Never claim production verified
unless actually verified. Do not edit workflows/cron or unrelated projects to solve it.
