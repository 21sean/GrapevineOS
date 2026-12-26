# Grapevine setup and operations

Setup, deployment, and infrastructure notes. For what Grapevine is and how it
is built, see the [README](../README.md); for the agent's design, see
[agent-architecture.md](agent-architecture.md).

## Quick start

The default path runs Supabase locally. Install the Node version in `.nvmrc`
and start Docker Desktop (or a Docker-compatible daemon), then:

```bash
npm ci               # one lockfile for all workspaces, including the pinned CLI
npm run setup        # local database, migrations, configuration and demo data
npm run dev          # api  -> http://localhost:8787
                     # web  -> http://localhost:5174
```

The setup command works on Windows, macOS and Linux. The first run needs network
access for container images. It binds the local stack to loopback, creates
`server/.env` and `web/.env.local`, and preserves custom settings. It refuses
hosted database URLs and production mode. It does not reset an existing database.

Seven events marked `[Demo]` use fictional descriptions, fixed venue coordinates,
and dates over the next seven days. `npm run demo:seed` refreshes only those demo
rows; existing settings and real events stay intact. It refuses remote databases.
`npm run setup -- --no-demo` skips seeding. The older `seed:supabase` script is a
legacy import, not the onboarding seed.

Browse the list without model downloads or API accounts. Add a public Mapbox token
to enable the map. Chat/extraction need the Python environment and a local model;
Google/GitHub sign-in needs OAuth configuration. Local Supabase includes services
beyond Postgres; a standalone Postgres backend is not implemented.

Use `npm run doctor -- --browse` for browsing checks and `npm run doctor` for the
full configuration. The doctor probes `app_settings`; it does not certify every
migration. Stop with `npx supabase stop`. Rerun setup to resume and apply new migrations.

`npm run smoke:local` starts temporary API and web processes on available loopback
ports. It checks readiness, seven upcoming demo events, a checkpoint and pending
writes across separate processes and an API restart, and the web API proxy.
It removes only its temporary checkpoint. It does not call a model or verify
OAuth/Mapbox. The `Clean install` workflow runs this against a fresh database after
running setup twice. `GRAPEVINE_API_URL` optionally changes Vite's development
proxy target; normal development defaults to `http://localhost:8787`.

## Hosted Supabase

Run `npm run setup -- --hosted` to create missing templates without changing
existing files. Fill in the credentials below, then use the pinned CLI:

```bash
npx supabase login
npx supabase link --project-ref <your-project-ref>
npx supabase db push --remote
npm run doctor
npm run dev
```

CLI v3 targets local databases by default. Keep `--remote` on hosted migration
commands. Hosted setup does not seed demo data or apply migrations automatically.

Full feature configuration:

- **Node 22.23.3** (`.nvmrc` pins the tested version; `nvm use` reads it). Node 24.15+ and 26+ are also supported by the dependencies.
- **Basalt and Muse Glimmer 1.5** for the private deployment and GPU tests.
  See [event extraction](#event-extraction) and the [quality guide](../llm/README.md).
- **[Ollama](https://ollama.com)** is an optional chat runtime. If selected,
  choose an installed model in Admin → Models.
  The structured-output profile requires a local runtime; hosted subscription CLI
  generation is disabled. See [LLM setup and quality gates](../llm/README.md).
- **vLLM, optional**: set `GRAPEVINE_LLM_RUNTIME=vllm` in `server/.env` to serve chat
  from vLLM 0.33.0. Set `GRAPEVINE_EXTRACT_RUNTIME=inherit` to share it
  with event extraction. It needs Linux or WSL2 and about
  25 GB of free VRAM, and it holds that memory while it runs. See
  [the vLLM runtime guide](../llm/README.md#vllm-runtime).
- **NVIDIA Triton, optional**: `docker compose --profile triton up -d` serves the
  same checkpoint through Triton Inference Server 2.75.0 and its vLLM backend, and
  `GRAPEVINE_LLM_RUNTIME=triton` routes the gate to it. It needs Linux Docker with
  the NVIDIA Container Toolkit (Docker inside WSL2 works), the same 25 GB of VRAM,
  and `TRITON_MODELS` set to the directory that holds the weights. See
  [the Triton runtime guide](../llm/README.md#triton-runtime).
- **Python 3.12 and uv 0.6.9**: run `uv sync --directory llm --frozen --group eval`
  before starting the server. The Node gateway launches this local environment.
- **Supabase**: copy `server/.env.example` to `server/.env` and set
  `SUPABASE_URL` and `SUPABASE_SECRET_KEY` from your project's dashboard
  (Settings → API); copy `web/.env.example` to `web/.env.local` and set
  `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` there. Apply the
  schema with the Supabase CLI (`npx supabase link --project-ref <ref>`, then
  `npx supabase db push --remote`). For sign-in, enable the Google/GitHub providers (see
  **Auth** below)
- **Mapbox**: a scoped public token (`pk.`, styles/tiles/fonts only) as
  `VITE_MAPBOX_TOKEN` in `web/.env.local`, and a secret token (`sk.`) as
  `MAPBOX_SECRET_TOKEN` in `server/.env`. Tick **`places:read`** on the secret
  token to get the venue card (hours, photos, accessibility, busy times) in the
  event panel; without it everything else still works and the card is omitted.
  See [mapbox-places.md](mapbox-places.md) for the preview quota

`npm run doctor` checks configuration, database access, and whether the two ports
are free, and prints the fix for anything missing. A fresh hosted database has no events: paste a newsletter into
Admin → Ingest or run a search in Admin → Discover to fill the map.

## Event extraction

The default `GRAPEVINE_EXTRACT_RUNTIME=basalt` uses Muse Glimmer 1.5
through the local Basalt Codex router. The server sends only
`glimmer1.5:30b` to `http://127.0.0.1:11436/api/codex/v1/responses`. The
router must map that alias to the local `muse-glimmer-1.5-30b` model.
Use a router with this mapping on the same machine as the API.
No ChatGPT account, API key or Codex tools are passed to the model.

For a dedicated Glimmer instance, set `GRAPEVINE_LLM_RUNTIME=basalt`
and `GRAPEVINE_LLM_BASE_URL=http://127.0.0.1:18098`. Leave
`GRAPEVINE_EXTRACT_RUNTIME` unset or use `inherit` to run web chat and
event processing on this instance. Use a separate loopback-only Basalt
configuration with one slot, INT8 KV and a context size that fits local
GPU memory. A 131,072-token context was tested with the 30B NVFP4 model.
This configuration leaves the shared Codex router profile unchanged.

For the reviewed Glimmer release, set `GRAPEVINE_BASALT_ENGINE` and
`GRAPEVINE_BASALT_PACK` in the untracked `server/.env` to the absolute
executable and NVFP4 pack paths. `GRAPEVINE_BASALT_PYTHON` optionally
selects Basalt’s own Python environment. `GRAPEVINE_BASALT_LIBS` adds
library directories to the child process path. Check the installation,
then leave the second command running alongside the server.

```sh
node --env-file=server/.env scripts/serve-glimmer.mjs --check
node --env-file=server/.env scripts/serve-glimmer.mjs
```

The launcher verifies the [engine and pack digests](../llm/evals/models.basalt.json)
and writes only a local service configuration in `server/.cache`. The model
loads on demand and unloads after 45 seconds of inactivity. The launcher
does not install software, start the API or change shared model settings.

In **Admin → Providers**, check the router and the last Glimmer HTTP
status. A reachable router can still fail to load the model. Use
**Admin → Ingest** to preview a sample newsletter without committing it.
The Python gate validates structured responses before Node accepts
them. Failed extractions keep the email pending within the retry budget.

To use the configured chat runtime for event extraction, web verification,
enrichment and ratings instead, set `GRAPEVINE_EXTRACT_RUNTIME=inherit`
in `server/.env` and restart the API. Failed requests never switch runtimes
automatically. The existing chat and evaluation settings stay independent.

For private iPhone access to processed events, see the
[Supabase mobile feed](supabase-events.md).

## The email worker

The worker (`workers/email-ingest`) inserts each parsed email into the
`raw_emails` table. The local server subscribes to that table over Supabase
Realtime, so extraction starts the moment mail lands. No tunnel, nothing to
redeploy when your laptop's address changes, and a startup pass catches up on
anything that arrived while the machine was asleep.

If the Supabase insert ever fails, the worker dead-letters the raw email to
the `RAW_EMAILS` KV namespace (30-day TTL) and an hourly cron retries those
copies back into Supabase, deleting each one only after it inserts. Recovery
is automatic; nothing waits on someone noticing.

The worker has observability enabled, so `npx wrangler tail` (or the
Workers logs in the dashboard) shows exactly what happened to a delivery.

**Point the catch-all at the worker** (Cloudflare dashboard, your zone):

> Email → Email Routing → Routing rules → **Catch-all** → Edit →
> Action **Send to Worker** → `grapevine-email-ingest` → Save. Make sure the
> catch-all rule is **enabled**.

**To deploy the worker (and after code changes):**

```bash
cd workers/email-ingest
# wrangler.toml ships with placeholders: put your account id and the id of a
# KV namespace you created (npx wrangler kv namespace create RAW_EMAILS) in it.
export CLOUDFLARE_API_TOKEN=...    # "Edit Cloudflare Workers" token
export CLOUDFLARE_ACCOUNT_ID=...   # dashboard → Workers & Pages
npx wrangler secret put SUPABASE_SECRET_KEY   # once, same key as server/.env
npm run deploy
```

Processing is event-driven: the worker pings `/api/ingest/inbound` after each
insert (set `INGEST_URL`/`INGEST_KEY` in the worker to your tunnel or deploy
URL) and the server extracts the new row right away, so the local model isn't
woken on a timer. A backlog pass runs once at startup. Where the worker can't
reach the server, set `INBOX_POLL_SECONDS` in `server/.env` to also poll on a
timer. Processed state lives on the row itself.

### Is it free?

Yes, end to end. **Email Routing** is free and unlimited. The **Workers free
plan** (100k requests/day) covers Email Workers. The **Supabase free tier**
(500 MB database, 5 GB egress) is orders of magnitude above this workload:
tens of newsletters a day, purged after 30 days. One caveat: free-tier
projects pause after about 7 days with no traffic; the poller's queries count
as traffic whenever the server is running, and the dashboard restores a
paused project in one click.

## The data store (Supabase)

All app data lives in a Supabase Postgres project (free tier): `events`,
`sources`, `users` (profiles for `auth.users`), `user_google_calendar`
(Vault-backed), `calendar_entries`, `event_reactions`, `chat_threads`,
`chat_messages`, `chat_checkpoints` and `chat_checkpoint_writes` (the
agent's durable memory), `guardrail_scans`, `conversation_evals`,
`push_subscriptions`, `push_keys`, `push_sends`, `ingests`, `raw_emails`,
`discovery_searches` (server-wide searches and per-user watches),
`app_settings`, `place_lookups`, `place_details`, and `trips`,
`trip_expenses`, `day_plans`, `day_plan_items`, which are reserved for trip
planning and not read by the app yet.

- **Schema** is tracked in `supabase/migrations/` and applied with
  `npx supabase db push` locally or `npx supabase db push --remote` when hosted; [CONTRIBUTING.md](../.github/CONTRIBUTING.md) has the rule that
  keeps the folder and the database in step.
- **Access model**: RLS is enabled on every table with no policies and the
  Data API roles have no grants, so the posture is deny-all. Only the server
  and the email worker (secret key) can touch data; the browser talks to the
  Express API and uses Supabase solely for auth.
- **Secrets**: the Google Calendar refresh token lives in Supabase Vault,
  not a plaintext column; service-role-only RPCs are the read/write path.
- **Connections**: everything uses supabase-js/PostgREST over HTTPS,
  including the agent's checkpointer. No raw Postgres connections, nothing
  to pool, free-tier friendly.
- **Housekeeping**: nightly pg_cron purges keep storage flat: raw emails
  (30d), push-send dedupe keys (60d), ingest logs (180d), and cached Mapbox
  _misses_ (90d, so transient failures heal). Mapbox hits, geocodes and venue
  records alike, are kept permanently. The server's own nightly sweep trims
  past events and chat checkpoints (`EVENT_RETENTION_DAYS`,
  `CHAT_CHECKPOINT_RETENTION_DAYS`).
- **Types**: `server/src/db-types.ts` is generated. Regenerate after schema
  changes with `npm run db:types -w server`; a localhost `SUPABASE_URL` uses
  the local stack. A hosted URL uses its project ref and needs the CLI signed
  in (`npx supabase login`, or `SUPABASE_ACCESS_TOKEN` in the environment).

## Auth (Supabase Auth: Google + GitHub)

Sign-in is **Supabase Auth** with the PKCE authorization-code flow,
industry-standard OAuth 2.1, run entirely by supabase-js in the browser.
The Express API never sees a password or provider secret for sign-in; it
verifies each request's `Authorization: Bearer` JWT **locally** against the
project's JWKS (asymmetric ES256 signing keys), so there's no auth-server
round trip per request.

- **Providers**: Google and GitHub today; Apple slots in later with one more
  button once a Services ID + signing key exist.
- **Identity model**: `auth.users` is the source of truth;
  `public.users` is a profile row (same uuid) kept in sync by a DB trigger,
  so every FK (`calendar_entries`, `event_reactions`, `chat_threads`,
  `push_subscriptions`, `discovery_searches.user_id`) hangs off a stable id.
  Accounts with the same verified email are linked to one user automatically.
- **Google Calendar sync** is an incremental consent: a signed-in user
  clicks Connect, supabase-js re-runs the Google flow with the
  `calendar.events` scope + offline access, and the returned refresh token
  is handed to the server which stores it in **Supabase Vault** (encrypted
  at rest, libsodium AEAD). It is only readable through
  `security definer` RPCs granted to `service_role`; access tokens are
  minted on demand and cached in memory only.
- **Session state** lives with GoTrue (the old `sessions` table and its
  cron purge are gone).
- **Admin**: on a laptop (`NODE_ENV` unset) the admin surface is open to
  anyone who can reach the port. Set `ADMIN_EMAILS` to restrict it to
  signed-in accounts, and `NODE_ENV=production` on a deployed server, which
  closes it entirely when `ADMIN_EMAILS` is unset. [SECURITY.md](../.github/SECURITY.md)
  has the full table.

One-time dashboard setup (Authentication → Sign In / Providers):

1. **Google**: create an OAuth client (Web) in Google Cloud Console with
   redirect URI `https://<project-ref>.supabase.co/auth/v1/callback`, paste
   its client id/secret into the Google provider, and enable it. Enable the
   Google Calendar API on the same project; put the same id/secret in
   `server/.env` for token refresh.
2. **GitHub**: create an OAuth App (Settings → Developer settings) with the
   same callback URL, paste id/secret into the GitHub provider, enable it.
3. **URLs** (Authentication → URL Configuration): site URL
   `http://localhost:5174`, and add your production origin to the redirect
   allow-list when you deploy.

## Mapbox usage and free tier

- The browser uses a **scoped public token** (`pk.`, styles/tiles/fonts
  only) in `web/.env.local`.
- The **secret token** (`sk.`) never leaves `server/.env`; it powers
  server-side geocoding (during ingest) and traffic-aware ETAs through
  `/api/eta`.
- **Caching keeps you far under the free tier** (100k geocodes + 100k
  directions/mo): geocodes persist to the `place_lookups` table forever
  (venues don't move; misses are cached too, so a bad venue string is billed
  once); ETAs cache for 10 minutes (traffic-aware); the browser additionally
  memoizes per session. Map rendering bills by monthly active user, not per
  tile. Leave-by departure alerts reuse the same cached `/api/eta` path and
  only price events starting within the next three hours.
- Consider adding URL restrictions to the pk token (Mapbox dashboard →
  Tokens) once you have a production domain.

## Web discovery (scheduled searches)

Web discovery (Admin → Discover; `discover_events` over MCP;
`/api/ext/v1/discovery/*` over REST; watches from the chat) needs no keys:
search uses SearXNG when `SEARXNG_URL` is set (see **The optional stack**)
and falls back to keyless DuckDuckGo scraping, and both extraction and
verification use the event extraction runtime. Tuning lives in
`server/.env`:

- `DISCOVERY_MIN_CONFIDENCE` (default `0.7`): verifier confidence a
  candidate needs before it can be added; candidates corroborated by 2+
  independent pages clear `0.5`.
- `DISCOVERY_TICK_SECONDS` (default `300`): how often the scheduler checks
  whether a saved search is due. Each check is one cheap query; runs
  themselves are serialized and never overlap.
- `DISCOVERY_SCHEDULE=0`: disable the scheduler entirely (one-off runs from
  the admin UI / MCP / REST still work).

A run reads at most a handful of pages and makes one extraction plus one
verification LLM call per readable page, so a daily cadence is light even on
a laptop GPU. Watches, the searches a signed-in person owns, share the
scheduler and are capped at five per account.

## The optional stack

Two services add tracing and sturdier search. Neither is needed for the map
or the agent, and both are one flag on the root compose file:

```bash
docker compose --profile observability up -d   # Langfuse on http://localhost:3000
docker compose --profile search up -d          # SearXNG on http://localhost:8888
docker compose --profile observability --profile search down
```

- **Langfuse** is the vendored stack under `docker/observability/langfuse`
  (`README.md` there covers first sign-in, the seeding scripts and the alert
  bridge). Copy the project keys from its `.env` into `server/.env` as
  `LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY`, restart the API, and every
  chat turn becomes a trace. The compose override there enables Langfuse's
  code evaluators with an unsandboxed dispatcher; [SECURITY.md](../.github/SECURITY.md)
  says why that is only acceptable on localhost.
- **SearXNG** reads `docker/observability/searxng/settings.yml`, which turns on the
  JSON format the server needs and turns off the rate limiter for a private
  instance. Set `SEARXNG_URL=http://localhost:8888` in `server/.env`.

`npm run doctor` reports both when their settings are present.

## MCP for Claude Desktop / claude.ai (custom connector, OAuth)

The MCP endpoint speaks real OAuth 2.1, with Supabase Auth as the
authorization server, the same accounts that sign in on the web app. Adding
the connector is: paste the `/mcp` URL, a browser window opens, sign in with
Google/GitHub, approve. No key ever appears in the dialog or the URL. Under
the hood: the server answers unauthenticated requests with `401` +
`WWW-Authenticate: resource_metadata` (RFC 9728), Claude discovers Supabase's
authorization server from it (RFC 8414), registers itself via dynamic client
registration (RFC 7591), and runs the PKCE authorization-code flow through
the app's `/oauth/consent` page.

One-time Supabase dashboard setup (plus the URL config from the auth section
above):

1. **Authentication → OAuth Server**: enable the OAuth 2.1 server (beta),
   set **Authorization Path** to `/oauth/consent`, and enable **dynamic
   client registration** (that's what lets connectors register themselves;
   without it you'd pre-register each client by hand).
2. **Authentication → URL Configuration**: the Site URL must be the origin
   that serves the web app (`http://localhost:5174` in dev, your production
   origin when deployed); the consent page lives at Site URL +
   `/oauth/consent`. Add `<origin>/oauth/consent` to the redirect allow-list
   so mid-consent sign-in can land back there.

Then expose the endpoint (connectors dial in from Anthropic's side, so it
needs public HTTPS):

1. Expose the API server: `cloudflared tunnel --url http://localhost:8787`
   (or ngrok, or a reverse proxy on a deployed box).
2. Set `MCP_PUBLIC_URL=https://<your-tunnel-host>` in `server/.env` so
   Admin → Providers advertises the right endpoint, and restart.
3. In Claude Desktop or claude.ai: Settings → Connectors → **Add custom
   connector** → URL `https://<your-tunnel-host>/mcp`. Sign in and approve
   when the browser window opens.

Claude Code on the same machine skips the tunnel:
`claude mcp add --transport http grapevine http://localhost:8787/mcp`, then
`/mcp` inside Claude Code to run the same sign-in.

Once connected, Claude can search events, get details and ETAs, save to the
calendar, tune interests, fix rarities, run verified web discovery, and
manage scheduled searches. Writes act on the account that signed in.
Headless scripts (no browser) can still send `AGENT_API_KEY` as an
`X-Agent-Key` header; those writes act on `AGENT_USER_EMAIL`. `MCP_OPEN=1`
drops auth entirely for local tinkering; never set it on a reachable host.
Account → Claude in the app shows the same URL together with two prompts
worth scheduling in a Claude account.

## Health, logs and shutdown

- `GET /healthz` answers as soon as the process is up (503 once a shutdown
  has begun); `GET /readyz` answers 200 when the database and the
  checkpointer tables answer and 503 while they do not, with the reasons in
  the body; `GET /version` reports the release (`GRAPEVINE_RELEASE`) and the
  commit.
- Logs are JSON lines (pino) with a request id on every line and on the
  `X-Request-Id` response header; the agent's `done` frame carries the same
  id as `requestId`, so a chat turn can be found in the logs and in Langfuse
  from the browser. `LOG_LEVEL` sets the level.
- `SIGTERM` (or `SIGINT`) stops the schedulers, stops accepting connections,
  aborts in-flight chat streams with a notice so the tab can retry, flushes
  the telemetry queues, and exits within a time cap. `/healthz` answers 503
  during the drain, so a supervisor sees the handover.

## Running the production build locally

The API has no build step (tsx runs TypeScript directly); only the web app
compiles. Build it, start the API, then serve the bundle with Vite's preview
server:

```bash
npm run build                          # tsc -b && vite build -> web/dist
npm run start -w server                # api -> http://localhost:8787
npm run preview -w web -- --port 5174  # web -> http://localhost:5174
```

Preview inherits the dev proxy, so `/api` is forwarded to the API
automatically. The `--port 5174` flag matters: `http://localhost:5174` is the
origin on the Supabase Auth redirect allow-list, so sign-in breaks on
preview's default port (4173). Stop the dev server first, since it holds the
same port.
