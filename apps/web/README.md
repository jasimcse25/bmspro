# BMS Engineering Pro AI — Web frontend

Next.js 15 (App Router) + React 19 + TypeScript (strict) + Tailwind CSS 3.4.
UI primitives follow shadcn/ui conventions (hand-written, with `clsx` /
`tailwind-merge` / `class-variance-authority`). Data fetching uses TanStack
Query 5; the project IO table uses TanStack Table 8; API payloads are validated
with Zod 3.

> **Demo UI:** authentication is **not implemented yet** — the login page is a
> UI preview only and sends nothing anywhere. Dashboard, project and IO data
> are clearly labelled **DEMO DATA** (fictional fixtures in `lib/demo-data.ts`).
> The AI page shows all providers as **Not configured** and makes no AI calls.

## Run

```bash
npm install
npm run dev        # http://localhost:3000
```

## Environment

| Variable | Default | Purpose |
| --- | --- | --- |
| `NEXT_PUBLIC_API_URL` | `http://localhost:8000` | Backend API base URL |

Copy to `.env.local` to override, e.g.:

```bash
NEXT_PUBLIC_API_URL=http://localhost:8000
```

## Scripts

| Script | What it does |
| --- | --- |
| `npm run dev` | Development server on :3000 |
| `npm run build` | Production build |
| `npm start` | Serve the production build on :3000 |
| `npm run lint` | ESLint (Next.js flat config) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | Vitest (unit tests in `lib/__tests__/`) |

## Pages

- `/` — landing / marketing: hero, SaaS vs Enterprise Private Cloud, features
  (HVAC / BACnet / Modbus / FAT / SAT / SDS-SOO), stack, Phase 0 status
- `/login` — UI only, labelled "Demo UI — authentication not implemented yet"
- `/dashboard` — demo overview + live API health check (honest failure state)
- `/projects` — demo projects; `/projects/[id]` — detail + sortable/filterable IO table
- `/io-list` — all demo IO points (AI / DI / AO / DO, BACnet / Modbus)
- `/documents` — demo SDS / SOO / FAT / SAT listing
- `/ai` — gateway status: OpenAI / Anthropic / Gemini / Local all "Not configured"
- `/settings` — organisation settings UI (not persisted in this build)

## API client

`lib/api.ts` — typed client with Zod schemas, `X-Organisation-Id` header
support, and honest errors (`ApiError` on non-2xx, network failure or schema
mismatch — never silent fallback data):

- `getHealth()` — `GET /api/v1/health`
- `getRootHealth()` — `GET /health`
- `getOrganisations()` — `GET /api/v1/organisations`
- `getProjects(organisationId)` — `GET /api/v1/projects`
- `getIoPoints(organisationId, projectId)` — `GET /api/v1/projects/:id/io-points`
- `getAiHealth()` — `GET /api/v1/ai/health`

No secrets or real credentials are stored in this app.
