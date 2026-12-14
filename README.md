# Nish AI Telegram Bot (`nish-ai-telegramme`)

A lightweight, low-memory Node.js Telegram bot powered by the **Nish AI Chat API** (`https://nishproductions.pages.dev/nishaichat/api/`). It streams live AI responses over Server-Sent Events (SSE), displays real-time tool execution statuses (`running` / `completed` / `failed`), and persists per-user, per-chat transcripts and rolling summaries in PostgreSQL with explicit user consent.

---

## Features

- **Native SSE Streaming & Live Updates:** Uses Node’s built-in `fetch` and `ReadableStream` (never spawning `curl` subprocesses) to parse SSE chunks across arbitrary TCP/UTF-8 boundaries and edit the Telegram reply with rate-limit throttling.
- **Real-Time Tool Statuses:** Displays concise tool status lines as tools execute (`Tool: search_web — running`, `Tool: search_web — completed`, `Tool: calculate — failed`) without exposing hidden reasoning, raw tool arguments/results, or upstream diagnostics.
- **Safe Upstream Event & Error Handling:** Handles `heartbeat`, `checkpoint`, `reset` (`provider` and `request` scopes), `handoff`, `incomplete`, `done`, timeouts, and HTTP `401`, `429` (`Retry-After`), and `502`/`503`/`504` errors without leaking tokens, headers, or upstream error bodies to Telegram or logs.
- **Durable Consent-Based PostgreSQL Memory:**
  - Stateless by default until a user explicitly opts in (`/start` buttons or `/privacy on`).
  - Strictly isolates data by `(telegram_user_id, telegram_chat_id)` using parameterized SQL.
  - Preserves the full transcript, timestamps, and tool status metadata in PostgreSQL while sending a compact rolling summary (`memorySummary`) plus a bounded recent message window to Nish AI.
  - Never silently deletes history and never silently records group chatter (in groups, the bot only responds to explicit commands like `/ask`, `@mentions`, or direct replies to the bot).
  - Includes `/privacy`, `/export` (full JSON download in private chat), `/clear`, and `/forget` (immediate permanent erasure).
- **Minimal Resource Footprint:** Zero web frameworks — uses Node’s built-in `node:http` and native `fetch` with a single runtime dependency (`pg`), bounded concurrency, a small PostgreSQL pool, bounded rate-limit buckets, and graceful `SIGTERM`/`SIGINT` shutdown.

---

## Startup & Scripts

```bash
# Install dependencies
npm install

# Run database migrations explicitly (also runs automatically at startup)
npm run migrate

# Start the bot (Suga.app auto-detected start command)
npm start

# Run tests, lint, and build verification
npm test
npm run lint
npm run build
```

**Clear Startup Command:** `npm start` (executes `node src/index.js`).

---

## Environment Variables

Copy `.env.example` to `.env` for local development (`.env` is gitignored — never commit real secrets):

```dotenv
TELEGRAM_BOT_TOKEN=                 # from BotFather; Suga Sensitive secret
TEMPAICHAT_API_URL=https://nishproductions.pages.dev/nishaichat/api/
TEMPAICHAT_API_TOKEN=               # fresh secret; must match Cloudflare Pages
DATABASE_URL=                       # durable PostgreSQL connection string
OWNER_TELEGRAM_IDS=                 # optional, comma-separated numeric admin IDs
RETENTION_DAYS=                     # optional; 0/unset keeps until /forget (see Privacy & Storage)
```

### Full Reference

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `TELEGRAM_BOT_TOKEN` | **Yes** | — | Bot token from [@BotFather](https://t.me/BotFather). Mark as **Sensitive** in Suga. |
| `TEMPAICHAT_API_URL` | No | `https://nishproductions.pages.dev/nishaichat/api/` | Nish AI Chat SSE endpoint. |
| `TEMPAICHAT_API_TOKEN` | **Yes** | — | Fresh Bearer secret. **Must match** the exact `TEMPAICHAT_API_TOKEN` secret configured in Cloudflare Pages (`1–4096` non-whitespace chars; no 32-char minimum enforced by the API, though `openssl rand -hex 32` is recommended). Rotate any previously exposed token. Mark as **Sensitive** in Suga. |
| `DATABASE_URL` | **Yes** | — | PostgreSQL connection URI (e.g. `postgresql://user:pass@host:5432/db?sslmode=require`). Mark as **Sensitive** in Suga. |
| `OWNER_TELEGRAM_IDS` | No | *(empty)* | Comma-separated numeric Telegram user IDs allowed to run `/admin_stats` (e.g. `123456789,987654321`). |
| `RETENTION_DAYS` | No | `0` | Age threshold in days (`0` = keep indefinitely until `/forget` or `/clear`). Never silently deletes records unless `AUTO_PRUNE_EXPIRED=true` is also explicitly enabled; otherwise users can inspect and prune old records via `/privacy` and `/prune_mine` after `/export`. |
| `AUTO_PRUNE_EXPIRED` | No | `false` | Set to `true` only if you want messages older than `RETENTION_DAYS` pruned automatically after turns. |
| `TELEGRAM_MODE` | No | `polling` (or `webhook` if `TELEGRAM_WEBHOOK_URL` is set) | `polling` (outbound `getUpdates` long-polling) or `webhook` (inbound HTTPS POST). |
| `TELEGRAM_WEBHOOK_URL` | If `webhook` | *(empty)* | Public HTTPS URL for webhook mode, e.g. `https://<your-suga-domain>/telegram/webhook`. |
| `TELEGRAM_WEBHOOK_SECRET` | No | *(empty)* | Secret verified against `X-Telegram-Bot-Api-Secret-Token` in webhook mode (`A-Za-z0-9_-`). Mark as **Sensitive** in Suga. |
| `HOST` | No | `0.0.0.0` | Bind address for the lightweight HTTP health/webhook server (`0.0.0.0` required on Suga). |
| `PORT` | No | `3000` | Listening port for `/health` and `/telegram/webhook`. |
| `PG_POOL_MAX` | No | `4` | Max connections in the PostgreSQL pool (kept low for 128–256 MiB RAM). |
| `MAX_CONCURRENT_CHATS` | No | `4` | Maximum concurrent active AI streams across users. |
| `USER_RATE_LIMIT_PER_MINUTE` | No | `10` | Per-user message limit per 60-second window. |
| `RECENT_MESSAGE_WINDOW` | No | `16` | Number of recent messages sent verbatim alongside `memorySummary`. |
| `SUMMARY_BATCH_MESSAGES` | No | `12` | Batch size of older messages folded into the rolling summary once history grows past the window. |
| `STREAM_EDIT_INTERVAL_MS` | No | `1200` | Minimum interval (ms) between `editMessageText` updates to avoid Telegram `429` flood limits. |

---

## 1. BotFather Setup

1. Open Telegram and message [@BotFather](https://t.me/BotFather).
2. Send `/newbot`, follow the prompts to pick a display name and a username ending in `bot`, and copy the generated token (`TELEGRAM_BOT_TOKEN`).
3. **Group Privacy Mode (Recommended):** Keep BotFather’s `/setprivacy` set to **Enabled** (the default). Even if disabled or if the bot is promoted in a group, this codebase enforces strict group filtering: it ignores ordinary group messages and only processes `/ask`, `/privacy`, `@<bot_username>` mentions, or direct replies to the bot’s own messages.
4. *(Optional)* The bot automatically registers its command menu (`/start`, `/help`, `/ask`, `/clear`, `/privacy`, `/export`, `/forget`) on startup via `setMyCommands`.

---

## 2. Secret Rotation (`TEMPAICHAT_API_TOKEN`)

Any previously exposed Bearer token must be treated as compromised and **never reused or committed**:

1. Generate a fresh token locally:
   ```bash
   openssl rand -hex 32
   ```
2. In **Cloudflare Pages** (`nishproductions`), go to **Settings → Environment variables / Secrets** and update `TEMPAICHAT_API_TOKEN` to the new value, then redeploy Cloudflare Pages so the updated secret takes effect.
3. In **Suga.app**, set `TEMPAICHAT_API_TOKEN` on the bot service to the **exact same value** and mark it **Sensitive** (lock icon).

---

## 3. Database Setup (PostgreSQL)

The bot stores all persistent state in PostgreSQL via `DATABASE_URL` (never on Suga’s ephemeral container filesystem or in process RAM). Migrations live in `migrations/001_initial.sql` and run automatically at startup (`runMigrations`) or manually via `npm run migrate`.

### Important Note on Suga Free Plan Resource Pools
According to Suga’s [Plan Limits](https://docs.suga.app/reference/limits):
- **Free organization pool:** `0.1 CPU cores` total, `256 MiB RAM` total, `1 GB` volume storage total, `1 project`, `1 environment`, `1 replica` max.
- **Per-service minimum floor:** `0.05 CPU cores` and `64 MiB RAM`, **and** Suga enforces a strict **CPU-to-memory ratio of 1 GiB to 6.5 GiB per CPU core** (at `0.05 CPU`, valid memory is ~`52–325 MiB`; at `0.1 CPU`, valid memory is `102–665 MiB`).

You have two ways to configure PostgreSQL with Suga’s Free plan:
1. **Recommended on Free Tier — External Managed PostgreSQL (e.g., Aiven Free / Neon / Supabase):**
   Give the entire `0.1 CPU` and `128–256 MiB` Free org budget to the Node.js bot container on Suga, and set `DATABASE_URL` to your external PostgreSQL URI (`postgres://USER:PASS@HOST:PORT/db?sslmode=require`).
2. **Co-hosted Private Postgres on Suga Canvas:**
   If running both the bot container and a `postgres:16-alpine` template container inside a single Free org (`0.1 CPU` / `256 MiB` shared pool), split resources carefully (e.g., `0.05 CPU` / `128 MiB` for the bot and `0.05 CPU` / `128 MiB` for `postgres` with a `1 GB` volume at `/var/lib/postgresql/data`), and reference the password with `DATABASE_URL=postgresql://postgres:{{postgres.POSTGRES_PASSWORD}}@postgres:5432/postgres`. Note that services with volumes briefly pause during redeploys because volumes attach to 1 replica at a time.

---

## 4. Deploying on Suga.app (Free Node.js Plan)

### Verified Suga Platform Behavior & Limitations
- **Build & Start Command:** Suga auto-detects Node.js from `package.json` and `.nvmrc` (Node 22 LTS; requires Node `>=20.11.0`), runs `npm install`, `npm run build`, and starts the app with `npm start` (`node src/index.js`). No Dockerfile is required.
- **Long-Running Containers vs. Sleep:** Suga runs standard long-running Docker containers rather than per-request serverless functions. However, containers can restart at any time due to deployments, node maintenance, or OOM kills (if exceeding the `256 MiB` Free memory cap). All conversation state is therefore kept in PostgreSQL, and `SIGTERM` triggers graceful shutdown.
- **Telegram Mode (`polling` vs. `webhook`) & Suga’s 120s Free Request Timeout:**
  - **Both modes are supported!**
  - **Long-Polling (`TELEGRAM_MODE=polling`, default):** Uses `25s` outbound `getUpdates` calls (well under Suga’s connection limits) while binding `0.0.0.0:3000` for `GET /health` probes. Outbound requests to Telegram and Nish AI are not cut off by public inbound ingress timeouts, and no public webhook URL setup is required.
  - **Webhook (`TELEGRAM_MODE=webhook`):** Supported via Suga’s public HTTPS endpoint (`PORT=3000` bound to `0.0.0.0`). On Suga’s Free plan, inbound HTTPS requests have a **120-second request timeout** and **5 Mbit/s (~625 KB/s) outbound bandwidth cap**. Our webhook handler immediately returns `200 OK` to Telegram after verifying `X-Telegram-Bot-Api-Secret-Token` and streams the AI response asynchronously via outbound Bot API calls, avoiding the 120s inbound timeout.
- **Log Retention:** Suga’s Free plan retains logs for **1 day** (no secrets or tokens are ever logged).

### Step-by-Step Suga Deployment
1. Sign in at [dashboard.suga.app](https://dashboard.suga.app), create a project, and open the environment canvas.
2. Click **Add → GitHub repository**, connect `Nishgamerrz/Nish-Ai-telegramme`, select branch `main`, and choose **Auto-detect**.
3. Under **Settings → Networking**, ensure service port `3000` is configured (and click **Add public URL** forwarding to `3000` if you want public `/health` checks or `webhook` mode).
4. Under **Variables**, add:
   - `TELEGRAM_BOT_TOKEN` *(mark Sensitive 🔒)*
   - `TEMPAICHAT_API_URL` = `https://nishproductions.pages.dev/nishaichat/api/`
   - `TEMPAICHAT_API_TOKEN` *(mark Sensitive 🔒 — exact match with Cloudflare Pages)*
   - `DATABASE_URL` *(mark Sensitive 🔒)*
   - `PORT` = `3000`
   - *(Optional)* `OWNER_TELEGRAM_IDS`, `RETENTION_DAYS`, `TELEGRAM_MODE`, `TELEGRAM_WEBHOOK_URL`, `TELEGRAM_WEBHOOK_SECRET` *(Sensitive 🔒)*
5. Click **Save changes**, then click **Deploy** in the top right and enter a deployment message.

---

## 5. Nish AI API & Streaming Behavior

- **Request:** `POST https://nishproductions.pages.dev/nishaichat/api/` with `Authorization: Bearer <TEMPAICHAT_API_TOKEN>`, `Content-Type: application/json`, `Accept: text/event-stream`, and JSON body `{ messages, memorySummary? }` (plus `continuation` / `clientToolResults` when gracefully declining browser-only tool handoffs).
- **Rolling Summarization:** When unsummarized turns grow past `RECENT_MESSAGE_WINDOW + SUMMARY_BATCH_MESSAGES`, the bot calls `{ action: "summarize", previousSummary, messages }` (falling back to a compact local deterministic summary if the summarize endpoint is rate-limited or unavailable) and updates `chat_sessions.rolling_summary` while keeping every raw message intact in `chat_messages`.
- **Telegram Message Limits:** Streaming previews are throttled (`STREAM_EDIT_INTERVAL_MS`, default `1200ms`) and capped safely below `4096` chars; once streaming completes, replies exceeding `4000` chars are cleanly split on paragraph/line/word boundaries into sequential Telegram messages.

---

## 6. Privacy, Consent, Group Safety & Storage Growth

- **Explicit Opt-In:** New users start in stateless mode (`unset`). Conversations are only written to PostgreSQL after `/privacy on` or tapping **Enable Memory (Opt In)**.
- **Per-User & Per-Chat Isolation:** Every query filters by parameterized `(telegram_user_id, telegram_chat_id)`. Even in shared groups, User A’s context is never mixed with User B’s.
- **Group Protection:** Unaddressed messages in groups/supergroups are ignored completely. The bot never records everyone in a group.
- **Honest Storage Policy:** Keeping every message forever requires growing PostgreSQL disk space — there is **no unlimited free storage**. By default (`RETENTION_DAYS=0`), records are never silently deleted. Users can run `/export` anytime in private chat to download a complete JSON archive, `/clear` to clear the current chat, `/prune_mine` to remove messages older than `RETENTION_DAYS`, or `/forget` to permanently erase all of their stored data.
