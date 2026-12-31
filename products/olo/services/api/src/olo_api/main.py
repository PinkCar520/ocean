import hmac
import os

from fastapi import FastAPI, Header, HTTPException, Response

from .gateway_agent_host import (
    GatewayAgentHost, RemoteAgentConflict, RemoteAgentError, RemoteAgentTimeout,
)
from .models import RemoteVoiceTurnModel
from .voice_pipeline import VoiceTurn

app = FastAPI(title="OLO Agent Turn Forwarder", version="0.1.0")


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/v1/agent/turns")
async def remote_agent_turn(
    model: RemoteVoiceTurnModel,
    response: Response,
    agent_token: str | None = Header(default=None, alias="X-OLO-Agent-Token"),
) -> dict[str, object]:
    """Explicit remote text Agent turn, forwarded to the durable Run.

    Execution, permission decisions and audit live in the Gateway;
    this forwarder owns no task, tool or permission state.
    """
    token = os.environ.get("OLO_REMOTE_AGENT_TOKEN")
    subject = os.environ.get("OLO_REMOTE_AGENT_SUBJECT_ID")
    body = os.environ.get("OLO_REMOTE_AGENT_BODY_ID")
    url = os.environ.get("OLO_REMOTE_AGENT_GATEWAY_URL")
    key = os.environ.get("OLO_REMOTE_AGENT_API_KEY")
    if not all(value and value.strip() and "\x00" not in value
               for value in (token, subject, body, url, key)):
        raise HTTPException(status_code=503, detail="remote Agent is not configured")
    if not agent_token or not hmac.compare_digest(agent_token.encode(), token.encode()):
        raise HTTPException(status_code=401, detail="invalid remote Agent credentials")
    if model.subjectId != subject or model.sourceBodyId != body:
        raise HTTPException(status_code=403, detail="remote Agent identity is not authorized")
    try:
        host = GatewayAgentHost(url, key)
    except ValueError as error:
        raise HTTPException(status_code=503, detail="remote Agent is not configured") from error
    try:
        receipt = await host.submit_or_poll(VoiceTurn(
            subject_id=model.subjectId, session_id=model.sessionId,
            source_body_id=model.sourceBodyId, transcript=model.transcript,
            turn_id=str(model.turnId),
        ))
    except RemoteAgentConflict as error:
        raise HTTPException(status_code=409, detail="remote turn identity conflict") from error
    except RemoteAgentTimeout as error:
        raise HTTPException(status_code=504, detail="remote outcome unknown; retry the same turn ID") from error
    except RemoteAgentError as error:
        raise HTTPException(status_code=502, detail="remote Agent unavailable or invalid reply") from error
    except ValueError as error:
        raise HTTPException(status_code=422, detail="remote turn exceeds the contract") from error
    if receipt.status in ("queued", "running"):
        response.status_code = 202
    return {"runId": receipt.run_id, "sessionId": model.sessionId, "turnId": str(model.turnId),
            "status": receipt.status, "message": receipt.text}
