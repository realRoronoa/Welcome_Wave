from pathlib import Path

from engine.policy import load_policy, load_policy_file


def test_load_policy_parses_rules_and_ignores_unknown_keys():
    raw = """
    name: custom-policy
    enforce: false
    future_flag: ignored
    rules:
      - name: labels
        kind: Pod
        require_labels: [team, service]
        unknown_rule_key: true
    """
    policy = load_policy(raw)
    assert policy.name == "custom-policy"
    assert policy.enforce is False
    assert len(policy.rules) == 1
    assert policy.rules[0].require_labels == ["team", "service"]


def test_load_bundled_policies():
    root = Path(__file__).resolve().parents[1] / "policies"
    for name in ("default.yaml", "production.yaml", "staging.yaml"):
        policy = load_policy_file(root / name)
        assert policy.name
        assert len(policy.rules) >= 2
