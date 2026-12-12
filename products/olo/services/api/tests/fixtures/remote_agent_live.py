"""Disposable real HTTP OLO -> Gateway acceptance, invoked by PostgreSQL E2E.

All credentials and input are synthetic. No production configuration or model
provider is used. A fresh process is used on each side of Worker completion.
"""
import json
import os
import socket
import sys
import threading
import time

import httpx
import uvicorn


def main():
    assert os.environ["OLO_REPOSITORY"] == "memory"
    from olo_api.main import app

    phase = sys.argv[1]
    assert phase in ("submit", "resume")
    turn = json.loads(os.environ["OCEAN_OLO_FIXTURE_TURN"])
    token = os.environ["OLO_REMOTE_AGENT_TOKEN"]
    headers = {"X-OLO-Agent-Token": token}
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
        server = uvicorn.Server(uvicorn.Config(
            app, log_level="critical", access_log=False, lifespan="on",
        ))
        thread = threading.Thread(
            target=server.run, kwargs={"sockets": [listener]}, daemon=True,
        )
        thread.start()
        try:
            deadline = time.monotonic() + 5
            while not server.started and thread.is_alive() and time.monotonic() < deadline:
                time.sleep(0.02)
            assert server.started, "OLO HTTP fixture did not start"
            with httpx.Client(
                base_url=f"http://127.0.0.1:{port}",
                timeout=12, trust_env=False, follow_redirects=False,
            ) as client:
                endpoint = "/v1/agent/turns"
                if phase == "submit":
                    assert client.post(endpoint, json=turn).status_code == 401
                    assert client.post(endpoint, headers=headers, json={
                        **turn, "sourceBodyId": "unbound",
                    }).status_code == 403
                    assert client.post(endpoint, headers=headers, json={
                        **turn, "toolNames": ["echo"],
                    }).status_code == 422
                    first = client.post(endpoint, headers=headers, json=turn)
                    assert first.status_code == 202, "expected pending durable Run"
                    receipt = first.json()
                    assert receipt["status"] == "queued" and receipt["message"] is None
                    duplicate = client.post(endpoint, headers=headers, json=turn)
                    assert duplicate.status_code == 202 and duplicate.json() == receipt
                    assert client.post(endpoint, headers=headers, json={
                        **turn, "transcript": "changed fixture",
                    }).status_code == 409
                else:
                    result = client.post(endpoint, headers=headers, json=turn)
                    assert result.status_code == 200, "expected committed reply"
                    receipt = result.json()
                    assert receipt["status"] == "succeeded"
                    assert receipt["message"] == "[SIM] " + turn["transcript"]
                    assert client.post(endpoint, headers=headers, json=turn).json() == receipt
                assert receipt["sessionId"] == turn["sessionId"]
                assert receipt["turnId"] == turn["turnId"]
                assert isinstance(receipt["runId"], str) and receipt["runId"]
        finally:
            server.should_exit = True
            thread.join(timeout=5)
            assert not thread.is_alive(), "OLO HTTP fixture did not stop"
    print(json.dumps(receipt))


if __name__ == "__main__":
    main()
