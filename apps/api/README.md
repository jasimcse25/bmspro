# BMS Engineering Pro AI — API

FastAPI backend (Python 3.12, SQLAlchemy 2, Alembic, PostgreSQL 16).
Phase 1: organisations / projects / IO points CRUD scoped by the
`X-Organisation-Id` header, AI gateway skeleton, auth placeholder (501).

## Run locally

```bash
cd apps/api
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp ../../.env.example ../../.env   # then edit values
alembic upgrade head
uvicorn app.main:app --reload --port 8000
```

API docs: http://localhost:8000/docs — health: `GET /health`, `GET /api/v1/health`.

## Environment variables

| Variable | Default | Notes |
|---|---|---|
| `DATABASE_URL` | `sqlite:///./bmspro.db` | Postgres in Docker/prod, e.g. `postgresql+psycopg://bmspro:…@db:5432/bmspro` |
| `REDIS_URL` | `redis://localhost:6379/0` | |
| `CELERY_BROKER_URL` | `redis://localhost:6379/0` | |
| `SECRET_KEY` | `change-me-in-production` | Must be changed in production |
| `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` / `GOOGLE_API_KEY` | *(empty)* | Empty = provider reports `not_configured`, never calls the provider |
| `LOCAL_AI_BASE_URL` | *(empty)* | Self-hosted model endpoint (Enterprise Private Cloud) |
| `EDITION` | `saas` | `saas` \| `enterprise` |

## Tests

```bash
pytest            # SQLite in-memory, no Postgres needed
```

## Migrations

```bash
alembic upgrade head        # apply
alembic revision -m "..."   # new migration (autogenerate: --autogenerate)
```

## Notes

- Tenant isolation is enforced by the `X-Organisation-Id` header
  (UUID, required on `/api/v1/projects` and `/api/v1/io-points`).
- Authentication is **not implemented yet** — `/api/v1/auth/*` returns 501.
