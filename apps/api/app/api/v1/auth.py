"""Phase 1 placeholder: authentication is NOT implemented yet.

These routes exist so the frontend / API contract is visible, but they
honestly return 501 instead of pretending to authenticate anyone.
"""
from fastapi import APIRouter

router = APIRouter(prefix="/auth", tags=["auth"])

_MSG = "Authentication not implemented yet — Phase 1"


@router.post("/register", status_code=501)
def register():
    return {"detail": _MSG}


@router.post("/login", status_code=501)
def login():
    return {"detail": _MSG}


@router.post("/refresh", status_code=501)
def refresh():
    return {"detail": _MSG}
