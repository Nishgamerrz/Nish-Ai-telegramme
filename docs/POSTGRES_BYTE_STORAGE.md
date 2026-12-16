# Original bytes in PostgreSQL rows

“AI database” is the display name; the physical SQL table is **public.ai_database**
(lowercase, underscore, no quoted space). One file is one row, not one row per byte.
`content BYTEA` stores the original byte array. There is no bucket client, bucket URL
or bucket fallback in this bot. No new connection environment variable is required.

## Schema and scope

- `tenant TEXT`, `scope TEXT`, `id TEXT`: composite primary key. Tenant is existing
  BUSINESS_ID/default; scope is authenticated private Telegram chat:sender, never a
  model-supplied identity. ID is the existing content-hash prefix.
- `filename TEXT`, `content BYTEA`, `byte_length INTEGER`, `sha256 TEXT`.
- `extracted TEXT`: bounded serialized extracted workspace text, not executable data.
- `bytes BIGINT`: existing logical encoded+extracted quota accounting, not raw size.
- `created BIGINT`, `ordinal INTEGER`: timestamp and stable snapshot row order.

New rows have a database length check, 2 MiB original-byte maximum, and full SHA-256.
Reads validate actual bytes/length/hash. Search sees only owned filename/extracted text;
raw bytes are decoded on demand by supported parsers, never dumped into an AI prompt.
Credentials/configs remain inert and extracted secret values are redacted as documented.
Remaining state/preferences/auth/chat history stay in `public.ai_memory` JSONB.

The role needs CREATE on public and ownership/DML/COMMENT rights on these bot tables.
Table ownership markers are `nish-telegram-byte-files-v1` for ai_database and
`nish-telegram-storage-v1` for ai_memory. Existing incompatible/unowned target tables
are rejected, never dropped or adopted by adding a comment. Other applications must
use a separate schema/database unless there is an explicitly compatible identity/schema
contract; a shared password or URL is not authorization to read each other's files.

## Atomic upgrade

Back up all configured stores before upgrading; retain one writer/replica.
Startup probes each configured PostgreSQL target using a transaction advisory lock:

1. Create owned targets if absent; verify ownership of existing targets.
2. If public.files has this bot's old storage-v1 marker, migrate only this tenant's
   base64 rows into BYTEA. Verify the stored bytes and SHA-256 before deleting that
   tenant's old file rows. Other tenants remain until their own migration.
3. Legacy public.nish_checkpoints tenant snapshots also migrate into ai_memory plus
   BYTEA file rows with byte verification before removing that tenant's checkpoint.
4. Commit the whole operation, or roll back on any decoding, integrity, permission,
   schema or write failure. Legacy tables themselves are not dropped.

Old file rows plus new target rows for the same tenant are ambiguous and block migration;
so do a legacy checkpoint plus existing memory, or owned orphan file rows without memory.
Do not manually delete a copy to guess the winner. Unowned public.files belongs to
someone else and is left untouched, not used as a migration source. Startup uncertainty
continues to prohibit durable overwrites across tiers. Failed migrations can be retried
once the underlying issue is resolved; no destructive bucket migration is necessary.

## Local-first still applies

Existing order is persistent Suga/local SQLite first, then configured PostgreSQL targets,
then labeled temporary RAM—not replication. Automatic target setup/migration runs on
startup even when local wins, but a new file stored only locally is not automatically
copied into every database. Preserve every configured source when recovering newest
state. Do not simply remove a local path or database URL to force migration.

SQLite logical saved_files/checkpoints and in-memory snapshots retain base64 for
compatibility; only PostgreSQL file rows switch to BYTEA. The existing 8 MiB snapshot,
file counts, per-user/global saved-file quotas, timeouts and numbered URL aliases remain.
This is not unlimited storage or universal interpretation of proprietary/encrypted files.
No live Neon/PostgreSQL/Suga/provider deployment verification is implied by local tests.

Stop older bot instances before upgrading; do not run old and new adapters together.
Old code reads public.files and cannot understand the new BYTEA layout. Rolling back
to that code after migration requires an explicit tested data downgrade or restoration
from backup, not just redeploying an old commit.

## Save AI memory to PostgreSQL even when local storage works

Set `AI_MEMORY_DATABASE_MIRROR=true` in the **Telegram service's Suga environment**
and redeploy. Keep the existing numbered PostgreSQL URLs; do not paste secrets into
chat. Default `false` preserves the original local-first/failover-only behavior.
With mirroring enabled, a successful local checkpoint is also written to each
configured PostgreSQL tier: memory/business state goes to `public.ai_memory`, and
original saved-file bytes go to `public.ai_database`. This mirrors the bounded
checkpoint, not just notes. Use only databases authorized to hold that data.
The bot's existing `storage` command reports database mirror status separately
from the primary storage mode. A local success alone does not mean the mirror
succeeded. Failed mirrors have a 60-second cooldown and are retried on a later
save, including unchanged snapshots; this is not a background replication service.

All configured stores must be readable and agree on the latest revision at
startup. If any cannot be verified, the bot keeps temporary memory and does not
silently overwrite durable records. Restore connectivity first, then restart.
Do not remove an unreachable database merely to bypass this check: it may contain
the newest copy. Back up/reconcile its data first. Concurrent writers still cause
a safety stop; run one writer for a tenant. Mirroring is not multi-writer support.

`ECONNREFUSED` indicates a refused TCP connection, not a missing memory table.
Check the affected service's existing connection URL, database availability,
public endpoint/port and network access in the provider dashboards. An upstream
Prisma connection failure likewise requires checking that database/provider.
Application code cannot repair a stopped endpoint. Do not disable TLS verification
or print connection URLs to diagnose it. Database 2 being reachable does not prove
that databases 1 and 3 have no newer data. Logs naming `dashboard.js`, `discord.js`,
`systemevents.js` or a relay are from other code, not this Telegram repository;
its mirror setting will not repair those services' replication loops.
