from engine.policy import Policy, Rule
from engine.validate import validate_resource


def test_missing_label_is_reported():
    policy = Policy(name="p", rules=[Rule(name="team-label", kind="Pod", require_labels=["team"])])
    assert validate_resource({"kind": "Pod", "metadata": {"labels": {}}}, policy) == [
        "team-label: missing label 'team'"
    ]


def test_privileged_container_is_rejected():
    policy = Policy(name="p", rules=[Rule(name="no-priv", kind="Pod", deny_privileged=True)])
    pod = {
        "kind": "Pod",
        "metadata": {"name": "bad"},
        "spec": {"containers": [{"name": "shell", "securityContext": {"privileged": True}}]},
    }
    assert validate_resource(pod, policy) == ["no-priv: container 'shell' must not be privileged"]


def test_multiple_violations_are_collected_without_raising():
    policy = Policy(
        name="strict",
        rules=[
            Rule(
                name="prod",
                kind="Pod",
                require_labels=["team"],
                deny_privileged=True,
                allowed_registries=["ghcr.io/vijayabaskarr-06/"],
                require_resource_limits=True,
                blocked_namespaces=["kube-system"],
            )
        ],
    )
    pod = {
        "kind": "Pod",
        "metadata": {"namespace": "kube-system", "labels": {}},
        "spec": {
            "containers": [
                {"name": "app", "image": "docker.io/ubuntu:latest", "securityContext": {"privileged": True}}
            ]
        },
    }
    violations = validate_resource(pod, policy)
    assert len(violations) == 5
