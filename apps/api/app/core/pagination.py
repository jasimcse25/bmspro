"""Pagination envelope (API_SPECIFICATION §3, Phase 2).

Phase 2 change (breaking, deferred from Phase 1): ALL list endpoints
return the envelope {items, page, page_size, total_items, total_pages}
instead of a bare JSON array. Defaults: page=1, page_size=20, max 100.
Invalid values (page < 1, page_size < 1 or > 100) are rejected with
400 validation_error via FastAPI Query validation, remapped by the
error handlers in app/core/errors.py. A page_size above 100 is an error
in Phase 2 (Phase 0/1 text said "clamped to 100" — that is superseded).
"""
from math import ceil
from typing import Generic, TypeVar

from fastapi import Query
from pydantic import BaseModel, ConfigDict

T = TypeVar("T")


class Page(BaseModel, Generic[T]):
    model_config = ConfigDict(from_attributes=True)
    items: list[T]
    page: int
    page_size: int
    total_items: int
    total_pages: int


def pagination_params(
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
) -> tuple[int, int]:
    return page, page_size


def paginate(query, page: int, page_size: int) -> dict:
    """Paginate a SQLAlchemy query; returns the envelope dict."""
    total = query.count()
    items = query.offset((page - 1) * page_size).limit(page_size).all()
    return {
        "items": items,
        "page": page,
        "page_size": page_size,
        "total_items": total,
        "total_pages": ceil(total / page_size) if total else 0,
    }


def paginate_list(rows: list, page: int, page_size: int) -> dict:
    """Paginate an already-materialised list (e.g. organisation lists)."""
    total = len(rows)
    start = (page - 1) * page_size
    return {
        "items": rows[start : start + page_size],
        "page": page,
        "page_size": page_size,
        "total_items": total,
        "total_pages": ceil(total / page_size) if total else 0,
    }
