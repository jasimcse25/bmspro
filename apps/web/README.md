# BMS Engineering Pro AI — Web frontend

Next.js 15 (App Router) + React 19 + TypeScript (strict) + Tailwind CSS 3.4.
UI primitives follow shadcn/ui conventions (hand-written, with `clsx` /
`tailwind-merge` / `class-variance-authority`). Data fetching uses TanStack
Query 5; the project IO table uses TanStack Table 8; API payloads are validated
with Zod 3.

> **Phase 1 — real authentication is live.** `/login` calls
> `POST /api/v1/auth/login` (and registers via `/auth/register`), the auth
> context (`lib/auth.tsx`) holds the current user from `GET /api/v1/auth/me`,
> and `/dashboard`, `/projects`, `/documents`, `/io-list`, `/ai` and
> `/settings` redirect to `/login` when unauthenticated. Dashboard, project
> and IO data come from the live API when signed in; clearly-labelled
> **DEMO DATA** (fictional fixtures in `lib/demo-data.ts`) is shown only as
> a fallback when the API is unreachable. The documents page is still demo
> data — the documents API lands in Phase 2.
>
> **Token storage (honest limitation):** access + refresh tokens are kept
> in `localStorage` (`lib/tokens.ts`). That is NOT an httpOnly cookie and
> contradicts `TENANT_SECURITY_DESIGN.md` §5.2's preference; it is a
> recorded Phase 1 deviation with Phase 2 hardening (httpOnly-cookie proxy)
> noted in `IMPLEMENTATION_STATUS.md`. Do not claim otherwise.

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
| `npm run test:e2e` | Playwright smoke tests (`e2e/smoke.spec.ts`, no backend needed) |
| `npm run test:e2e:live` | Playwright live register → dashboard flow (`E2E_LIVE_API=1`, needs a running backend with a fresh DB — see `e2e/auth.spec.ts`) |

## Pages

- `/` — landing / marketing: hero, SaaS vs Enterprise Private Cloud, features
  (HVAC / BACnet / Modbus / FAT / SAT / SDS-SOO), stack, Phase 1 status
- `/login` — real sign-in + registration against the API, with real error messages
- `/dashboard` — live overview when signed in (projects + IO points in the active organisation), demo fallback when the API is unreachable + live API health check
- `/projects` — live projects + create-project form (owner/admin/engineer); `/projects/[id]` — detail + sortable/filterable IO table (live or demo fallback)
- `/io-list` — live IO points for the active organisation (demo fallback when unreachable)
- `/documents` — demo SDS / SOO / FAT / SAT listing (documents API is Phase 2)
- `/ai` — gateway status: OpenAI / Anthropic / Gemini / Local all "Not configured"
- `/settings` — live organisation settings + member list, invites and role changes from the API (owner/admin manage members; invites are recorded only — no email is sent in Phase 1)

## API client

`lib/api.ts` — typed client with Zod schemas, Bearer token auth (with one
refresh-token rotation retry on 401), `X-Organisation-Id` as an organisation
*selection* header only (never authentication), and honest errors (`ApiError`
on non-2xx, network failure or schema mismatch — never silent fallback data):

- `login()` / `register()` — `POST /api/v1/auth/login|register` (stores tokens)
- `logout()` — `POST /api/v1/auth/logout`
- `getMe()` — `GET /api/v1/auth/me`
- `switchOrganisation()` — `POST /api/v1/auth/switch-organisation`
- `getHealth()` — `GET /api/v1/health`
- `getRootHealth()` — `GET /health`
- `getOrganisations()` / `createOrganisation()` / `updateOrganisation()` — organisations
- `listMemberships()` / `inviteMember()` / `changeMemberRole()` / `removeMember()` / `listInvitations()` — memberships
- `getProjects()` / `createProject()` / `getProject()` — `GET|POST /api/v1/projects`
- `getIoPoints()` / `getIoPointsForProject()` — `GET /api/v1/io-points` and `/api/v1/projects/:id/io-points`
- `getAiHealth()` — `GET /api/v1/ai/health`

Note: list endpoints return bare JSON arrays in Phase 1, not the pagination
envelope in `API_SPECIFICATION.md` §3 — a recorded deviation, see
`IMPLEMENTATION_STATUS.md`.

No secrets or real credentials are stored in this app.
