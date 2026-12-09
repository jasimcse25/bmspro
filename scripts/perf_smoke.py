"""Performance smoke check (Phase 6).

Makes N sequential API calls against a RUNNING local API and records
p50/p95 latency for the biggest list endpoints + a pagination sanity
check. These are LOCAL SMOKE NUMBERS on a dev VM, never production
benchmarks — do not quote them as capacity or SLA figures.

Usage (API must already be running, e.g. the live smoke server):
  python scripts/perf_smoke.py --base-url http://127.0.0.1:8123 --n 20

The script registers a throwaway user, creates one project with a few
IO points, then times repeated GETs. It prints a JSON summary.
"""
import argparse
import json
import statistics
import sys
import time

import httpx


def _percentile(values: list[float], pct: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    idx = min(len(ordered) - 1, max(0, int(pct / 100 * len(ordered))))
    return ordered[idx]


def _time_get(client: httpx.Client, url: str, headers: dict, n: int) -> list[float]:
    latencies: list[float] = []
    for _ in range(n):
        started = time.monotonic()
        r = client.get(url, headers=headers)
        r.raise_for_status()
        latencies.append((time.monotonic() - started) * 1000)
    return latencies


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", required=True)
    parser.add_argument("--n", type=int, default=20)
    args = parser.parse_args()

    base = args.base_url.rstrip("/")
    # trust_env=False: the dev VM's NO_PROXY contains bracketed IPv6
    # entries that httpx cannot parse (same reason the AI gateway uses
    # trust_env=False); this script must not depend on ambient proxy env.
    with httpx.Client(timeout=30.0, trust_env=False) as client:
        email = f"perf-{int(time.time())}@example.com"
        r = client.post(f"{base}/api/v1/auth/register", json={
            "email": email, "full_name": "Perf Smoke", "password": "PerfSmoke123!",
            "organisation_name": "Perf Smoke Org"})
        r.raise_for_status()
        token = r.json()["access_token"]
        headers = {"Authorization": f"Bearer {token}"}
        r = client.post(f"{base}/api/v1/projects", json={"name": "Perf", "code": "PERF"},
                        headers=headers)
        r.raise_for_status()
        project_id = r.json()["id"]
        for i in range(5):
            r = client.post(f"{base}/api/v1/projects/{project_id}/io-points",
                            json={"name": f"P{i}", "tag": f"PERF-{i}", "point_type": "AI",
                                  "signal_type": "AI", "engineering_unit": "°C"},
                            headers=headers)
            r.raise_for_status()

        endpoints = {
            "GET /api/v1/projects": f"{base}/api/v1/projects",
            "GET /api/v1/projects/{id}/io-points": f"{base}/api/v1/projects/{project_id}/io-points",
            "GET /api/v1/io-points": f"{base}/api/v1/io-points",
            "GET /api/v1/dashboard/summary": f"{base}/api/v1/dashboard/summary",
            "GET /api/v1/health": f"{base}/api/v1/health",
        }
        results: dict[str, dict] = {}
        for name, url in endpoints.items():
            lat = _time_get(client, url, headers, args.n)
            results[name] = {
                "n": len(lat),
                "p50_ms": round(statistics.median(lat), 2),
                "p95_ms": round(_percentile(lat, 95), 2),
                "max_ms": round(max(lat), 2),
            }

        # Pagination sanity: page 2 of a 5-item list with page_size 2.
        r = client.get(f"{base}/api/v1/projects/{project_id}/io-points?page=2&page_size=2",
                       headers=headers)
        r.raise_for_status()
        page = r.json()
        pagination_ok = (page["page"] == 2 and page["page_size"] == 2
                         and page["total_items"] == 5 and len(page["items"]) == 2)

    summary = {"base_url": base, "n_per_endpoint": args.n,
               "endpoints": results, "pagination_ok": pagination_ok,
               "note": "Local smoke numbers only — not production benchmarks."}
    print(json.dumps(summary, indent=2))
    return 0 if pagination_ok else 1


if __name__ == "__main__":
    sys.exit(main())
