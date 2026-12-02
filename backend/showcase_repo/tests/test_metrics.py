from engine.metrics import METRICS
from engine.policy import Policy, Rule
from engine.validate import validate_resource


def test_rejected_resources_metric_tracks_violations_by_rule():
    METRICS.reset()
    policy = Policy(name="prod", rules=[Rule(name="no-priv", kind="Pod", deny_privileged=True)])
    bad_pod = {
        "kind": "Pod",
        "spec": {"containers": [{"name": "shell", "securityContext": {"privileged": True}}]},
    }
    good_pod = {
        "kind": "Pod",
        "spec": {"containers": [{"name": "api", "securityContext": {"privileged": False}}]},
    }
    assert len(validate_resource(bad_pod, policy)) == 1
    assert validate_resource(good_pod, policy) == []

    snap = METRICS.snapshot()
    assert snap["evaluated_total"] == 2
    assert snap["rejected_total"] == 1
    assert snap["by_rule"]["prod:Pod:no-priv"] == 1
    prom = METRICS.render_prometheus()
    assert 'mini_policy_rejected_resources_total{policy="prod",kind="Pod",rule="no-priv"} 1' in prom
