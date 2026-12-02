"""Lightweight in-process Prometheus metrics for admission evaluations and rejected resources."""
from __future__ import annotations

import threading
from collections import Counter


class AdmissionMetrics:
    """Thread-safe counter store exposed on GET /metrics in Prometheus text exposition format."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._evaluated: Counter[tuple[str, str]] = Counter()
        self._rejected: Counter[tuple[str, str, str]] = Counter()

    def record(self, *, policy: str, kind: str, violations: list[str], enforced: bool = True) -> None:
        with self._lock:
            self._evaluated[(policy, kind)] += 1
            if violations and enforced:
                for v in violations:
                    rule = v.split(":", 1)[0].strip() or "unknown"
                    self._rejected[(policy, kind, rule)] += 1

    def snapshot(self) -> dict:
        with self._lock:
            return {
                "evaluated_total": sum(self._evaluated.values()),
                "rejected_total": sum(self._rejected.values()),
                "by_rule": {f"{p}:{k}:{r}": n for (p, k, r), n in sorted(self._rejected.items())},
            }

    def render_prometheus(self) -> str:
        lines = [
            "# HELP mini_policy_evaluated_total Total Kubernetes resources evaluated by Mini Policy Engine.",
            "# TYPE mini_policy_evaluated_total counter",
        ]
        with self._lock:
            for (policy, kind), count in sorted(self._evaluated.items()):
                lines.append(f'mini_policy_evaluated_total{{policy="{policy}",kind="{kind}"}} {count}')
            lines.extend([
                "# HELP mini_policy_rejected_resources_total Total Kubernetes resources rejected by rule.",
                "# TYPE mini_policy_rejected_resources_total counter",
            ])
            for (policy, kind, rule), count in sorted(self._rejected.items()):
                lines.append(
                    f'mini_policy_rejected_resources_total{{policy="{policy}",kind="{kind}",rule="{rule}"}} {count}'
                )
        return "\n".join(lines) + "\n"

    def reset(self) -> None:
        with self._lock:
            self._evaluated.clear()
            self._rejected.clear()


METRICS = AdmissionMetrics()
