# GrowOS — AI Customer Acquisition Intelligence Platform

GrowOS helps a business acquire more customers by improving **organic search visibility**, **AI search visibility**,
**brand presence** and **competitive positioning**. It continuously runs the loop
**Monitor → Analyze → Identify Opportunities → Recommend Actions → Measure Results**.

Local-first and on-prem ready: one `docker compose up`, your own API keys, no cloud backend.

## What is in the box

**Sign in.** On first start GrowOS creates an administrator from `ADMIN_EMAIL` / `ADMIN_PASSWORD` in `.env`. The admin
adds people under **Team** (email + temporary password), chooses which brands each person can see, and assigns
checklist items to them. Members only see the brands they belong to; viewers are read-only. `APP_AUTH_TOKEN` keeps
working for scripts and automation.

**Choose a brand.** The home page (`/`) lists your brands, or offers **Add brand** when empty. **Team** (`/team`) and
**Account** (`/account`) are available before entering a brand. Team assigns each person a separate Admin, Editor or Viewer
role for each brand; brand Admin manages that brand's members, while account administrators have access to all brands.
Selecting a brand opens `/brand/<brand-slug>/overview`. All brand pages keep that slug in their URL. The GrowOS logo and the
Home icon beside it both return to the brand list.
Upload an optional brand logo during creation or under **Settings → Brand**. PNG, JPG and WebP images up to 2 MB are
supported. Logos are resized for display, stored in the database and shown on the brand cards; remove a logo to return
to the brand initial.

**Start on the Growth Plan page.** It turns everything collected below into one checklist: *Business basics* (closed-loop
self-check, company email, logo, trust pages, directory listings, Google Business Profile), *Fix once* (website and content fixes, with the exact pages listed) and *Keep doing* (weekly article, video, community replies, backlink outreach, monthly
competitor review) — each with concrete suggestions taken from your own data: article topics from your Search Console
queries, video scripts, threads to join, sites AI assistants cite that you should be mentioned on. Fixed items disappear
automatically once the next audit confirms them; routines come back when they are due again.

**Growth initiatives** in the plan cover larger programs: a blog/topic hub, an expert-reviewed Q&A library,
and sitemap/internal-link discovery. Refresh the plan to seed them from the brand's available search topics and target
keywords. Each initiative includes phased steps, completion criteria and measurement guidance. Run the AI analyst
from **Run jobs** to personalize an open initiative; its refinements survive plan refreshes, and completed/skipped
initiatives stay closed. With sparse data, these are explicitly proposed pilots, not verified defects or promised gains.
The Q&A guidance follows [Google's AI search guidance](https://developers.google.com/search/docs/appearance/ai-features):
useful, accessible content and normal SEO practices, without promising AI citations from a particular format or markup.

| Module | What it does | Engines / sources |
|---|---|---|
| SEO Intelligence | Crawl + technical/SEO audit, page scores, broken links, redirects, duplicate metadata, historical snapshots and change detection; Lighthouse lab + CrUX field performance; first-party search performance | SiteOne Crawler (bundled), PageSpeed Insights (Lighthouse), Chrome UX Report API, Google Search Console API |
| AI Search Visibility (GEO) | Prompt collections by intent/topic/locale, repeated sampling per provider, brand/competitor mention extraction, positions, cited sources, grounded vs non-grounded, trends over runs | OpenAI (Responses API + web search), Google Gemini (+ Google Search grounding), Perplexity, any OpenAI-compatible API, OpenRouter |
| Brand & Competitor Intelligence | Brand/competitor mentions with sentiment, topics and customer-intent detection; competitor pricing/feature page change detection | Hacker News (Algolia API), Bluesky public API, RSS/Atom feeds, SSRF-safe page fetcher |
| Growth Opportunity Intelligence | Evidence-backed opportunities from all modules with a transparent score (impact × confidence × effort factor), status + history, an AI analyst with tool calling that can only cite real records | Rule engine + one central AI analysis service |
| Content studio | Writes the article, social post or short-video script for a checklist topic, grounded in your own search and competitor data. Returns captions (SRT), shot list, hashtags and metadata | Your configured AI provider including OpenRouter |
| Brand scorecard | Three 0–100 indices — Brand Influence 品牌影响力, Brand Competitiveness 品牌竞争力, Monetization Readiness 变现能力 — plus an annualised revenue model and indicative valuation range. Every component shows its raw value, source and formula; an index with less than half its data is withheld rather than guessed | All collected data |
| Autonomy | New brands seed daily/weekly schedules and crawl on first domain, so collection runs without anyone remembering to click. Weekly digest and failure alerts push to members (in-app always, email when SMTP is set) | APScheduler + SMTP |
| Team | Accounts, per-brand membership (owner/editor/viewer) and checklist assignment | — |
| Growth Plan | Add tasks, see which results GrowOS can verify automatically, and record results for manual tasks. Landing page analytics and CSV import are available in Overview. | Search Console, Google Analytics 4, CSV import |

Everything collected keeps its provenance: provider, model/version, locale, request config, timestamp, raw artifact on disk,
normalized record and measurement type (first-party / observed / lab / field / estimated).

## Quick start

Requirements: Docker Engine 24+ with Compose v2. Nothing else — the SiteOne crawler is bundled in the worker image.

```bash
cp .env.example .env
# generate secrets
sed -i "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$(openssl rand -hex 16)/" .env
sed -i "s/^APP_SECRET_KEY=.*/APP_SECRET_KEY=$(openssl rand -hex 32)/" .env
sed -i "s/^APP_AUTH_TOKEN=.*/APP_AUTH_TOKEN=$(openssl rand -hex 24)/" .env
# if you expose it through a tunnel, set the public URL (used for Google OAuth redirects)
# PUBLIC_BASE_URL=https://growos.example.com

docker compose up -d --build
```

Open <http://localhost:8888> (or your tunnel hostname) and sign in with the `APP_AUTH_TOKEN` value.
Only port **8888** is published (Caddy serves the UI and proxies `/api`). PostgreSQL and the API are internal.

### One-click "Connect with Google" (one-time setup)

Google only issues tokens to a registered OAuth client, so create one per deployment (about five minutes):

1. Google Cloud Console → *APIs & Services* → enable **Google Search Console API**, **Google Analytics Data API** and
   **Google Analytics Admin API**.
2. *OAuth consent screen* → add your Google account as a test user (or publish it for your Workspace).
3. *Credentials* → *Create OAuth client ID* → *Web application* → authorized redirect URI
   `<PUBLIC_BASE_URL>/api/integrations/google/oauth/callback` (for example `https://growos.example.com/api/integrations/google/oauth/callback`).
4. Put the client ID and secret into `.env` as `GOOGLE_OAUTH_CLIENT_ID` / `GOOGLE_OAUTH_CLIENT_SECRET`, then `docker compose up -d`.

Under **Connections**, choose **Connect** on **Google GA4 & Search Console** to authorize both read-only services in one sign-in. Select the Analytics property and Search Console site separately for each brand. Existing permissions continue to work, and Reconnect requests both scopes. To use a service account, grant its email access to the Google property, choose **Add**, and paste its service account key JSON.

### Bing Webmaster Tools OAuth

In Bing Webmaster Tools, open **Settings → API Access → OAuth Client**. Register GrowOS with the exact redirect URI shown on its Bing connection card, `<PUBLIC_BASE_URL>/api/integrations/bing/oauth/callback`.
Set `BING_OAUTH_CLIENT_ID` and `BING_OAUTH_CLIENT_SECRET` in `.env`, then run `docker compose up -d`.
Use **Connect New** for read-only OAuth access or **Add** for an API key. In the Bing column, choose a verified site. Each option shows its connection ID. Use Reload properties to refresh the cached list. GrowOS encrypts the OAuth tokens and refreshes access automatically. [Microsoft’s Bing Webmaster OAuth guide](https://learn.microsoft.com/en-us/bingwebmaster/oauth2)

### Cloudflare tunnel

Point the tunnel at `http://localhost:8888`. Keep `APP_AUTH_TOKEN` set (the UI/API require it) and consider Cloudflare Access
in front of the hostname. Set `PUBLIC_BASE_URL` to the public hostname so the Google OAuth redirect URI is correct.

### First run checklist

1. **Create a brand** (brand name, aliases, website). Hirelala/MockReal or any site — nothing is hardcoded.
2. **Integrations** → add the providers you own keys for:
   * OpenAI and/or Gemini (AI visibility + AI analyst). Tick *Use this connection for the AI analyst* on one of them.
   * Google Search Console and Google Analytics 4: click **Connect New** (one-time prerequisite: a Google OAuth
     client in `.env`, see below). GrowOS auto-fills the Search Console property and GA4 property for your websites when
     they can be matched. Choose the properties under **Connections** if needed.
   * Recommended: `GOOGLE_API_KEY` in `.env` for PageSpeed Insights / CrUX (the keyless PageSpeed quota is shared and frequently exhausted → HTTP 429). Optional: Perplexity, OpenRouter, RSS feeds.
   * Backlinks: connect **Apify → Semrush Backlinks**, paste an Apify API token (paid Apify plan), keep
     `worldwide`, 80 links, 60 domains and the $1/run cap initially. The token can instead be supplied once as
     `APIFY_API_TOKEN` in `.env`. Then use **SEO Performance → Backlinks → Sync backlinks**.
   * Bundled with no key: SiteOne crawler, PageSpeed Insights (no-key quota), Hacker News, Bluesky.
3. **SEO Intelligence** → *Run crawl & audit*, *Run Lighthouse*; set the Search Console property and *Sync Search Console*.
4. **AI Search Visibility** → add prompts (intent, topic, locale, samples per run) → *Run all active prompts*.
5. **Competitors** → add competitors (names, aliases, website, pricing URLs to watch) → *Check watched pages now*.
6. **Brand Intelligence** → *Collect mentions now*.
7. **Growth Plan** → open a task to see its result mode. The scheduler verifies supported fixes from collected evidence. Tasks with target pages or keywords can also show before-and-after metrics once their completion date is known. For manual tasks, mark the work done and record a result note. Use **Only mine** to see tasks assigned to you, or filter by category before exporting tasks as CSV.

   Open **Activity** to see when work was recorded, corrected, or undone, including work on deleted tasks. Under **Overview → Scorecard**, choose **Explain changes** on an index to compare a saved date with the previous snapshot. Component changes explain how the score moved. Related tasks and measurements on their targets can suggest which work helped, including when several tasks overlapped. Component comparisons begin once two snapshots contain component data.
8. **Overview** → open *Landing page analytics* to review or import website analytics.
9. **Settings** → add recurring schedules (Search Console daily, crawl weekly, AI visibility weekly, mentions daily).

## Verify the deployment

```bash
docker compose ps                                     # db, api, worker, web healthy; migrate exited 0
curl -s http://localhost:8888/api/health              # {"status":"ok"}
curl -s http://localhost:8888/api/meta                # auth_required: true when APP_AUTH_TOKEN is set
TOKEN=$(grep ^APP_AUTH_TOKEN .env | cut -d= -f2)
curl -s -H "X-Auth-Token: $TOKEN" http://localhost:8888/api/health/worker   # worker_seen_recently after the first job
curl -s -H "X-Auth-Token: $TOKEN" http://localhost:8888/api/integrations/providers | head -c 400
docker compose logs -f worker                         # structured JSON logs, no credentials
```

API docs (OpenAPI): <http://localhost:8888/api/docs> (send the token as `X-Auth-Token`).

### Run the tests

```bash
# backend unit tests (no database needed) — runs inside the built image
docker compose build migrate
docker run --rm -v "$PWD/backend:/app" -w /app \
  -e APP_SECRET_KEY=test-secret-key-0123456789abcdef0123456789abcdef \
  -e DATABASE_URL=postgresql+psycopg://x:y@localhost/z \
  growos-backend python -m pytest -q -p no:cacheprovider

# queue integration tests against the running database
docker compose exec -e RUN_DB_TESTS=1 api python -m pytest -q -p no:cacheprovider tests/test_queue_integration.py

# frontend type check / build
cd frontend && npm ci && npm run typecheck && npm run build

# Playwright smoke test against a running stack
cd frontend && npx playwright install chromium && E2E_TOKEN=$TOKEN npm run test:e2e
```

## Configuration

All runtime configuration is environment-based (see `.env.example`). Provider API keys are **not** environment variables:
they are entered in the UI, encrypted with a fresh AES-256-GCM key per write, and stored in PostgreSQL. ML-KEM-768 encapsulates each key for a recipient derived from `APP_SECRET_KEY`. The database migration re-encrypts previously stored Fernet credentials.
The API only ever returns masked previews. Rotating `APP_SECRET_KEY` invalidates stored credentials (re-enter them).

| Variable | Purpose |
|---|---|
| `APP_SECRET_KEY` | Master key for credential encryption (≥ 32 random chars) |
| `APP_AUTH_TOKEN` | Shared access token for UI/API (empty = no auth; only for isolated LAN use) |
| `PUBLIC_BASE_URL` | Public URL, used for the Google OAuth redirect URI `…/api/integrations/google/oauth/callback` (register it on the OAuth client) |
| `WEB_PORT` | Host port for the UI (default 8888) |
| `WORKER_CONCURRENCY` | Parallel jobs per worker container |
| `CRAWL_MAX_URLS_DEFAULT`, `CRAWL_USER_AGENT` | Crawler defaults |

## Operations

* **Backups / restore**: see [docs/BACKUP_RESTORE.md](docs/BACKUP_RESTORE.md).
* **Architecture, data model, adapters**: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
* **AI visibility measurement methodology and caveats**: [docs/METHODOLOGY.md](docs/METHODOLOGY.md).
* **Roadmap, phase status and known limitations**: [docs/ROADMAP.md](docs/ROADMAP.md).
* Migrations run automatically on start (`migrate` service). To create a new migration after changing models:
  `docker compose run --rm -v "$PWD/backend:/app" -u root migrate alembic revision --autogenerate -m "describe change"`.

## Security notes

* Outbound fetches of user-supplied URLs (crawl targets, feeds, watched pages) go through an SSRF guard: http/https only,
  DNS resolved up-front, every address must be public (no loopback/private/link-local/CGNAT/metadata/IPv4-mapped), the
  connection is pinned to the validated IP (DNS-rebinding safe), redirects are re-validated hop by hop, size/time capped.
* The SiteOne crawler only receives URLs that passed the same validation and is restricted to the target domain.
* No public ports except the UI; database credentials never leave the compose network; logs redact secrets.
* Rate limiting on mutating API calls; input validation via Pydantic.

## License notes

GrowOS bundles the [SiteOne Crawler](https://github.com/janreges/siteone-crawler) (MIT). Google, OpenAI, Perplexity, Bluesky
and Hacker News (Algolia) are accessed only through their official APIs with your own credentials and within their terms.
