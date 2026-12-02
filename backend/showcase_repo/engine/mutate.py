"""Mutation: adds default labels before validation runs and generates RFC 6902 JSONPatches."""
from __future__ import annotations

import copy

DEFAULT_LABELS: dict[str, str] = {
    "managed-by": "mini-policy-engine",
}


def apply_defaults(resource: dict) -> dict:
    """Attach DEFAULT_LABELS to metadata.labels without overwriting caller-supplied labels."""
    meta = resource.setdefault("metadata", {})
    labels = meta.setdefault("labels", {})
    for key, value in DEFAULT_LABELS.items():
        labels.setdefault(key, value)
    return resource


def build_json_patch(original: dict, mutated: dict) -> list[dict]:
    """Produce a minimal Kubernetes MutatingAdmissionWebhook RFC 6902 JSONPatch for added labels."""
    patches: list[dict] = []
    orig_meta = original.get("metadata")
    mut_meta = mutated.get("metadata") or {}
    if orig_meta is None:
        patches.append({"op": "add", "path": "/metadata", "value": copy.deepcopy(mut_meta)})
        return patches
    orig_labels = orig_meta.get("labels")
    mut_labels = mut_meta.get("labels") or {}
    if orig_labels is None:
        patches.append({"op": "add", "path": "/metadata/labels", "value": copy.deepcopy(mut_labels)})
        return patches
    for key, value in mut_labels.items():
        if key not in orig_labels:
            escaped = key.replace("~", "~0").replace("/", "~1")
            patches.append({"op": "add", "path": f"/metadata/labels/{escaped}", "value": value})
    return patches
