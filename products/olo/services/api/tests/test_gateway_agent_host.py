import asyncio
from uuid import uuid4

import httpx
import pytest
from fastapi.testclient import TestClient

from olo_api.gateway_agent_host import GatewayAgentHost, RemoteAgentError, RemoteAgentTimeout
from olo_api.main import app
from olo_api.voice_pipeline import VoiceTurn

TURN = VoiceTurn("person_1", "session_1", "你好", "iphone_1", str(uuid4()))
PAYLOAD = GatewayAgentHost.payload(TURN)
KEY = "ocean_olo_fixture"


def snapshot(status="succeeded"):
    return {
        "run": {"id": "run_1", "status": status, "input": TURN.transcript,
                "space": {"id": "life_1", "type": "life"},
                "metadata": {"productProfile": "olo", "nonInteractive": True, "toolNames": [],
                             "oloTurn": {k: v for k, v in PAYLOAD.items() if k != "transcript"}}},
        "events": ([{"type": "run.step_completed", "runId": "run_1",
                     "step": {"runId": "run_1", "kind": "model_call", "status": "succeeded",
                              "output": {"text": "真实回复", "reasoning": "not returned"}}},
                    {"type": "run.status_changed", "runId": "run_1", "status": "succeeded"}]
                   if status == "succeeded" else []),
    }


def host(handler):
    return GatewayAgentHost("https://gateway.example", KEY, transport=httpx.MockTransport(handler))


def test_explicit_turn_reuses_identity_and_reads_only_committed_text():
    requests = []

    def handler(request):
        import json
        assert str(request.url) == "https://gateway.example/api/runs/olo"
        assert request.headers["Authorization"] == "Bearer " + KEY
        requests.append(json.loads(request.content))
        return httpx.Response(201, json=snapshot("queued" if len(requests) == 1 else "succeeded"))

    reply = asyncio.run(host(handler).respond(TURN))
    assert requests == [PAYLOAD, PAYLOAD]
    assert reply.text == "真实回复" and reply.run_id == "run_1"
    assert reply.session_id == TURN.session_id and reply.task_id is None


@pytest.mark.parametrize("mutate", [
    lambda s: s["run"]["metadata"].update(toolNames=["echo"]),
    lambda s: s["run"]["metadata"]["oloTurn"].update(subjectId="other"),
    lambda s: s["events"].clear(),
    lambda s: s["events"].insert(0, {"type": "tool.requested", "runId": "run_1"}),
])
def test_rejects_unbound_or_uncommitted_replies(mutate):
    data = snapshot()
    mutate(data)
    with pytest.raises(RemoteAgentError):
        asyncio.run(host(lambda _: httpx.Response(201, json=data)).submit_or_poll(TURN))


def test_failed_run_is_not_a_successful_agent_reply():
    adapter = host(lambda _: httpx.Response(201, json=snapshot("failed")))
    assert asyncio.run(adapter.submit_or_poll(TURN)).text is None
    with pytest.raises(RemoteAgentError):
        asyncio.run(adapter.respond(TURN))


def test_timeout_is_unknown_and_redirect_is_not_followed():
    def timeout(request):
        raise httpx.ReadTimeout("fixture", request=request)

    with pytest.raises(RemoteAgentTimeout):
        asyncio.run(host(timeout).submit_or_poll(TURN))
    calls = []
    def redirect(request):
        calls.append(str(request.url))
        return httpx.Response(307, headers={"Location": "https://other.example"})
    with pytest.raises(RemoteAgentError):
        asyncio.run(host(redirect).submit_or_poll(TURN))
    assert calls == ["https://gateway.example/api/runs/olo"]


def configure(monkeypatch):
    monkeypatch.setenv("OLO_REMOTE_AGENT_TOKEN", "remote-fixture")
    monkeypatch.setenv("OLO_REMOTE_AGENT_GATEWAY_URL", "https://gateway.example")
    monkeypatch.setenv("OLO_REMOTE_AGENT_API_KEY", KEY)
    monkeypatch.setenv("OLO_VOICE_CAPTURE_SUBJECT_ID", TURN.subject_id)
    monkeypatch.setenv("OLO_VOICE_CAPTURE_BODY_ID", TURN.source_body_id)
    monkeypatch.setenv("OLO_VOICE_CAPTURE_TOKEN", "capture-fixture")


def test_explicit_api_is_separate_and_pending_then_completed(monkeypatch):
    configure(monkeypatch)
    calls = []
    def handler(request):
        import json
        calls.append(json.loads(request.content))
        return httpx.Response(201, json=snapshot("queued" if len(calls) == 1 else "succeeded"))
    import olo_api.main as main
    monkeypatch.setattr(main, "GatewayAgentHost", lambda *_: host(handler))
    client = TestClient(app)
    path = "/v1/agent/turns"
    headers = {"X-OLO-Agent-Token": "remote-fixture"}
    assert client.post(path, json=PAYLOAD).status_code == 401
    assert client.post(path, headers={"X-OLO-Agent-Token": "capture-fixture"},
                       json=PAYLOAD).status_code == 401
    assert client.post(path, headers=headers, json={**PAYLOAD, "sourceBodyId": "other"}).status_code == 403
    assert client.post(path, headers=headers, json={**PAYLOAD, "toolNames": ["echo"]}).status_code == 422
    assert calls == []
    pending = client.post(path, headers=headers, json=PAYLOAD)
    assert pending.status_code == 202
    assert pending.json() == {"runId": "run_1", "sessionId": TURN.session_id,
                              "turnId": TURN.turn_id, "status": "queued", "message": None}
    result = client.post(path, headers=headers, json=PAYLOAD)
    assert result.status_code == 200
    assert result.json()["message"] == "真实回复"
    assert calls == [PAYLOAD, PAYLOAD]
    monkeypatch.delenv("OLO_REMOTE_AGENT_TOKEN")
    assert client.post(path, headers=headers, json=PAYLOAD).status_code == 503
