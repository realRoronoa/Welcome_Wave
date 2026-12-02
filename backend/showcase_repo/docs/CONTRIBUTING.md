# Contributing to Mini Policy Engine

Welcome to the Mini Policy Engine team! Please follow these engineering conventions on every pull request:

- **Every change to `engine/` must come with a unit test in `tests/`.**
- **Keep functions small and pure; validation functions return lists of violation strings and never raise.** (Decision recorded in KT #1: returning all violations lets the Kubernetes webhook surface every rule failure in one response.)
- **Mutation always runs before validation** (`apply_defaults` in `engine/mutate.py` adds `managed-by: mini-policy-engine` before `validate_resource` evaluates rules).
- **Branch names** follow `task-<task-id>` or `fix/<short-name>`.
- **Run `pytest` locally before opening a pull request.**

## Squad Ownership (`.github/CODEOWNERS`)

| Path | Squad | Owner |
| --- | --- | --- |
| `/engine/`, `/policies/` | Policy Engine | Ravi (`@ravi-dev`) |
| `/webhooks/` | Admission Webhooks | Meera (`@meera-dev`) |
| `*`, `/docs/` | Engineering Manager | Priya (`@priya-mgr`) |
