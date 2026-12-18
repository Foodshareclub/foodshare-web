# FoodShare

[![CI/CD](https://github.com/Foodshareclub/foodshare-web/actions/workflows/web.yml/badge.svg)](https://github.com/Foodshareclub/foodshare-web/actions/workflows/web.yml)

A modern food sharing platform that connects people to reduce food waste by enabling users to share surplus food with their local community.

## Features

- **Product Listings** - Share and discover food items in your area
- **Interactive Map** - View food listings on a map powered by Leaflet/OpenStreetMap
- **Real-time Chat** - Message other users about food items
- **User Profiles** - Manage your profile and track your sharing activity
- **Admin Dashboard** - CRM and administrative tools for platform management
- **Multi-language Support** - 21 languages including RTL support (Arabic)
- **Dark/Light Theme** - Full theme support via next-themes
- **PWA Ready** - Progressive Web App with service worker support
- **Telegram Bot Integration** - Notifications and interactions via Telegram

## Tech Stack

### Frontend

- **Next.js 16** with App Router and Turbopack
- **React 19** with React Compiler
- **TypeScript 5**
- **Tailwind CSS 4**
- **Zustand** for client state (**React Query** deprecated — legacy admin/realtime only; new data fetching = Server Components + Server Actions)
- **Framer Motion** for animations
- **Radix UI** primitives with shadcn/ui components
- **Leaflet** for interactive maps

### Backend

- **Supabase** - Database, Authentication, Storage, Realtime
- **Supabase Edge Functions** (Deno) - Serverless functions
- **PostGIS** - Geospatial queries

### Infrastructure

- **Upstash** - Redis caching, Vector search, QStash queues
- **Self-hosted VPS** - Hosting and deployment (Podman/Quadlet + Cloudflare Tunnel)
- **Sentry** - Error tracking and performance monitoring
- **AWS SES / Brevo / Resend** - Email services
- **Twilio** - Phone verification
- **OpenAI** - AI features

## Prerequisites

- Bun 1.4.4 (primary runtime and package manager; pinned across local tooling, CI and images)
- Supabase CLI (for local development)
- Git

Node.js is not part of this toolchain. `bun run check:no-node` fails the build
if a Node tool creeps back into the scripts or the CI workflows.

The container runtime is Podman, not Docker: there is no Docker daemon on the
host, on the CI runner, or on a developer machine. `bun run check:no-docker`
fails the build if a Docker command or a Docker-named file appears in the
source.

## Getting Started

### 1. Clone the repository

```bash
git clone https://github.com/Foodshareclub/foodshare-web.git
cd foodshare-web
```

### 2. Install dependencies

```bash
bun install
```

### 3. Set up environment variables

```bash
cp .env.local.example .env.local
```

The committed sample passes every local gate as-is — no values are needed to
reach green (step 5). Fill in real values only before running the development
server against a Supabase project (step 4); see the [Environment
Variables](#environment-variables) section for details.

### 4. Start the development server

```bash
bun run dev
```

Open [http://localhost:3030](http://localhost:3030) to view the application.

> [!NOTE]
> This project uses `src/proxy.ts` and `src/instrumentation.ts` for core middleware and observability. The `proxy.ts` file handles routing, security, and session management.

### 5. Prove the gates green locally

The CI `validate` job runs these eight commands on every push and pull
request; together they are the full local gate battery:

```bash
bun run lint            # route typegen + TSRS type-check + RTL check
bun run format:check
bun run check:no-docker
bun run check:no-node
bun run check:bun-modules
bun run check:json
bun run test:ci         # bun:test suite with coverage
bun run test:order      # same suite in randomized order
```

All eight pass on a fresh clone with no env values set. Measured on
2026-12-18 at origin tip `197bbf6d`: clone 33 s, `bun install` 2 s (warm
package cache), gates ≈3 min total on a warm machine.

CI-only legs a fresh clone cannot reproduce locally: the gitleaks history
scan inside the `lint` leg, the `vendored` mirror gate (checks out
foodshare-backend with a cross-repo token), and the `build`,
`lighthouse-budget` and `e2e` lanes.

## Scripts

| Command                     | Description                             |
| --------------------------- | --------------------------------------- |
| `bun run dev`               | Start development server with Turbopack |
| `bun run build`             | Build for production                    |
| `bun run build:analyze`     | Build with bundle analyzer              |
| `bun run start`             | Start production server                 |
| `bun run lint:fix`          | Format source with Bun (legacy alias)   |
| `bun run type-check`        | TypeScript type checking (`bun check`)  |
| `bun run test:ci`           | Run all tests with bun:test (CI)        |
| `bun run e2e`               | Run the Playwright end-to-end suite     |
| `bun run test:build`        | Run type-check + lint + build           |
| `bun run translations:sync` | Sync translations to Supabase           |
| `bun run clean`             | Clean build artifacts and cache         |

## Project Structure

```
foodshare-web/
├── public/                 # Static assets
│   ├── images/            # Image assets
│   ├── telegram-webapp/   # Telegram Mini App files
│   └── sw.js              # Service worker
├── src/
│   ├── proxy.ts           # Next.js 16 Proxy (Core Routing)
│   ├── instrumentation.ts # Observability & Early Init
│   ├── api/               # API client functions
│   ├── app/               # Next.js App Router pages
│   │   ├── admin/         # Admin dashboard
│   │   ├── auth/          # Authentication pages
│   │   ├── map/           # Map view
│   │   ├── food/          # Food category
│   │   ├── thing/         # Things category (singular)
│   │   ├── volunteer/     # Volunteer category (singular)
│   │   ├── organisation/  # Organisations category (singular)
│   │   ├── profile/       # User profile
│   │   └── settings/      # User settings
│   ├── components/        # React components
│   │   ├── ui/            # Base UI components (shadcn)
│   │   ├── leaflet/       # Map components
│   │   └── ...            # Feature components
│   ├── hooks/             # Custom React hooks
│   ├── lib/               # Utilities and configurations
│   ├── store/             # Zustand stores
│   ├── types/             # TypeScript type definitions
│   └── utils/             # Helper functions
├── messages/              # Translation files (21 languages)
├── supabase/              # Vendored copy — canonical source lives in foodshare-backend/supabase; re-sync after backend schema/function changes
└── docs/                  # Documentation
```

## Environment Variables

Copy `.env.local.example` to `.env.local` and configure:

### Required

| Variable                        | Description                             |
| ------------------------------- | --------------------------------------- |
| `NEXT_PUBLIC_SUPABASE_URL`      | Supabase project URL                    |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase anonymous key                  |
| `SUPABASE_SERVICE_ROLE_KEY`     | Supabase service role key (server-side) |

These three are needed to run the app against a Supabase project. The local
gate battery (Getting Started step 5) passes without any of them — the
committed `.env.local.example` sample as-is is enough for green gates.

### Optional Services

| Variable                 | Description               |
| ------------------------ | ------------------------- |
| `NEXT_PUBLIC_SENTRY_DSN` | Sentry error tracking DSN |
| `KV_REST_API_URL`        | Upstash Redis URL         |
| `KV_REST_API_TOKEN`      | Upstash Redis token       |
| `BREVO_API_KEY`          | Brevo email API key       |
| `TWILIO_ACCOUNT_SID`     | Twilio account SID        |
| `AWS_ACCESS_KEY_ID`      | AWS credentials for SES   |
| `NEXT_PUBLIC_APP_URL`    | Public app URL            |

See `.env.local.example` for the complete list with documentation.

## Internationalization

FoodShare supports 21 languages using [next-intl](https://next-intl-docs.vercel.app/):

- English (en) - Source
- Czech (cs), German (de), Spanish (es), French (fr), Portuguese (pt), Russian (ru), Ukrainian (uk)
- Chinese (zh), Hindi (hi), Arabic (ar) - RTL
- Italian (it), Polish (pl), Dutch (nl)
- Japanese (ja), Korean (ko), Turkish (tr)
- Indonesian (id), Thai (th), Swedish (sv), Vietnamese (vi)

Translation files are located in `messages/{locale}.json`.

### Syncing translations

```bash
bun run translations:sync
```

## Supabase Edge Functions

All Edge Functions are maintained in the `foodshare-backend` repository. Locally, `supabase/` is a vendored copy — canonical source lives in `foodshare-backend/supabase`; re-sync after backend schema/function changes.

| Category | Functions                                                             |
| -------- | --------------------------------------------------------------------- |
| Core API | `api-v1-admin`, `api-v1-auth`, `api-v1-products`, `api-v1-chat`, etc. |
| Comms    | `api-v1-notifications`, `api-v1-email`                                |
| Bots     | `telegram-bot-foodshare`, `whatsapp-bot-foodshare`                    |

**Total: 28 functions (25 REST api-v1-\* + 2 bots + main router).** See `foodshare-backend/README.md` for the full list and deployment guides.

## Deployment

The application is fully self-hosted on a VPS using Podman and Quadlet.

### VPS Deployment (CI/CD)

The application is deployed automatically via GitHub Actions. The pipeline:

1.  **Builds** the container image locally on the runner.
2.  **Pushes** the image to **GitHub Container Registry (GHCR)**.
3.  **Deploys** by pulling the new image on the VPS, ensuring no heavy build processing occurs on production.

### Emergency Diagnostics (Manual)

> [!CAUTION]
> Manual deployment is discouraged. Use only if CI/CD is down. Standard deployment is triggered by pushing to `main`.

```bash
# Emergency refresh (latest tags from GHCR)
sudo systemctl --user restart foodshare-web
```

### Image Build

The `Containerfile` uses a multi-stage build to create a small production image. Build-time environment variables (like `NEXT_PUBLIC_SUPABASE_URL`) must be passed as `--build-arg` if they are not in the `.env` file at build time.

```bash
podman build --build-arg NEXT_PUBLIC_SUPABASE_URL=https://api.foodshare.club -t foodshare-web .
```

### Local Manual Build

```bash
bun run build
bun run start
```

## Documentation

Detailed documentation is available in the `/docs` directory:

- `docs/01-getting-started/` - Setup guides
- `docs/02-development/` - Development workflows
- `docs/03-features/` - Feature documentation
- `docs/04-deployment/` - Deployment guides
- `docs/05-reference/` - API and technical reference
- `docs/SENTRY_INTEGRATION.md` - Error tracking and monitoring setup

## Security

- HTTPS enforced with HSTS
- CSP headers configured
- XSS protection enabled
- CSRF protection via Supabase Auth
- Row Level Security (RLS) on all tables

## Secret Management

We follow a **Vault-First** parity model with Supabase Cloud:

1. **Supabase Vault (Single Source of Truth)**: Used for all runtime web secrets (e.g., `GOTRUE_EXTERNAL_*`, `NEXT_PUBLIC_OAUTH_*`, `SITE_DOMAIN`).
2. **Dynamic Injection:** The CI/CD pipeline pulls configuration directly from the Vault on the VPS during the deploy step, ensuring web secrets match the backend's environment.
3. **Management:** Secrets are managed via the `foodshare-backend/scripts/deploy.sh` script on the VPS. Use the `set-secret` and `new-secret-migration` commands there.

> [!IMPORTANT]
> Never store plain-text secrets in the repository or manage individual runtime keys in GitHub Actions. Use the Vault-first synchronization logic on the VPS.

## Contributing

1. Fork the repository
2. Create a feature branch (`git checkout -b feature/amazing-feature`)
3. Commit your changes (`git commit -m 'Add amazing feature'`)
4. Push to the branch (`git push origin feature/amazing-feature`)
5. Open a Pull Request

## License

This project is proprietary software. All rights reserved.

## VPS Access (Debugging Only)

To access the self-hosted web VPS:

```bash
autossh -M 0 -o ServerAliveInterval=600 -o ServerAliveCountMax=600 -o ConnectTimeout=10 -o ConnectionAttempts=60 -i ~/.ssh/foodshare_id_ed25519 organic@${VPS_HOST:-frontendvps.foodshare.club}
```

### TypeScript tooling

Use TSRS for project type checks and Bun for execution and formatting.
The direct `typescript` package remains a Next.js compatibility dependency:
Next.js route-type generation and framework setup resolve `typescript/package.json`
and its compiler CLI. Removing it triggers dependency installation or a setup
failure; TSRS is not a drop-in replacement for that package-resolution contract.
DOMPurify supplies its own types; do not restore the deprecated
`@types/dompurify` stub. Oxlint and Biome are retired.
