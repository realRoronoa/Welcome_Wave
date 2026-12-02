"""Policy model and legacy YAML loader (v1 schema)."""
from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import yaml


@dataclass
class Rule:
    """A single admission control rule evaluated against matching Kubernetes resource kinds."""

    name: str
    kind: str
    require_labels: list[str] = field(default_factory=list)
    deny_privileged: bool = False
    allowed_registries: list[str] = field(default_factory=list)
    require_resource_limits: bool = False
    blocked_namespaces: list[str] = field(default_factory=list)


@dataclass
class Policy:
    """A named collection of admission rules evaluated together."""

    name: str
    rules: list[Rule]
    enforce: bool = True
    description: str = ""
    version: str = "v1"


_RULE_FIELDS = {
    "name",
    "kind",
    "require_labels",
    "deny_privileged",
    "allowed_registries",
    "require_resource_limits",
    "blocked_namespaces",
}


def load_policy(text: str) -> Policy:
    """Parse a policy from YAML. Unknown keys are ignored on purpose for forward compatibility."""
    data: dict[str, Any] = yaml.safe_load(text) or {}
    rules = [
        Rule(**{k: v for k, v in raw_rule.items() if k in _RULE_FIELDS})
        for raw_rule in data.get("rules", [])
        if isinstance(raw_rule, dict)
    ]
    return Policy(
        name=data["name"],
        rules=rules,
        enforce=bool(data.get("enforce", True)),
        description=str(data.get("description", "")),
        version=str(data.get("version", "v1")),
    )


def load_policy_file(path: str | Path) -> Policy:
    """Read and parse a policy YAML file from disk."""
    return load_policy(Path(path).read_text(encoding="utf-8"))
