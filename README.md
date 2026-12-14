> **Optional persistent business mode:** [setup, env and limitations](docs/BUSINESS_MODE.md).
> Includes password-gated private chat, durable reminders/notes/records, source change
> monitoring and a two-hour cooldown. Requires a mounted volume. The RAM-only
> descriptions below apply to default bot mode, not opt-in business mode.
> PDF text uploads and generated SVG-to-PNG delivery are now supported by the bot;
> image understanding and universal file parsing are not.

# Nish AI Telegram: RAM-only bot and restricted Virtual CLI

**New:** [Stateless trusted-client Node API](docs/STATELESS_API.md), including exact
client-owned CLI handoffs, public page text reading, artifacts and tools-used summaries.
Use `npm run start:api` for API-only deployment; website chat is unchanged.

Node 22.13+ (latest Node 22 patch recommended), native `fetch`/SSE, a small HTML-parser dependency for the optional API page reader, no database, no persistent user-data storage. **No bot runtime on
GitHub Actions.** The existing workflow is CI tests only and is unchanged.

## Run / configure

Set environment variables from `.env.example` in the service settings, then use
Suga's normal Node service startup:

```sh
npm ci
npm run lint
npm run build
npm test
npm start
```

Only `npm start` runs at container startup; do not put install/build/tests into the
start command. No manual background terminal commands are needed. Required:

- `TELEGRAM_BOT_TOKEN` — BotFather token, Sensitive.
- `TEMPAICHAT_API_URL=https://nishproductions.pages.dev/nishaichat/api/`
- `TEMPAICHAT_API_TOKEN` — exact configured Pages token, Sensitive. No `Bearer `
  prefix in the variable; no invented 32-character minimum (nonempty, <=4096,
  non-whitespace, matching endpoint configuration).

Use `TELEGRAM_MODE=polling`, one replica, `HOST=0.0.0.0`, and Suga's provided `PORT`
(or 3000). Webhook mode instead requires a public HTTPS `TELEGRAM_WEBHOOK_URL` and
`TELEGRAM_WEBHOOK_SECRET`. Incoming webhook bodies are capped at 256 KiB, with
10-second HTTP request/header timeouts and at most 32 HTTP connections. At most
12 update handlers are retained; excess updates are ignored without saving context
or issuing additional Telegram requests (overload shedding, not a durable queue).
`GET /health` reports local process health and RAM-only storage, **not** external
AI availability. Unknown routes, including `/internal/virtual-cli/v1/execute` and
`/internal/virtual-cli/v1/files`, return 404: there is no public CLI/file API.

### Upgrade from PostgreSQL / volume versions

PostgreSQL/SQLite code and dependencies are removed. `DATABASE_URL`, all numbered
URLs, `DATA_VOLUME_PATH`, `VOLUME_MAX_MB` and `BUSINESS_MEMBER_IDS` are no longer used.
Remove those settings and unmount any data volume. This version **does not read,
import or delete old records** on external databases/volumes. Review retention,
export if needed, and erase/decommission old storage through its provider yourself.
No automatic cross-user business sharing or permanent memory remains.

## Suga: verified facts vs. unverified deployment

Reviewed public docs on 2026-12-14:

- [Services](https://docs.suga.app/concepts/services.md): Node source auto-detection
  and container workloads, GitHub build-on-push to a watched branch. This supports
  a normal long-lived process architecture, not a Functions/cron worker.
- [Plan limits](https://docs.suga.app/reference/limits.md): Free per-service maximum
  0.1 CPU, 256 MiB RAM, 1 replica; **organization-wide** shared pool 0.1 CPU / 256 MiB.
  Default new service 0.1 CPU / 128 MiB. Free egress 5 Mbit/s (~625 KB/s), public
  HTTPS request timeout 120s. Log retention 1 day. CPU/memory ratio rules apply.
- [Networking](https://docs.suga.app/configure/networking.md): public HTTPS ingress
  and private service networking, with explicit ingress idle/request timeouts.

**No authenticated Suga runtime/plan access is available in this development
session.** Earlier user-provided startup logs showed polling could start, not that
this revision works in production. No production Telegram/Nish AI/Cloudflare
connectivity probes were made. Docs describe outbound bandwidth but do not prove
that your particular service can resolve/reach every required destination. At
runtime Telegram authentication fails safely if unavailable; AI failures become
safe user-facing messages. Check that your service can reach `api.telegram.org`
and the configured Nish AI host on HTTPS. Optional curl destinations must also be
reachable. Direct Cloudflare Tunnel egress is not needed here.

Recommended starting allocation: one container, 0.1 CPU / 128–256 MiB (within your
org pool), one simultaneous chat. Application quotas are conservative logical
bounds, **not a measured whole-process RSS or performance guarantee**. No Suga
load, sleep/resume, OOM, process-supervisor, SIGTERM grace-period, or tunnel-lifetime
test has been performed. Restarts/OOM lose all context. If your service sleeps or
is stopped by its plan/configuration, polling stops until the container restarts;
this code cannot override platform policy. Never interpret health as “always on.”

### Tunnel decision

The bot, workspace, and CLI share one process. The CLI uses authenticated internal
function calls rather than exposing another network listener. Therefore **no
Cloudflare tunnel is needed, installed or supervised**, and no tunnel URL/session
registration is stored. `CLOUDFLARE_TUNNEL_TOKEN` is preserved as an optional legacy
configuration name but intentionally ignored with a fixed, credential-free warning.
Do not point an independently managed tunnel at this service to expose extra
routes. Supervised `cloudflared` support on your Suga service is **unverified** and
not claimed. Supporting a separate remote CLI/tunnel would require a separately
reviewed authenticated, route-filtered architecture; it is not silently enabled.
Tests cover normal startup, service-start failures, cleanup and ignored tunnel
configuration—not an actual cloudflared deployment.

## File flow (no empty-workspace promises)

1. Telegram updates supply actual user/chat IDs; only addressed group messages
   (`/ask`, @mention, replies to this bot) are processed. Text, captions, quotes
   and up to four supplied reply-chain levels are read. Arbitrary chat history
   cannot be fetched. Up to three delivered/replied attachments per turn.
2. Telegram `getFile` + bounded HTTPS download into RAM. Token-bearing URLs and
   upstream bodies are never logged. Upload cap **256 KiB**, configurable downward.
   Filenames are flattened/sanitized; supplied MIME types do not authorize content.
3. Accept UTF-8 plain text, Markdown, JSON, CSV/TSV, logs, and documented source
   extensions (JS/TS/Python/Java/C/C++/C#/Go/Rust/Ruby/PHP/Lua/Shell/HTML/CSS,
   XML/YAML/TOML/config text and a few other source-text extensions in `fileTools.js`).
   Fatal UTF-8 decoding, binary/control-byte and common binary-signature checks
   reject mismatches even if named `.txt`. JSON/CSV are text, not executed or
   necessarily syntax-validated. HTML/source is data only. **No archives are
   unpacked, no uploads executed. Incoming PDF/SVG/images/audio/Office files are
   unsupported**; there is no suitable bounded PDF parser/vision path here. A
   rejection is reported explicitly in Telegram instead of claiming it was read.
4. Store supported text in the actual `(chat ID, user ID)` RAM workspace. On every
   turn, provide contents through the confirmed `workspaceFiles` request field,
   not just a filename notice. The upstream implementation marks workspace content
   as untrusted data; file instructions are never elevated to application rules.
   At most 20,000 chars per file / **24,000 chars total** are sent; newest filenames
   are preferred. Larger files remain bounded in RAM but API context is truncated.
5. Authorized tool calls can additionally list/read that same workspace through
   real `run_virtual_cli`, `read_workspace_file`, `inspect_workspace_tree` handoffs.
   An optionally restricted/unauthorized CLI does not prevent the safe file-to-text context path.

### Generated files

Confirmed SSE shape: `{type:"artifact", artifact:{id,filename,mediaType,content,
encoding?}}`. Server creation tools include `create_text_file`, `create_json_file`,
`create_csv_file`, `create_svg_image`, `create_pdf_file`, `svg_to_pdf`. Text is UTF-8;
PDFs are base64. Validate extension/media type, encoding, size and PDF signature;
reject active-script SVG and unsupported binary output. `.design.json` preview
sidecars are omitted. Up to four distinct valid artifacts, each <=900,000 encoded
characters and <=900,000 decoded bytes (also limited by the SSE event cap), are
sent to **the originating chat** with multipart `sendDocument`. Buffers are zeroed
on completion/error/shutdown where possible. Invalid/oversized outputs get an
explicit delivery notice. HTTP success from Telegram is required; generation
alone is not confirmation of delivery.

Telegram's [official FAQ](https://core.telegram.org/bots/faq) documents hosted Bot
API getFile downloads up to 20 MB and sent files up to 50 MB; the
[Bot API](https://core.telegram.org/bots/api) documents multipart uploads. These
application caps are deliberately much smaller. We did not probe live limits.

## Authenticated internal Virtual CLI API

**Starts automatically with `npm start` inside the existing bot process on Suga.**
No additional server, Suga terminal, tunnel, install, CLI env variable or manual
command is required. Without an explicit membership list, all actual Telegram
users who can chat with the bot can use the restricted CLI **only in their own
user/chat workspace**. This changes the previous opt-in CLI default; it does not
expose a public command endpoint or grant host access.

If `VIRTUAL_CLI_API_TOKEN` is unset/blank, startup generates a cryptographically
random internal capability in RAM. It is never put in prompts, Telegram messages,
logs or disk; restart rotates it. The backend issues opaque sessions only from the
authenticated Telegram update identity. Missing/invalid internal credentials still
fail closed at the session boundary; the application supplies the credential
itself, not the AI or user.

Existing settings remain optional for advanced operators:
- `VIRTUAL_CLI_API_TOKEN`: use a separately configured Sensitive secret instead of
  the generated process-local one. Not needed for normal use.
- `VIRTUAL_CLI_ALLOWED_TELEGRAM_IDS`: a nonempty comma-separated numeric list
  restricts CLI to those users. Unset/blank means every actual bot user, each
  isolated to their own workspace. A token by itself is **not** a user allowlist.

Sessions last at most 120 seconds, are scoped to that user/chat,
and are revoked after the turn and on shutdown. No model-supplied IDs are trusted.
`execute(session, validatedCall)` is an internal server-to-server-style API, not an
HTTP endpoint. Files are handed off in RAM; no separate upload API/file IDs needed.

Supported commands (no persistent shell, no host execution):

- `help`, `pwd` (always `/workspace`), `ls [relative-directory]`
- `cat file` / `read file`, `head file` / `tail file` (10 lines)
- `grep "literal phrase" file` (not regex), `wc file`
- `curl URL` — restricted HTTP fetch described below

Paths must be safe relative paths in that user's workspace; absolute paths,
traversal, shell metacharacters, chaining, pipes, redirects, substitutions,
expansion, unsupported options, scripts and installs are rejected. Quoted tokens
are supported but not a shell. `run_virtual_cli` accepts actual upstream normalized
fields `command,path,query,code,files`; nonempty code/files are rejected, optional
path/query can only supply safe read arguments. File creation/edit/deletion tools,
Python/JS execution, package installs and upstream browser-only tools are explicitly
unsupported. This is a deliberately smaller adapter than the website's browser CLI;
**the website is not modified** and its tool descriptions may advertise operations
this adapter will reject. It is not a general Linux sandbox.

Only a real handoff dispatches operations; tool-name/status events do not execute
anything. Exact `callId` is used as the continuation result `id`. Unsupported tools
return safe failed results and statuses, not raw diagnostics. CLI output goes only
as bounded untrusted tool content to Nish AI, not directly to Telegram. The model
can summarize permitted file contents in its answer. Configured credentials are
redacted from output; do not upload additional secrets into a conversation.

### Restricted curl

The read-only workspace commands need no new env. Network fetching remains an
optional, separate capability: set `VIRTUAL_CLI_CURL_HOSTS` to **exact trusted public
DNS hostnames**. Empty disables
fetching. HTTP/HTTPS **GET only**, default ports only; no credentials, query strings,
fragments, IP-literal URLs, custom headers, auth, request bodies or redirects
(redirect limit **zero**, including redirects back to the same host). Response must
be text or JSON with identity encoding, <=32 KiB, within 4 seconds including DNS.
DNS addresses must all be public IPv4; IPv6 and mixed/private/reserved responses
fail closed. A validated address is pinned in the socket lookup (TLS still uses the
original hostname), preventing a second DNS resolution/rebinding. No proxy-env
support. Command deadline 4.5 seconds; one operation per chat and **one globally**,
10 operations/user/minute and 30 globally/minute. Returned content max 7,000 UTF-8
bytes (also JSON-escaped size capped for upstream's 8,000-character result budget).
Fetched content is never executed. Choose trusted, read-only destinations: even a
GET can have side effects on poorly designed services.

## RAM/resource limits and lifecycle

| Resource | Default / hard ceiling |
| --- | --- |
| Upload per file | 262,144 bytes (configurable lower) |
| Workspace per chat+user | 524,288 bytes, 20 files |
| Workspace global | 8 MiB, 64 scopes |
| Expiry | 900s inactivity (can lower), cleanup each minute and on access |
| Recent chat context | 64 user/chat scopes, 8 messages / 16,000 chars each |
| AI requests | 1 concurrent default, max 2; queue max 4 |
| Chat requests | 10/user/minute default, 30 globally/minute default |
| CLI sessions | max 64, 120s, revoked at end of turn |
| CLI operations | 1 global, 1 per scope; 10/user/min, 30/global/min |
| CLI result | <=7,000 bytes / escaped chars |
| HTTP fetch | <=32 KiB, 4s, zero redirects |
| AI/SSE | first byte 30s, idle 45s, total configurable (90s example); stream size/event caps |
| Artifact output | 4 files, <=900,000 encoded chars/decoded bytes each |

Quotas count UTF-8 workspace data, not V8 string overhead, HTTP buffers, GC or whole
process RSS. Workspace references are dropped on expiry/clear/shutdown, strings
become GC-eligible (not a cryptographic memory-erasure guarantee). Download and
artifact byte buffers are zeroed where practical. No `/tmp`, filesystem user data,
volume writes, database storage, tunnel registrations or Actions artifacts are
used. Only stdout logs are emitted; Suga controls their retention. Telegram and
Nish AI have separate storage/privacy policies. Build/dependency files are not
user-data storage. Restart loses everything; **no permanent memory**.

`/clear` or `/new` clears this chat's RAM; `/forget` clears your active scopes.
`/privacy` describes temporary context, not a persistence opt-in. `/start` remains
“Hi! How can I help you today!” Streaming previews are throttled and final answers
chunk below 4096 characters. Timeouts/errors replace the original Thinking status;
late AI callbacks are ignored. SIGTERM/SIGINT stops admission, cancels active AI/CLI
work, clears RAM/session registries, stops polling, closes HTTP and exits. Platform
SIGKILL cannot run cleanup, though process memory disappears. Network/platform
failures can prevent sending a final Telegram error.

## API verification and tests

Inspected read-only source in `Nish12345678910111/Robloxstudio`:
`functions/nishaichat/api.js`, `functions/nishaichat/api/index.js` alias
`functions/tempaichat/api.js` (passes JSON to upstream); `functions/api/ai-chat.js`
validates `{filename,content}` workspace files and emits handoff/artifact events;
`functions/_lib/ai-client-tools.js` defines/normalizes `run_virtual_cli`;
`cloudflare-pages/src/shared/nish-ai-browser-tools.js` defines read/tree tools.
Result contract: `{id: callId,name,ok,content? ,error?}` via `clientToolResults`
alongside returned `continuation`. Request body <=512,000 bytes. Actual live
endpoint deployment may differ; no website code or API schema was changed here.
There is no assumed binary/vision request format.

`npm run lint && npm run build && npm test` checks syntax and mocked integration,
RAM quotas/expiry/isolation/auth, CLI allowlists, DNS pinning/SSRF/redirect/timeouts,
SSE dispatch/status/reset/artifacts, file transfer and startup/shutdown. Tests
never use production secrets/endpoints, host shell execution or user-data disk
files. Existing CI stays CI-only. No actual Suga deployment or load test claimed.
