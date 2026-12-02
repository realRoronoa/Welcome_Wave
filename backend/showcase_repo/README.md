# Mini Policy Engine

A lightweight **Kubernetes Validating & Mutating Admission Policy Engine** — the live reference repository onboarded inside **Welcome Wave**.

Policies are declared in YAML (`policies/`), resources are mutated with default ownership labels (`engine/mutate.py`), validated against every matching rule without short-circuiting (`engine/validate.py`), metered in Prometheus format (`engine/metrics.py`), and served as Kubernetes `AdmissionReview` v1 responses plus an interactive web playground (`webhooks/server.py`).

## Quickstart

```bash
pip install -r requirements.txt pytest
pytest -v

# Run the CLI validator against bundled manifests
python -m engine.cli validate --policy policies/production.yaml --manifest examples/pod-valid.yaml
python -m engine.cli validate --policy policies/production.yaml --manifest examples/pod-privileged.yaml

# Start the Admission Webhook + Interactive Web Playground on http://localhost:8443
python -m webhooks.server
```

## HTTP Endpoints

| Method & Path | Purpose |
| --- | --- |
| `GET /` | Interactive Kubernetes Admission Policy Playground |
| `POST /validate` | Kubernetes Validating `AdmissionReview` v1 webhook (1 MiB payload cap) |
| `POST /mutate` | Kubernetes Mutating `AdmissionReview` v1 webhook with RFC 6902 JSONPatch |
| `GET /metrics` | Prometheus metrics (`mini_policy_evaluated_total`, `mini_policy_rejected_resources_total`) |
| `GET /healthz` | Liveness and active policy summary |

## Architecture & Team Ownership

- **`engine/policy.py`** — Policy & Rule dataclasses and YAML loader.
- **`engine/mutate.py`** — Attaches `DEFAULT_LABELS` (`managed-by: mini-policy-engine`) and builds RFC 6902 JSONPatches.
- **`engine/validate.py`** — Evaluates namespace, label, privileged container, registry, and resource limit rules. Always returns `list[str]` and never raises inside validation.
- **`engine/metrics.py`** — Thread-safe rejection counters exposed on `/metrics`.
- **`engine/cli.py`** — Local & CI manifest validator (`python -m engine.cli validate`).
- **`webhooks/server.py`** & **`webhooks/playground.html`** — Bounded admission HTTP server + interactive playground.
- **`docs/`** — [Architecture](docs/ARCHITECTURE.md), [Contributing](docs/CONTRIBUTING.md), [Operations Runbook](docs/RUNBOOK.md), [On-Call Rota](docs/ONCALL.md).

| Squad | Paths | Lead |
| --- | --- | --- |
| Policy Engine | `/engine/`, `/policies/` | Ravi (`@ravi-dev`) |
| Admission Webhooks | `/webhooks/` | Meera (`@meera-dev`) |
| Engineering Management | `*`, `/docs/` | Priya (`@priya-mgr`) |
