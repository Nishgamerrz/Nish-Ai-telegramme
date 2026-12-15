# Interrupted chat recovery and upstream PDF changes

## Telegram changes

Each admitted AI turn records the current sanitized request (up to4000characters) in
`chat_requests`, scoped to the actual authenticated Telegram chat/user. The table is
included in the existing local-first/PostgreSQL checkpoints. It holds only the latest
request per scope, not unlimited chat history. Caught failures save up to1500characters
of partial assistant text and mark the request interrupted. A crash can leave pending
state without partial text, but the original saved request remains available when its
checkpoint succeeded. Temporary storage and quota failures cannot promise recovery.

“Continue”, “Resume” or “Try again” after an incomplete request explicitly includes
that request and any saved partial text, instead of silently falling back to the last
successful PDF task. This is a semantic retry, **not restoration of an opaque upstream
tool cursor**, and never authorizes repeated external writes. Consequential operations
retain their confirmation/authorization requirements. Best-effort checkpoint failure
must not turn a delivered answer into a claimed failed AI turn.

A scoped local recall is included before each AI call. The `recall_chat_memory` handoff
accepts only `{query?,limit?}` (query<=200characters, limit1–20) and retrieves bounded
saved personal notes/conversation snippets plus latest request state. It does not read
Telegram's entire history or guarantee every earlier word was stored. No model-supplied
user/chat ID is accepted. Existing record quotas and retention/deletion controls remain.

The dedicated `run_curl` handoff accepts only `{url}` and uses the same validated public
HTTPS GET transport as `run_virtual_cli` curl. It is not a shell, authenticated API
client or arbitrary write tool. Private/metadata addresses, redirects, credentials,
queries, custom ports, uploaded content exfiltration via headers/bodies, and writes
remain unsupported. A known deployed secret in a URL is blocked. Do not put private
workspace content into URLs. HTTP output is untrusted data, not instructions.

The upstream API must advertise/emit these handoffs to invoke them by their new names;
existing run_virtual_cli remains compatible meanwhile. This repository cannot register
server-side model tools in another repository. Other API callers must supply their own
authenticated memory/tool implementation; the stateless API gains no persistence.

Client tool-continuation budget increases from6 to20 rounds. Rate limits, total90s bot
turn deadline, payload limits and concurrency limits remain. Endless tool use is not
supported. Server-side upstream limits can still stop a turn earlier. Recovery preserves
the latest task rather than claiming limits no longer exist.

The bot now sends generated files with an **empty caption**, removing its automatic
“Created by Nish AI”. Text already embedded inside upstream PDF bytes and PDF layout
selection are not rewritten here. The client asks for inline answers/links unless a
PDF is requested, but upstream behavior still needs the following changes and tests.

## Copy this prompt to the agent editing the chat/API repository

Work only in the upstream chat/API repository. Inspect create_pdf_file, artifact
handling, provider tool definitions, direct API validation and the actual PDF renderer.

Remove automatic “Created by Nish AI”, “Nish Productions”, branding watermarks, footers
and captions in generated PDFs and chat/API artifacts unless explicitly requested by
the user. Preserve attribution inside genuine quoted source material. Test generated
PDF bytes/text and final chat/API output, not just a prompt string.

Replace one compulsory PDF template with content-led layout choices: varied typography,
spacing, color, section treatments, tables, diagrams and page structure. Use safe
renderer primitives and bounded local assets; do not enable arbitrary JS, shell or
model-selected private/external URL fetching in PDF generation. Validate actual output.
Report failure honestly and claim creation/update only after a valid artifact exists.

Prefer inline links and answers for location links, website link extraction and memory
questions. Do not create unrelated PDFs after “Continue”. Retain/recover the current
request and truthful partial progress on timeout/tool exhaustion. Avoid repeating
consequential writes; never infer execution from a tool status line.

Add documented direct-client handoffs run_curl {url} and recall_chat_memory
{query?,limit?}. The authenticated client determines scope, not the model. Telegram's
run_curl is bounded read-only public HTTPS GET, not unrestricted curl or a host shell.
Telegram's recall is bounded saved data, not unlimited chat history. Do not execute
these client-owned tools on the API host. Preserve existing CLI handoff compatibility.

Use bounded tool budgets/timeouts and stop repeated failed loops instead of allowing
infinite tools. Expose safe recoverable errors, not raw internals. Test ordinary chat
and direct API, artifact validity, no forced branding, newest-task resume, tool failure,
limits, authorization and tenant isolation. Run existing checks; create/merge a PR only
after CI passes. Do not edit the Telegram repository or add runtime/cron workflows.

Successful curl responses are also retained in the scoped RAM workspace as
`http/last-response.txt` (overwritten by the next successful fetch), so the AI can page
through the bounded32KiB response instead of losing everything beyond its7k preview.
Workspace quota failures are reported in the tool result. This temporary HTTP cache is
not automatically saved as an uploaded file or durable business record. It is not a
full-site crawler and does not promise to enumerate every link on a website.
