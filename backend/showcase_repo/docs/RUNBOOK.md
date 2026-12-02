# Operations Runbook — Mini Policy Engine

## Health & Metrics Checks

- **Liveness / readiness:** `GET /healthz` returns `{"ok": true, "policy": "...", "rules": N}`.
- **Prometheus metrics:** `GET /metrics` exposes `mini_policy_evaluated_total` and `mini_policy_rejected_resources_total`.
- **Payload cap:** Requests larger than `1 MiB` (`MAX_REQUEST_BYTES`) are rejected immediately with HTTP `413 Payload Too Large` before JSON parsing.

## Local Docker Check Troubleshooting

If `docker compose up` fails with `Cannot connect to the Docker daemon`:
1. Confirm Docker Desktop / Colima is running (`docker info`).
2. Re-run the Welcome Wave pre-boarding environment check once the daemon responds.

## Webhook Timeouts

> **In progress (Sara — Admission Webhooks squad):** Detailed Kubernetes API server timeout diagnostics and `timeoutSeconds` tuning guidelines are tracked in the open runbook issue.
