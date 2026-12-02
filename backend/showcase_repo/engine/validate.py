"""Validation: checks one resource against every matching rule of a policy.

Architectural rule (see KT #1 & docs/CONTRIBUTING.md):
Validation functions ALWAYS return a list of violation strings and NEVER raise,
so the Kubernetes admission webhook can report every broken rule in a single response.
"""
from __future__ import annotations

from engine.metrics import METRICS
from engine.policy import Policy, Rule


class ValidationError(Exception):
    """Reserved for fatal schema errors outside per-rule evaluation."""


def validate_resource(resource: dict, policy: Policy) -> list[str]:
    """Return a list of violations. An empty list means the resource is allowed."""
    violations: list[str] = []
    for rule in policy.rules:
        if rule.kind != resource.get("kind"):
            continue
        violations += check_namespace(resource, rule)
        violations += check_labels(resource, rule)
        violations += check_privileged(resource, rule)
        violations += check_registries(resource, rule)
        violations += check_resource_limits(resource, rule)
    METRICS.record(
        policy=policy.name,
        kind=str(resource.get("kind") or "Unknown"),
        violations=violations,
        enforced=policy.enforce,
    )
    return violations


def check_namespace(resource: dict, rule: Rule) -> list[str]:
    """Deny deployments targeting explicitly blocked namespaces."""
    if not rule.blocked_namespaces:
        return []
    namespace = (resource.get("metadata") or {}).get("namespace", "default")
    if namespace in rule.blocked_namespaces:
        return [f"{rule.name}: namespace '{namespace}' is blocked by policy"]
    return []


def check_labels(resource: dict, rule: Rule) -> list[str]:
    """Verify every required label key is present and non-empty on metadata.labels."""
    labels = (resource.get("metadata") or {}).get("labels") or {}
    return [
        f"{rule.name}: missing label '{key}'"
        for key in rule.require_labels
        if not labels.get(key)
    ]


def check_privileged(resource: dict, rule: Rule) -> list[str]:
    """Reject privileged containers in spec.containers."""
    if not rule.deny_privileged:
        return []
    containers = (resource.get("spec") or {}).get("containers") or []
    return [
        f"{rule.name}: container '{c.get('name', 'unnamed')}' must not be privileged"
        for c in containers
        if (c.get("securityContext") or {}).get("privileged")
    ]


def check_registries(resource: dict, rule: Rule) -> list[str]:
    """Ensure container images come from an approved registry prefix."""
    if not rule.allowed_registries:
        return []
    containers = (resource.get("spec") or {}).get("containers") or []
    violations: list[str] = []
    for c in containers:
        image = str(c.get("image") or "")
        if not image:
            continue
        if not any(image.startswith(prefix) for prefix in rule.allowed_registries):
            violations.append(
                f"{rule.name}: container '{c.get('name', 'unnamed')}' image '{image}' is not from an allowed registry"
            )
    return violations


def check_resource_limits(resource: dict, rule: Rule) -> list[str]:
    """Require explicit CPU and memory limits on every workload container."""
    if not rule.require_resource_limits:
        return []
    containers = (resource.get("spec") or {}).get("containers") or []
    violations: list[str] = []
    for c in containers:
        limits = (c.get("resources") or {}).get("limits") or {}
        missing = [k for k in ("cpu", "memory") if not limits.get(k)]
        if missing:
            violations.append(
                f"{rule.name}: container '{c.get('name', 'unnamed')}' missing resource limits: {', '.join(missing)}"
            )
    return violations
