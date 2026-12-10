"""Read-only deployment smoke checks, with optional sign-in to public demo accounts.

Run: backend/.venv/bin/python scripts/qa_smoke.py --base-url https://welcome-wave-umber.vercel.app --demo-accounts
No real accounts are created and no messages, requests or approvals are submitted.
"""
from __future__ import annotations

import argparse
import concurrent.futures
import json
from pathlib import Path

import httpx


def run(base_url: str, demo_accounts: bool) -> list[dict]:
    results: list[dict] = []
    with httpx.Client(base_url=base_url.rstrip("/"), timeout=45, follow_redirects=True) as client:
        def check(path: str, expected: int = 200, headers: dict | None = None, role: str = "public") -> dict:
            try:
                response = client.get(path, headers=headers)
                return {"role": role, "path": path, "expected": expected, "actual": response.status_code,
                        "passed": response.status_code == expected}
            except httpx.HTTPError as error:
                return {"role": role, "path": path, "expected": expected, "actual": type(error).__name__, "passed": False}

        paths = ["/", "/about", "/login", "/signup", "/app", "/terms", "/privacy", "/recording",
                 "/acceptable-use", "/dpa", "/subprocessors", "/health/ready", "/api/config"]
        with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
            results.extend(pool.map(check, paths))
        results.append(check("/api/me", 401))
        if not demo_accounts:
            return results
        config = client.get("/api/config").raise_for_status().json()
        demo = config["mode"] == "demo"
        showcase = config.get("showcase") or {}
        if not demo and not showcase.get("enabled"):
            raise RuntimeError("Public demo sign-in is disabled; real accounts will not be used.")
        password = config.get("demo_password") if demo else showcase.get("password")
        for role, email in [("new_hire", "vijay@demo.dev"), ("expert", "ravi@demo.dev"), ("manager", "priya@demo.dev"),
                            ("admin", "admin@demo.dev"), ("executive", "elena@demo.dev")]:
            response = client.post("/api/demo/login" if demo else "/api/showcase/login", json={"email": email, "password": password})
            results.append({"role": role, "path": "demo sign-in", "expected": 200, "actual": response.status_code,
                            "passed": response.status_code == 200})
            if response.status_code != 200:
                continue
            session = response.json()
            headers = {"X-Demo-User": session["user"]["id"]} if demo else {"Authorization": "Bearer " + session["token"]}
            me_response = client.get("/api/me", headers=headers)
            results.append({"role": role, "path": "/api/me", "expected": 200, "actual": me_response.status_code,
                            "passed": me_response.status_code == 200 and me_response.json().get("role") == role})
            if me_response.status_code != 200:
                continue
            projects = me_response.json()["projects"]
            if not projects:
                results.append({"role": role, "path": "demo project", "passed": False, "actual": "missing"})
                continue
            pid = projects[0]["id"]
            query = "?project_id=" + pid
            role_paths = [("/api/home", 200), ("/api/projects/" + pid, 200),
                          ("/api/voice/config" + query, 200), ("/api/voice/sessions" + query, 200),
                          ("/api/reports/onboarding" + query, 200 if role in {"admin", "manager", "executive"} else 403)]
            role_paths.extend((path + query, 403 if role == "executive" else 200) for path in
                              ["/api/leave/summary", "/api/reimbursements/summary", "/api/team-chat/channels"])
            with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
                results.extend(pool.map(lambda item, headers=headers, role=role: check(*item, headers=headers, role=role), role_paths))
    return results


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", default="http://127.0.0.1:5173")
    parser.add_argument("--demo-accounts", action="store_true", help="Check the five publicly advertised demo roles")
    parser.add_argument("--output", type=Path, help="Save results as JSON (contains no session tokens)")
    args = parser.parse_args()
    results = run(args.base_url, args.demo_accounts)
    report = {"base_url": args.base_url, "passed": sum(row["passed"] for row in results), "total": len(results), "checks": results}
    if args.output:
        args.output.write_text(json.dumps(report, indent=2) + "\n")
    for row in results:
        print(f"{'PASS' if row['passed'] else 'FAIL'} {row['role']}: {row['path']} ({row['actual']})")
    print(f"{report['passed']}/{report['total']} checks passed")
    return 0 if report["passed"] == report["total"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
