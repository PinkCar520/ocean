from fastapi.testclient import TestClient
from olo_api.main import app

client = TestClient(app)


def test_health() -> None:
    assert client.get("/health").json() == {"status": "ok"}


def test_second_execution_and_permission_surfaces_are_gone() -> None:
    # Execution, tools and permission decisions live in the Gateway
    # durable Run chain; the forwarder must not resurrect them.
    for path in (
        "/v1/observations",
        "/v1/context/views/current",
        "/v1/intents",
        "/v1/tasks/task_1",
        "/v1/plans/plan_1/decisions",
        "/v1/bodies/iphone_1/capabilities",
        "/v1/actions",
        "/v1/actions/act_1/results",
        "/v1/actions/act_1/receipt",
        "/v1/voice/turns",
    ):
        assert client.post(path, json={}).status_code == 404, path
        assert client.get(path).status_code == 404, path
