# Stateless Node API for trusted Telegram backends

## Deployment

Run `npm run start:api` on Node 22.13+. This entrypoint does not start Telegram
polling, the bot's workspace registry, its internal CLI interpreter, a browser
process, or a tunnel. It binds `0.0.0.0:$PORT` (default 3000). Use one replica.
`GET /health` is local process health, not upstream/model availability.

Required Sensitive variables:

```env
TEMPAICHAT_API_URL=https://nishproductions.pages.dev/nishaichat/api/
TEMPAICHAT_API_TOKEN=YOUR_UPSTREAM_PAGES_TOKEN
NISH_CLIENT_API_TOKEN=YOUR_SEPARATE_TRUSTED_CLIENT_SECRET
# Optional, server-only; never distribute to callers:
NISH_API_RESUME_SECRET=YOUR_INDEPENDENT_STRONG_SIGNING_SECRET
PORT=3000
```

No `TELEGRAM_BOT_TOKEN` is needed in API-only mode. The two API tokens must differ;
the resume secret must also differ from the client credential. Without a configured
resume secret, a random process-local key is generated: restart invalidates pending
resumes. A stable server-only resume secret allows valid tickets to survive restart
without storing user state. Use independent high-entropy secrets and mark Sensitive.
Never give clients the upstream or resume secret. There is no arbitrary upstream
URL per request. `TEMPAICHAT_API_TOKEN` uses the existing nonempty configured-token
rules, not a new 32-character minimum.

Alternatively, the existing `npm start` bot service mounts the same API when
`NISH_CLIENT_API_TOKEN` is configured (otherwise `/v1/chat` returns 503). That mode
still has the existing bot's bounded RAM context/internal read-only CLI; those are
**not used by the stateless API**. Prefer API-only deployment for a strict separation.
No website-chat source or upstream tool catalog was changed. Existing CI is unchanged;
no workflow/cron/runtime worker added.

## Request

`POST /v1/chat` with `Authorization: Bearer <NISH_CLIENT_API_TOKEN>` and JSON:

```json
{
  "messages": [{"role":"user","content":"Search the public web and summarize this note."}],
  "attachments": [{"filename":"note.md","content":"Bounded extracted UTF-8 text supplied by the caller."}],
  "workspaceFiles": [{"filename":"src/main.js","content":"console.log('example');"}]
}
```

Call from a **trusted Telegram backend**, not an untrusted browser/app containing a
shared credential. That backend authenticates Telegram, binds users/chats, sanitizes
files and owns workspace/session authorization. This API has one trusted-service
credential and does not authenticate Telegram users or fetch their histories.
It cannot stop an authorized backend from deliberately mixing its own users' text.
All context is caller-owned and must be resent on every initial/resume request.

`attachments` is this wrapper's **extracted-text-only** convenience field. It is
combined with `workspaceFiles` and forwarded as confirmed upstream
`workspaceFiles: [{filename,content}]`. This is not a fabricated upstream binary,
base64, PDF, image or vision schema. No extraction, upload storage or filesystem
access occurs in this API. Caller text stays request-local; no workspace/session
registration or history is saved between requests. Upstream marks workspace text
as untrusted user data. Resending the same content is not permission to execute it.

Limits (all combined limits apply, so individual maxima may not fit together):

- Entire request **128,000 bytes**, including resume fields and JSON escaping.
- 1–32 user/assistant messages, <=8,000 chars each, <=32,000 chars total; last user.
- At most 20 combined attachment/workspace files, <=20,000 chars each,
  <=24,000 chars combined; safe distinct relative paths. No silent truncation.
- Unknown top-level fields are rejected; callers cannot supply upstream keys,
  system messages, tool definitions or arbitrary tool results on an initial call.

## Tools and public pages

Existing Nish AI **server-executed tools**, including public web search (`search_web`),
calculation and server file-generation tools, remain available through the configured
upstream model/tool catalog. Ask for those operations in normal user text. This
wrapper does not install a new search provider or guarantee an upstream provider's
availability. Browser-only `web_search` is not translated into a pretend server
search; unsupported browser tools return a failed result. Search safety/provider
behavior remains the upstream service's responsibility.

Confirmed `fetch_url_markdown` and `deep_scrape` handoffs are fulfilled by the
local lightweight **non-rendering HTML/text reader**:

- Public HTTP/HTTPS GET only, default ports; no URL credentials, query strings,
  fragments, IP-literal hosts, cookies, custom authorization or response credentials.
- Resolve DNS once, require all answers to be public IPv4, reject local/private,
  link-local/reserved/metadata addresses and IPv6; pin the validated address into
  the socket while preserving TLS hostname verification. No proxy-env support.
- **Zero redirects**, even same-host. Never follow meta refresh, links or resources.
- Reject Content-Disposition downloads, non-text/non-JSON MIME, compressed responses;
  <=32 KiB response, four-second deadline including DNS. Extract <=12,000 chars,
  and send <=6,000 chars / escaped-result budget back to upstream.
- Strip script/style/template/iframe/object/SVG text; run no JavaScript, scripts,
  CSS, workers, forms, browser navigation or downloads. No subprocess or disk cache.

**A real JavaScript-capable headless browser is not implemented.** Chromium,
screenshots, dynamic rendering, login, browser sessions, anti-bot challenges and
large pages are unsupported. Static text extraction is the supported free-tier
fallback, not a claim of a full browser. A genuine browser requires a separately
reviewed resource/security architecture; feasibility on the current free service
has not been verified. Sites requiring JS, redirects, query parameters, IPv6-only
DNS or compression can fail closed rather than be partially “browsed.”

CLI/workspace tools `run_virtual_cli`, `read_workspace_file`, and
`inspect_workspace_tree` are **client-owned**. The API validates known payload
fields, path and text sizes, then emits a handoff. It never imports or calls the
bot's Virtual CLI interpreter, host shell, filesystem or process execution APIs.
Clients must enforce their own sandbox/allowlist policy; a schema-valid CLI command
is not a safety endorsement. Optional model-supplied `code`/`files` remain inert data
sent to the client, not something the server executes. Other browser-only tools
return explicit unsupported failures, not silent success.

## SSE and exact stateless resume

Events use `data: <JSON>\n\n`. Consumers should support:

- `content` (`delta`), `heartbeat`, `checkpoint`, `reset` (`request`/`provider`),
  `incomplete`, and safe `tool` lifecycle events.
- Validated `artifact` events (text/JSON/CSV/SVG/PDF using the existing format).
  Four files max, <=900,000 encoded chars/decoded bytes per artifact, with the
  existing per-event/stream budget. Sidecar `.design.json` is omitted.
  Rejected outputs emit `artifact_rejected`, not a claim of file delivery.
- `handoff`, `done`, `error`. Hidden reasoning, raw tool results and diagnostics
  are not relayed. A tool status event **never authorizes command execution**.

A handoff looks like:

```json
{
  "type":"handoff",
  "continuation":"OPAQUE_ENCRYPTED_CONTINUATION",
  "resumeToken":"SIGNED_RESUME_TICKET",
  "calls":[{"id":"display-id","callId":"call_1","name":"run_virtual_cli","args":{"command":"ls"}}],
  "serverResults":[]
}
```

The continuation is an AES-256-GCM sealed copy of the **exact upstream continuation**.
Return the string unchanged; do not parse, display or rewrite it. This keeps any
protected provider reasoning in that opaque state out of client-visible plaintext.
A separate HMAC ticket binds its hash, the original normalized messages/files,
call IDs/names, prior tool-use metadata, local-result hashes, audience, round budget
and expiry. The client credential alone cannot forge resume tickets.

Execute permitted calls **on the client side only**, then resend original messages,
attachments/workspace text, the unchanged `continuation`, unchanged `resumeToken`,
and `clientToolResults`:

```json
[
  {"id":"call_1","name":"run_virtual_cli","ok":true,"content":"src/main.js"}
]
```

Failure form: `{"id":"call_1","name":"run_virtual_cli","ok":false,"error":"Unsupported client command"}`.
Use the exact `callId` as result `id`, not the display ID. Include one result for
every pending call, no extras, duplicates or changed names. Success content <=6,000
chars, failure error <=500; each result JSON <=7,500 chars. Successful results cannot
include an error; failed results cannot include content. If `serverResults` is
nonempty (mixed page-reader/client handoff), include each of those results **unchanged**
as well. They are signed by hash and cannot be rewritten by a caller.

Tickets expire five minutes from the initial request; resuming does not extend
expiry. Six upstream rounds total, <=8 calls per handoff, <=32 tool-use records.
Large continuations that cannot fit a bounded resume envelope fail explicitly.
There is no server-side pending-call table. Therefore valid tickets are **replayable
until expiry**; this is not an exactly-once execution service. Clients must deduplicate
execution and enforce their own authorizations. The API can validate that a reported
result matches a call, not verify that a client's command actually succeeded.

After a completed answer the API appends a concise `Tools used: ...` content delta
listing completed/failed tools (or `none`), then emits `done`. Tool records survive
resumes and provider resets in signed state; failures are not hidden by successful
retries with distinct IDs. Error exits mark running tools failed, append available
summary and emit a safe error. Do not render a handoff as a completed answer. On
reset, roll back answer text as instructed while retaining tool activity metadata.

## Runtime and privacy limits

One active API request per process, no queue, 20 authenticated requests/minute
shared by the trusted credential (400/429/503 before SSE where appropriate).
90-second total, 30-second inactivity limit, 4-million-character aggregate SSE
budget, 64,000 content characters, and bounded outgoing buffering. There is no
per-Telegram-user server quota: the trusted backend must implement that. Responses
never log bodies, commands, pages, files, credentials, continuation or raw errors.
Only small credential/rate/concurrency bookkeeping outlives a request, not user data.
No filesystem temp files, database, persistent volume or browser profile. Strings
are GC-eligible on return, not a cryptographic erasure guarantee. Upstream AI/search
providers and Telegram have their own retention policies.

Public Suga limits previously reviewed in README: Free max 0.1 CPU / 256 MiB, shared
org budget, typical default 128 MiB and 120s HTTPS request cap. API-only mode avoids
an extra process/browser and defaults below ingress timeout, but **whole-process RSS,
throughput, live plan allocation, deployment and outbound access have not been
measured/tested on Suga**. No promise of always-on or unlimited concurrency. Use
one API-only container within your actual budget; if co-hosted, bot and API each
have their own admission limit, so budget for both. SIGTERM closes the API, aborts
in-flight HTTP/SSE and closes the listener. Host filesystem/shell access is not an
API feature. Website chat and existing bot CLI behavior are unchanged.

Tests are local/mocked: authentication, attachments/context, exact/tampered/expired
resume, client-key forgery rejection, encrypted hidden continuation, artifacts,
reader restrictions, SSRF/DNS pinning, safe failures, startup/timeout/shutdown.
No production credentials, real public navigation, browser subprocesses or production user-data
disk writes were used; separate bot tests use and remove temporary SQLite fixtures. Run `npm ci && npm run lint && npm run build && npm test`.

## Authenticated provider status and copyable examples

Bot startup now requires durable password configuration; API-only startup does not.
The bot's passwords, business DB, workflow confirmations and media processing are
**not** used by `/v1/chat`. See ../README.md for bot deployment and optional providers.
Existing API route limits, stateless context and client-owned CLI contract above
remain in force. Optional OpenAI media/planner capabilities belong to the bot, not
to this generic direct-chat endpoint. Website chat was not modified.

Set `BASE_URL` to your deployed HTTPS service URL in your own terminal; credentials
come from your local environment, never from source code or example literal secrets:

```sh
BASE_URL=https://YOUR_SERVICE_HOST
curl --fail-with-body --silent --show-error \
  -H "Authorization: Bearer $NISH_CLIENT_API_TOKEN" \
  "$BASE_URL/v1/providers"
```

Representative response before a configured Nish request has been observed:

```json
{"providers":[{"id":"nish","model":"upstream-managed","observedAt":null,"httpStatus":null,"quota":"unknown","billingCredits":"unknown","retryAt":null,"remainingRequests":null,"remainingTokens":null}],"billingCredits":"unknown"}
```

Only configured services appear. HTTP status and Retry-After are observed response
data; documented OpenAI remaining-request/token headers are shown only for those
actual integrations. Nish is an opaque proxy: its request headers or model names
do not establish upstream balances or remaining provider count. Missing fields stay
unknown/null; this is not a billing or provider-credit endpoint. Status is process
telemetry, not durable history; restart clears the observations.

```sh
curl --no-buffer --fail-with-body --silent --show-error \
  -H "Authorization: Bearer $NISH_CLIENT_API_TOKEN" \
  -H 'Content-Type: application/json' \
  -H 'Accept: text/event-stream' \
  --data '{"messages":[{"role":"user","content":"Explain how reminders work."}],"workspaceFiles":[],"attachments":[]}' \
  "$BASE_URL/v1/chat"
```

Representative completed SSE (actual deltas and tool usage depend on upstream):

```text
data: {"type":"content","delta":"The Telegram bot can save durable reminders."}

data: {"type":"content","delta":"\n\nTools used: none."}

data: {"type":"done"}

```

A real client must buffer across network chunks until blank-line SSE event boundaries,
parse each `data:` JSON block, render tool traces separately, roll back text on resets,
and handle `artifact`, `artifact_rejected`, `handoff`, `error` and `done`. One HTTP
chunk is not one event. A CLI handoff is **not** `done`: apply your client sandbox/
authorization rules, then resume with the original context, opaque continuation,
resume token and every exact matching bounded result as specified above. Do not
execute a tool merely because a `tool` status event says it is running. Generated
artifacts require validated content/type handling, not host path interpretation.
