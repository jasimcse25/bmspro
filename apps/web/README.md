# BMS Engineering Pro AI — Web frontend

Next.js 15 (App Router) + React 19 + TypeScript (strict) + Tailwind CSS 3.4.
UI primitives follow shadcn/ui conventions (hand-written, with `clsx` /
`tailwind-merge` / `class-variance-authority`). Data fetching uses TanStack
Query 5; the project IO table uses TanStack Table 8; API payloads are validated
with Zod 3.

> **Phase 2 — real dashboard, documents and IO are live.** `/dashboard`
> shows real counts from `GET /api/v1/dashboard/summary` plus recent
> activity; `/projects/:id` manages buildings, systems, equipment and
> controllers against the real API; `/documents` uploads/downloads/revises
> real documents (SHA-256 duplicate detection); `/io-list` shows the real
> paginated IO table with CSV import/export/validation (CSV only — XLSX is
> not implemented). All lists use the pagination envelope
> (`{items, page, page_size, total_items, total_pages}`) with prev/next
> and page-size controls. No page renders demo data any more: when the API
> cannot be reached, pages show an honest error instead.
>
> **Token storage:** access + refresh tokens live in httpOnly cookies
> (`bmspro_access` / `bmspro_refresh`) set by the Next.js API proxy
> (`app/api/proxy/[...path]/route.ts`), which forwards them to FastAPI as
> `Bearer` headers. The browser never holds a token and nothing is kept in
> `localStorage` (`lib/tokens.ts` was deleted in Phase 2). Do not claim
> otherwise.

## Run

```bash
npm install
npm run dev        # http://localhost:3000
```

## Environment

| Variable | Default | Purpose |
| --- | --- | --- |
| `NEXT_PUBLIC_API_URL` | `http://localhost:8000` | Backend API base URL (used by the server-side proxy; the browser never calls it directly) |
| `API_BASE_URL` | (falls back to `NEXT_PUBLIC_API_URL`) | Backend API base URL for the proxy only; set this in production instead of the public variable |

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
| `npm run test:e2e:live` | Playwright live flows (`E2E_LIVE_API=1`, needs a running backend with a fresh DB — `e2e/auth.spec.ts` register → dashboard, `e2e/phase2.spec.ts` project + entities + document + IO import → dashboard counts) |

## Pages

- `/` — landing / marketing: hero, SaaS vs Enterprise Private Cloud, features
  (HVAC / BACnet / Modbus / FAT / SAT / SDS-SOO), stack, Phase 2 status
- `/login` — real sign-in + registration against the API through the proxy, with real error messages (429 gets a friendly "too many attempts" message)
- `/dashboard` — real counts from `GET /api/v1/dashboard/summary` + recent activity + live API health check; honest error when the API is unreachable
- `/projects` — live paginated projects + create-project form (owner/admin/engineer); `/projects/[id]` — detail + buildings/systems/equipment/controllers CRUD + paginated sortable/filterable IO table
- `/io-list` — live paginated IO points for the active organisation + CSV import/export/validation (CSV only)
- `/documents` — real document upload/list/download/revisions with duplicate detection; `/documents/[id]` — revision list, per-revision download, new revision, edit, delete
- `/ai` — gateway status: OpenAI / Anthropic / Gemini / Local all "Not configured"
- `/settings` — live organisation settings + member list, invites and role changes from the API (owner/admin manage members; invites are recorded only — no email is sent)

## API client

`lib/api.ts` — typed client with Zod schemas. The browser calls the Next.js
proxy (`/api/proxy/...`), never FastAPI directly: the proxy attaches the
httpOnly-cookie access token as a `Bearer` header server-side (with one
refresh-token rotation retry on 401), `X-Organisation-Id` is an organisation
*selection* header only (never authentication), and errors are honest
(`ApiError` on non-2xx, network failure or schema mismatch — never silent
fallback data). All lists return the pagination envelope
(`{items, page, page_size, total_items, total_pages}`):

- `login()` / `register()` — `POST /api/v1/auth/login|register` via the proxy (tokens become httpOnly cookies; the returned session has no token fields)
- `logout()` — `POST /api/v1/auth/logout` (proxy clears the cookies)
- `getMe()` — `GET /api/v1/auth/me`
- `switchOrganisation()` — `POST /api/v1/auth/switch-organisation`
- `getHealth()` — `GET /api/v1/health`
- `getRootHealth()` — `GET /health`
- `getDashboardSummary()` — `GET /api/v1/dashboard/summary`
- `getOrganisations()` / `createOrganisation()` / `updateOrganisation()` — organisations
- `listMemberships()` / `inviteMember()` / `changeMemberRole()` / `removeMember()` / `listInvitations()` — memberships
- `getProjects()` / `createProject()` / `getProject()` — `GET|POST /api/v1/projects`
- `listBuildings()` / `createBuilding()` / `updateBuilding()` / `deleteBuilding()` (and the same for systems, equipment, controllers) — `/api/v1/projects/:id/...` collections with flat item routes
- `listDocuments()` / `getDocument()` / `uploadDocument()` / `uploadRevision()` / `updateDocument()` / `deleteDocument()` — documents (multipart upload, 25 MB, MIME allowlist; 409 `duplicate_document` carries `details.existing_document_id`)
- `getIoPoints()` / `getIoPointsForProject()` / `createIoPoint()` — `GET /api/v1/io-points` and `/api/v1/projects/:id/io-points`
- `importIoPoints()` / `exportIoPoints()` / `validateIoPoints()` / `getIoTemplateUrl()` — IO CSV import (CSV only), export and JSON validation
- `getAiHealth()` — `GET /api/v1/ai/health`

No secrets or real credentials are stored in this app.
