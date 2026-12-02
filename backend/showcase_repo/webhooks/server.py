"""Admission webhook: receives Kubernetes AdmissionReview v1 requests and answers allow/deny."""
from __future__ import annotations

import base64
import copy
import json
import os
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import yaml

from engine.metrics import METRICS
from engine.mutate import apply_defaults, build_json_patch
from engine.policy import Policy, load_policy_file
from engine.validate import validate_resource

REPO_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_POLICY_PATH = REPO_ROOT / "policies" / "default.yaml"
PLAYGROUND_HTML = Path(__file__).resolve().parent / "playground.html"
MAX_REQUEST_BYTES = 1_048_576  # 1 MiB ceiling so oversized AdmissionReview payloads cannot OOM the webhook


class PayloadTooLargeError(ValueError):
    """Raised when an incoming HTTP request exceeds MAX_REQUEST_BYTES."""


def read_bounded_body(stream, content_length: int, max_bytes: int = MAX_REQUEST_BYTES) -> bytes:
    """Read at most max_bytes from the request body, rejecting oversized payloads before allocation."""
    if content_length < 0:
        raise ValueError("Invalid Content-Length header")
    if content_length > max_bytes:
        raise PayloadTooLargeError(f"Request body exceeds {max_bytes} byte limit")
    raw = stream.read(content_length)
    if len(raw) > max_bytes:
        raise PayloadTooLargeError(f"Request body exceeds {max_bytes} byte limit")
    return raw


def load_active_policy() -> Policy:
    path = os.environ.get("POLICY_PATH") or str(DEFAULT_POLICY_PATH)
    return load_policy_file(path)


POLICY: Policy = load_active_policy()


def handle_admission(review: dict, policy: Policy, *, include_patch: bool = False) -> dict:
    """Mutate with apply_defaults, then validate against policy.

    Denies with all violation messages joined so callers fix every issue in one pass.
    """
    request = review["request"]
    original = copy.deepcopy(request["object"])
    resource = apply_defaults(copy.deepcopy(original))
    violations = validate_resource(resource, policy)
    allowed = (not violations) or (not policy.enforce)

    response: dict = {
        "uid": request["uid"],
        "allowed": allowed,
    }
    if violations:
        response["status"] = {
            "code": 403 if not allowed else 200,
            "message": "; ".join(violations),
        }
        if not policy.enforce:
            response["warnings"] = violations
    if include_patch:
        patch = build_json_patch(original, resource)
        if patch:
            response["patchType"] = "JSONPatch"
            response["patch"] = base64.b64encode(json.dumps(patch).encode("utf-8")).decode("ascii")

    return {
        "apiVersion": "admission.k8s.io/v1",
        "kind": "AdmissionReview",
        "response": response,
    }


class Handler(BaseHTTPRequestHandler):
    def _send_json(self, code: int, payload: dict) -> None:
        raw = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self) -> None:
        if self.path == "/" and PLAYGROUND_HTML.exists():
            raw = PLAYGROUND_HTML.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
            return
        if self.path == "/api/presets":
            policies = {p.name: p.read_text(encoding="utf-8") for p in sorted((REPO_ROOT / "policies").glob("*.yaml"))}
            examples = {p.name: p.read_text(encoding="utf-8") for p in sorted((REPO_ROOT / "examples").glob("*.yaml"))}
            self._send_json(200, {"policies": policies, "examples": examples})
            return
        if self.path in ("/healthz", "/health"):
            self._send_json(200, {"ok": True, "policy": POLICY.name, "rules": len(POLICY.rules)})
            return
        if self.path == "/metrics":
            raw = METRICS.render_prometheus().encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
            return
        self._send_json(404, {"error": "not found"})

    def do_POST(self) -> None:
        try:
            length = int(self.headers.get("Content-Length", "0"))
            raw = read_bounded_body(self.rfile, length)
            body = json.loads(raw.decode("utf-8"))
        except PayloadTooLargeError as exc:
            self._send_json(413, {"error": str(exc), "max_bytes": MAX_REQUEST_BYTES})
            return
        except (ValueError, json.JSONDecodeError) as exc:
            self._send_json(400, {"error": f"Invalid JSON payload: {exc}"})
            return

        if self.path == "/api/evaluate" and isinstance(body, dict):
            policy_name = Path(str(body.get("policy") or "production.yaml")).name
            policy_file = REPO_ROOT / "policies" / policy_name
            if not policy_file.exists():
                self._send_json(404, {"error": f"Unknown policy '{policy_name}'"})
                return
            try:
                manifest = yaml.safe_load(str(body.get("manifest_yaml") or "")) or {}
            except yaml.YAMLError as exc:
                self._send_json(400, {"error": f"Invalid manifest YAML: {exc}"})
                return
            policy = load_policy_file(policy_file)
            review = handle_admission({"request": {"uid": "playground-eval", "object": manifest}}, policy, include_patch=True)
            violations = validate_resource(apply_defaults(copy.deepcopy(manifest)), policy)
            self._send_json(200, {"review": review, "violations": violations})
            return

        if not isinstance(body, dict) or "request" not in body:
            self._send_json(400, {"error": "Expected Kubernetes AdmissionReview payload with 'request' field"})
            return

        include_patch = self.path.startswith("/mutate")
        out = handle_admission(body, POLICY, include_patch=include_patch)
        self._send_json(200, out)


def run_server(host: str = "0.0.0.0", port: int = 8443) -> None:
    server = HTTPServer((host, port), Handler)
    print(f"Mini Policy Engine webhook listening on http://{host}:{port} (policy={POLICY.name})")
    server.serve_forever()


if __name__ == "__main__":
    run_server(port=int(os.environ.get("PORT", "8443")))
