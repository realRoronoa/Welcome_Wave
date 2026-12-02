from pathlib import Path

from engine.cli import evaluate_manifest, main

ROOT = Path(__file__).resolve().parents[1]


def test_cli_allows_valid_production_pod():
    res = evaluate_manifest(ROOT / "policies/production.yaml", ROOT / "examples/pod-valid.yaml")
    assert res["allowed"] is True
    assert res["violations"] == []
    assert main(["validate", "--policy", str(ROOT / "policies/production.yaml"), "--manifest", str(ROOT / "examples/pod-valid.yaml")]) == 0


def test_cli_denies_privileged_pod():
    res = evaluate_manifest(ROOT / "policies/production.yaml", ROOT / "examples/pod-privileged.yaml")
    assert res["allowed"] is False
    assert any("privileged" in v for v in res["violations"])
    assert main(["validate", "--policy", str(ROOT / "policies/production.yaml"), "--manifest", str(ROOT / "examples/pod-privileged.yaml")]) == 1
