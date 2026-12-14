# Nish AI Telegram bot

Dependency-free Node.js bot using native `fetch` and SSE streaming with Nish AI.
**No database, mounted volume, or runtime writes of chat/files to disk.**

## Run / Suga setup

Use Node 22. Set the following environment variables as **Sensitive** in Suga:

- `TELEGRAM_BOT_TOKEN`: bot token from BotFather
- `TEMPAICHAT_API_TOKEN`: fresh token matching the Nish AI API

Optional configuration is listed in `.env.example`. Never commit `.env` or tokens.

```sh
npm ci
npm run lint
npm run build
npm test
npm start
```

On Suga, connect this repository, use `npm run build` and `npm start`.
Use one Node service and **no database service or storage volume**. A reasonable
starting allocation is 0.1 CPU and 128–256 MiB RAM, subject to your plan's shared
limits. `HOST=0.0.0.0`; honor Suga's `PORT`. Health: `GET /health`.
Polling is the default and needs no incoming Telegram webhook URL. For webhooks,
set `TELEGRAM_MODE=webhook`, `TELEGRAM_WEBHOOK_URL=https://your-host/telegram/webhook`
and a strong `TELEGRAM_WEBHOOK_SECRET`. Keep exactly one bot replica.

If upgrading from the old version, remove the old database connection, retention,
and pool settings from Suga. Delete any old database service/volume yourself **only
after exporting anything you need**; this code does not delete old deployed data.
Deployment on Suga and real production APIs have not been tested here.

## Chat and files

- Private chat: send messages, documents, or captions. In groups, use `/ask prompt`,
  `@botname`, or reply to the bot. Unaddressed group messages are ignored.
- Reads delivered text, captions, quotes and up to four reply-chain levels supplied
  by Telegram. Bots cannot retrieve arbitrary historical chat messages. Forwarded
  text delivered as message text is read, not the original sender's private chat.
- Upload text, code, Markdown, JSON, CSV, XML, YAML, HTML, SVG or ZIP containing
  UTF-8 text. Downloads use Telegram `getFile` and bounded in-memory streaming.
- At most three attachments per request, **2 MiB each**; ZIP entries are capped at
  50 with 512 KB decompression limits per entry. Only 20,000 characters per file
  and 24,000 total workspace characters are supplied to the AI. Oversized content
  is truncated; files are not retained for later turns—reply to/reupload them.
- PDF extraction is basic uncompressed literal-text extraction only. Scanned,
  encrypted, compressed, complex-font PDFs and image OCR are not supported. Photos
  are identified but not visually understood; ask with readable text instead.
- Ask Nish AI to create text, PDF, JSON, CSV or SVG files. Server-side creation
  tools emit artifacts which are decoded in RAM and sent using `sendDocument`.
  Base64 PDFs are supported; internal `.design.json` sidecars are omitted.
  Up to eight artifacts per turn, at most 900,000 encoded characters each
  (also subject to the SSE event cap), are accepted. Artifacts over these limits
  are omitted. Unsupported browser tools return a safe failure to the AI;
  workspace `read_file` / `list_files` handoffs are supported.

## Privacy and bounded resources

No persistent history. A bounded temporary RAM cache holds at most 64 isolated
user/chat conversations, up to 8 messages / 16,000 characters each. Entries expire
on 15 minutes of inactivity (cleanup every minute), eviction, or restart. No file
buffers remain in the cache. `/clear` or `/new` clears this chat; `/forget` clears
your cached context across chats. `/privacy` explains this behavior. There is no
persistent export or opt-in database mode anymore.

Default: 2 concurrent AI requests, at most 4 waiting, 10 user requests/minute,
and one active request per user/chat. Streams have timeouts, response-size and
message-size bounds. Telegram previews are throttled, tool statuses are concise,
and long final answers split below Telegram's 4096-character limit. No hidden
reasoning, raw tool arguments/results, upstream error bodies or credentials are
intentionally sent to Telegram/logs. Logs go to stdout only (Suga controls their
retention). Telegram and the AI provider have their own storage/privacy policies;
this is **not** a promise that Telegram, providers, images, builds or platform logs
consume zero storage. The application writes no user data or files to Suga disk.

API: `POST https://nishproductions.pages.dev/nishaichat/api/`, bearer auth,
SSE content/tool/artifact events with checkpoint/reset/continuation support.
Health and webhook tests plus mocked SSE/file tests run without production secrets
or real Telegram/Nish AI requests. No heavy framework or runtime npm dependencies.
