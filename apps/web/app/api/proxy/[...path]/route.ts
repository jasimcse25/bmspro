import { NextRequest, NextResponse } from "next/server";

/**
 * API proxy (Phase 2) — the httpOnly-cookie token store.
 *
 * The browser never talks to FastAPI directly and never holds a token:
 * every `/api/proxy/...` request is forwarded server-side to the backend
 * (`${API_BASE}/api/v1/...` — the path after `/api/proxy` is the backend
 * path, e.g. `/api/proxy/api/v1/auth/login` → `<API_BASE>/api/v1/auth/login`).
 * The proxy attaches the access token from an httpOnly cookie as a Bearer
 * header, so the backend still sees the Bearer auth it expects.
 *
 * Auth token endpoints (`auth/login`, `auth/register`,
 * `auth/switch-organisation`, `auth/refresh`) return `access_token` /
 * `refresh_token` from FastAPI. The proxy stores both as httpOnly cookies
 * (Secure in production, SameSite=Lax, Path=/) and strips the token fields
 * from the JSON it returns to the browser — token material never reaches
 * JavaScript or localStorage. `auth/logout` reads the refresh token from
 * its cookie, forwards it for server-side revocation, then clears both
 * cookies.
 *
 * Cookie lifetimes match the backend: access 15 minutes, refresh 7 days
 * (`app/core/config.py`: access_token_expire_minutes=15,
 * refresh_token_expire_days=7).
 *
 * Non-JSON responses (document downloads, CSV template/export) are passed
 * through as streams with their Content-Type / Content-Disposition, so a
 * plain `<a href="/api/proxy/api/v1/documents/:id/download">` works — the
 * browser sends the httpOnly cookies with the navigation.
 *
 * Errors are honest: if FastAPI is unreachable the proxy answers 502 with
 * the `api_unreachable` envelope (the login page surfaces "Could not reach
 * the API"); upstream status, error envelope and Retry-After are forwarded
 * unchanged otherwise.
 *
 * Backend base URL: `API_BASE_URL` (server-side) or `NEXT_PUBLIC_API_URL`,
 * default `http://localhost:8000`. In production the proxy must point at
 * the real API origin — the browser never needs to know it.
 */

const API_BASE_URL: string =
  process.env.API_BASE_URL ??
  process.env.NEXT_PUBLIC_API_URL ??
  "http://localhost:8000";

const ACCESS_COOKIE = "bmspro_access";
const REFRESH_COOKIE = "bmspro_refresh";
const ACCESS_MAX_AGE = 15 * 60; // 15 minutes, matches the backend
const REFRESH_MAX_AGE = 7 * 24 * 60 * 60; // 7 days, matches the backend

/** Backend paths (after /api/proxy) whose responses carry fresh tokens. */
const TOKEN_ENDPOINTS = new Set([
  "api/v1/auth/login",
  "api/v1/auth/register",
  "api/v1/auth/switch-organisation",
  "api/v1/auth/refresh",
]);

const LOGOUT_PATH = "api/v1/auth/logout";

function cookieOptions(maxAge: number) {
  return {
    httpOnly: true,
    maxAge,
    path: "/",
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
  };
}

function unreachableResponse(): NextResponse {
  return NextResponse.json(
    {
      error: {
        code: "api_unreachable",
        message: `Could not reach the API at ${API_BASE_URL}. Is the backend running?`,
      },
    },
    { status: 502 },
  );
}

async function handleProxy(req: NextRequest, params: Promise<{ path: string[] }>) {
  const { path } = await params;
  const targetPath = path.join("/");
  const target = `${API_BASE_URL.replace(/\/+$/, "")}/${targetPath}${req.nextUrl.search}`;

  const accessToken = req.cookies.get(ACCESS_COOKIE)?.value ?? null;
  const refreshToken = req.cookies.get(REFRESH_COOKIE)?.value ?? null;

  const headers = new Headers();
  const contentType = req.headers.get("content-type");
  if (contentType) headers.set("content-type", contentType);
  const accept = req.headers.get("accept");
  if (accept) headers.set("accept", accept);
  const orgSelection = req.headers.get("x-organisation-id");
  if (orgSelection) headers.set("x-organisation-id", orgSelection);
  if (accessToken) headers.set("authorization", `Bearer ${accessToken}`);

  let body: BodyInit | undefined;
  if (req.method !== "GET" && req.method !== "HEAD") {
    if (targetPath === LOGOUT_PATH) {
      // The browser sends no body; the refresh token comes from its cookie.
      headers.set("content-type", "application/json");
      body = JSON.stringify({ refresh_token: refreshToken ?? null });
    } else {
      // Forward the raw body (JSON or multipart) unchanged.
      body = await req.arrayBuffer();
    }
  }

  let upstream: Response;
  try {
    upstream = await fetch(target, {
      body,
      cache: "no-store",
      headers,
      method: req.method,
    });
  } catch {
    return unreachableResponse();
  }

  const retryAfter = upstream.headers.get("retry-after");
  const passthroughHeaders: Record<string, string> = {};
  if (retryAfter) passthroughHeaders["retry-after"] = retryAfter;

  // Logout: clear both cookies regardless of the upstream result
  // (revocation is best-effort; a stale cookie must never survive it).
  if (targetPath === LOGOUT_PATH) {
    const res = NextResponse.json({}, { status: 200 });
    res.cookies.set(ACCESS_COOKIE, "", { ...cookieOptions(0), maxAge: 0 });
    res.cookies.set(REFRESH_COOKIE, "", { ...cookieOptions(0), maxAge: 0 });
    return res;
  }

  const upstreamContentType = upstream.headers.get("content-type") ?? "";
  if (!upstreamContentType.includes("application/json")) {
    // Binary / CSV stream (document download, IO template/export):
    // pass the body and its download headers through untouched.
    const resHeaders = new Headers(passthroughHeaders);
    resHeaders.set("content-type", upstreamContentType || "application/octet-stream");
    const disposition = upstream.headers.get("content-disposition");
    if (disposition) resHeaders.set("content-disposition", disposition);
    return new NextResponse(upstream.body, { headers: resHeaders, status: upstream.status });
  }

  const json: unknown = await upstream.json().catch(() => null);

  if (TOKEN_ENDPOINTS.has(targetPath) && upstream.ok && json && typeof json === "object") {
    const data = json as Record<string, unknown>;
    const access = typeof data.access_token === "string" ? data.access_token : null;
    const refresh = typeof data.refresh_token === "string" ? data.refresh_token : null;
    if (access && refresh) {
      // Strip token material from the response the browser sees.
      const { access_token: _access, refresh_token: _refresh, ...session } = data;
      void _access;
      void _refresh;
      const res = NextResponse.json(session, { headers: passthroughHeaders, status: upstream.status });
      res.cookies.set(ACCESS_COOKIE, access, cookieOptions(ACCESS_MAX_AGE));
      res.cookies.set(REFRESH_COOKIE, refresh, cookieOptions(REFRESH_MAX_AGE));
      return res;
    }
  }

  if (json === null) {
    return new NextResponse(null, { headers: passthroughHeaders, status: upstream.status });
  }
  return NextResponse.json(json, { headers: passthroughHeaders, status: upstream.status });
}

export async function GET(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  return handleProxy(req, ctx.params);
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  return handleProxy(req, ctx.params);
}

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  return handleProxy(req, ctx.params);
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  return handleProxy(req, ctx.params);
}
