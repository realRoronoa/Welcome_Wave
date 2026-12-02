"""CLI validator for evaluating Kubernetes manifests against Mini Policy Engine YAML policies."""
from __future__ import annotations

import argparse
import copy
import json
import sys
from pathlib import Path

import yaml

from engine.mutate import apply_defaults, build_json_patch
from engine.policy import load_policy_file
from engine.validate import validate_resource


def evaluate_manifest(policy_path: str | Path, manifest_path: str | Path) -> dict:
    """Load policy + manifest YAML, mutate with apply_defaults, and collect every violation."""
    policy = load_policy_file(policy_path)
    original = yaml.safe_load(Path(manifest_path).read_text(encoding="utf-8")) or {}
    mutated = apply_defaults(copy.deepcopy(original))
    violations = validate_resource(mutated, policy)
    allowed = (not violations) or (not policy.enforce)
    return {
        "policy": policy.name,
        "enforce": policy.enforce,
        "kind": mutated.get("kind", "Unknown"),
        "name": (mutated.get("metadata") or {}).get("name", "unnamed"),
        "allowed": allowed,
        "violations": violations,
        "patch": build_json_patch(original, mutated),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="mini-policy-engine", description="Validate Kubernetes manifests against YAML policies.")
    sub = parser.add_subparsers(dest="command", required=True)

    val = sub.add_parser("validate", help="Mutate and validate a Kubernetes manifest against a policy YAML.")
    val.add_argument("--policy", required=True, help="Path to policy YAML (e.g. policies/production.yaml)")
    val.add_argument("--manifest", required=True, help="Path to Kubernetes resource YAML (e.g. examples/pod-valid.yaml)")
    val.add_argument("--json", action="store_true", dest="as_json", help="Emit structured JSON output")

    args = parser.parse_args(argv)
    if args.command == "validate":
        result = evaluate_manifest(args.policy, args.manifest)
        if args.as_json:
            print(json.dumps(result, indent=2))
        else:
            verdict = "ALLOW" if result["allowed"] else "DENY"
            mode = "enforce" if result["enforce"] else "audit"
            print(f"[{verdict}] {result['kind']}/{result['name']} against {result['policy']} ({mode})")
            for v in result["violations"]:
                print(f"  - {v}")
            if result["patch"]:
                print(f"  + mutated {len(result['patch'])} default label(s)")
        return 0 if result["allowed"] else 1
    return 2


if __name__ == "__main__":
    sys.exit(main())
