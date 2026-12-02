# Architecture — Mini Policy Engine

Mini Policy Engine is a lightweight Kubernetes Validating & Mutating Admission Webhook written in Python.

## Request Lifecycle

```
Kubernetes API Server
        │
        │  POST /validate or /mutate (AdmissionReview v1 JSON)
        ▼
webhooks/server.py  ──►  handle_admission(review, policy)
                                │
                                ├── 1. engine/mutate.py :: apply_defaults()
                                │      Attaches default labels (`managed-by: mini-policy-engine`)
                                │      and computes RFC 6902 JSONPatch for /mutate
                                │
                                └── 2. engine/validate.py :: validate_resource()
                                       Loops over matching rules by resource kind:
                                       - check_namespace
                                       - check_labels
                                       - check_privileged
                                       - check_registries
                                       - check_resource_limits
                                       Returns list[str] of ALL violations (never raises)
                                │
                                ▼
                     AdmissionReview Response
             { allowed: bool, status: { message }, patch }
```

## Design Principles

1. **Collect-all violations, never raise inside validation:** Raising on the first failing rule forces developers into slow trial-and-error `kubectl apply` loops. Every validator in `engine/validate.py` returns `list[str]`.
2. **Idempotent mutation first:** `apply_defaults` runs before validation so policies can assert `managed-by` exists while preserving caller-specified labels via `setdefault`.
3. **Audit vs Enforce modes:** Setting `enforce: false` in a policy YAML (see `policies/staging.yaml`) returns `allowed: true` with Kubernetes `warnings` so teams can roll out new rules safely before enforcing them in production.
4. **Zero-dependency core:** Only `PyYAML` is required at runtime; the webhook server uses Python's standard library so the container stays minimal and auditable.
