import base64
import io
import json

import pytest

from engine.policy import Policy, Rule
from webhooks.server import MAX_REQUEST_BYTES, PayloadTooLargeError, handle_admission, read_bounded_body


def test_handle_admission_allows_valid_pod_and_attaches_json_patch():
    policy = Policy(
        name="baseline",
        rules=[Rule(name="labels", kind="Pod", require_labels=["team", "managed-by"], deny_privileged=True)],
    )
    review = {
        "apiVersion": "admission.k8s.io/v1",
        "kind": "AdmissionReview",
        "request": {
            "uid": "req-1",
            "object": {
                "kind": "Pod",
                "metadata": {"name": "api", "labels": {"team": "policy-engine"}},
                "spec": {"containers": [{"name": "api", "securityContext": {"privileged": False}}]},
            },
        },
    }
    out = handle_admission(review, policy, include_patch=True)
    assert out["response"]["allowed"] is True
    assert out["response"]["uid"] == "req-1"
    assert out["response"]["patchType"] == "JSONPatch"
    patch = json.loads(base64.b64decode(out["response"]["patch"]).decode("utf-8"))
    assert patch[0]["path"] == "/metadata/labels/managed-by"


def test_handle_admission_audit_mode_warns_without_blocking():
    policy = Policy(name="audit", enforce=False, rules=[Rule(name="labels", kind="Pod", require_labels=["team"])])
    review = {"request": {"uid": "req-2", "object": {"kind": "Pod", "metadata": {"labels": {}}}}}
    out = handle_admission(review, policy)
    assert out["response"]["allowed"] is True
    assert out["response"]["warnings"] == ["labels: missing label 'team'"]


def test_read_bounded_body_rejects_oversized_payloads():
    with pytest.raises(PayloadTooLargeError):
        read_bounded_body(io.BytesIO(b"x" * 64), MAX_REQUEST_BYTES + 1)
    assert read_bounded_body(io.BytesIO(b'{"ok":true}'), 11) == b'{"ok":true}'
