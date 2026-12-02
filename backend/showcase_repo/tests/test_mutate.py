import copy

from engine.mutate import DEFAULT_LABELS, apply_defaults, build_json_patch


def test_apply_defaults_adds_managed_by_without_overwriting():
    pod = {"kind": "Pod", "metadata": {"labels": {"team": "policy-engine"}}}
    mutated = apply_defaults(copy.deepcopy(pod))
    assert mutated["metadata"]["labels"]["team"] == "policy-engine"
    assert mutated["metadata"]["labels"]["managed-by"] == DEFAULT_LABELS["managed-by"]


def test_build_json_patch_emits_rfc6902_add_operation():
    original = {"kind": "Pod", "metadata": {"labels": {"team": "policy-engine"}}}
    mutated = apply_defaults(copy.deepcopy(original))
    patch = build_json_patch(original, mutated)
    assert patch == [{"op": "add", "path": "/metadata/labels/managed-by", "value": "mini-policy-engine"}]
