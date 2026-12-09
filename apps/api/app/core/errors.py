"""Error envelope (API_SPECIFICATION §4) and audit helper.

Every error response has the fixed shape
{"error": {"code": ..., "message": ..., "details": ...}}.
FastAPI's default 422 for request validation is remapped to 400
`validation_error` — a deliberate contract choice from the spec.
"""
from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

_CODE_BY_STATUS = {
    400: "validation_error",
    401: "unauthenticated",
    403: "forbidden",
    404: "not_found",
    409: "conflict",
    413: "file_too_large",
    415: "unsupported_media_type",
    429: "rate_limited",
    500: "internal_error",
}


def envelope(code: str, message: str, details: dict | None = None) -> dict:
    body: dict = {"error": {"code": code, "message": message}}
    if details is not None:
        body["error"]["details"] = details
    return body


def install_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(HTTPException)
    async def _http_handler(_request: Request, exc: HTTPException):
        code = _CODE_BY_STATUS.get(exc.status_code, "internal_error")
        # Preserve a more specific code when the handler set one via detail
        # dicts is not used; detail is always the human message here.
        details = exc.detail if isinstance(exc.detail, dict) else None
        message = exc.detail if isinstance(exc.detail, str) else code
        return JSONResponse(status_code=exc.status_code, content=envelope(code, message, details))

    @app.exception_handler(RequestValidationError)
    async def _validation_handler(_request: Request, exc: RequestValidationError):
        fields: dict[str, list[str]] = {}
        for err in exc.errors():
            loc = ".".join(str(p) for p in err.get("loc", []) if p != "body")
            fields.setdefault(loc or "body", []).append(err.get("msg", "invalid value"))
        return JSONResponse(
            status_code=400,
            content=envelope("validation_error", "Request validation failed.", {"fields": fields}),
        )

    @app.exception_handler(Exception)
    async def _unhandled_handler(_request: Request, _exc: Exception):
        return JSONResponse(
            status_code=500,
            content=envelope("internal_error", "An unexpected error occurred."),
        )
