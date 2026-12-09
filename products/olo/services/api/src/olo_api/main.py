from contextlib import asynccontextmanager
import hmac
import os

from fastapi import FastAPI, Header, HTTPException, Response

from .migrations import apply_migrations
from .models import (
    ActionCreateModel,
    ActionResultModel,
    CapabilityModel,
    IntentModel,
    ObservationModel,
    PermissionDecisionModel,
    VoiceTurnModel,
    RemoteVoiceTurnModel,
)
from .repository import (
    InMemoryControlPlaneRepository,
    PostgresControlPlaneRepository,
    RepositoryConflict,
    RepositoryNotFound,
    RepositoryPermissionDenied,
    build_repository,
)

from .voice_capture_host import CaptureOnlyAgentHost
from .gateway_agent_host import (
    GatewayAgentHost, RemoteAgentConflict, RemoteAgentError, RemoteAgentTimeout,
)
from .voice_pipeline import VoiceTurn

repository = build_repository()


@asynccontextmanager
async def lifespan(_app: FastAPI):
    if isinstance(repository, PostgresControlPlaneRepository):
        apply_migrations(repository.database_url)
    yield


app = FastAPI(title="OLO Control Plane API", version="0.1.0", lifespan=lifespan)


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok", "repository": type(repository).__name__}


@app.post("/v1/observations", status_code=201)
def ingest_observation(
    model: ObservationModel,
    response: Response,
    idempotency_key: str = Header(alias="Idempotency-Key"),
) -> dict[str, object]:
    try:
        identifier, created = repository.ingest_observation(model, idempotency_key)
    except RepositoryConflict as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    if not created:
        response.status_code = 200
    return {"id": identifier, "created": created}


@app.get("/v1/context/views/current")
def current_context(subjectId: str) -> dict[str, object]:
    return repository.current_context(subjectId)


@app.post("/v1/intents", status_code=201)
def create_intent(
    model: IntentModel,
    response: Response,
    idempotency_key: str = Header(alias="Idempotency-Key"),
) -> dict[str, object]:
    try:
        task, created = repository.create_intent(model, idempotency_key)
    except RepositoryConflict as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    if not created:
        response.status_code = 200
    return {"id": task["id"], "status": task["status"], "created": created}


@app.get("/v1/tasks/{task_id}")
def get_task(task_id: str) -> dict[str, object]:
    try:
        return repository.get_task(task_id)
    except RepositoryNotFound as error:
        raise HTTPException(status_code=404, detail=str(error)) from error


@app.post("/v1/bodies/{body_id}/capabilities", status_code=201)
def register_capability(body_id: str, model: CapabilityModel) -> dict[str, object]:
    repository.register_capability(body_id, model)
    return {"bodyId": body_id, "capability": model.capability, "available": True}


@app.post("/v1/plans/{plan_id}/decisions")
def decide_plan(plan_id: str, model: PermissionDecisionModel) -> dict[str, object]:
    try:
        repository.decide_plan(plan_id, model)
    except RepositoryConflict as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    return {
        "planId": plan_id,
        "planRevision": model.planRevision,
        "decision": model.decision,
        "reason": model.reason,
    }


@app.post("/v1/actions", status_code=201)
def create_action(
    model: ActionCreateModel,
    response: Response,
    idempotency_key: str = Header(alias="Idempotency-Key"),
) -> dict[str, object]:
    if idempotency_key != model.requestId:
        raise HTTPException(status_code=400, detail="idempotency key must equal requestId")
    try:
        action, created = repository.create_action(model)
    except RepositoryPermissionDenied as error:
        raise HTTPException(status_code=403, detail=str(error)) from error
    except RepositoryNotFound as error:
        raise HTTPException(status_code=404, detail=str(error)) from error
    except RepositoryConflict as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    if not created:
        response.status_code = 200
    return {**action, "created": created}


@app.post("/v1/actions/{action_id}/results")
def record_action_result(action_id: str, model: ActionResultModel) -> dict[str, object]:
    try:
        return repository.transition_action(action_id, model)
    except RepositoryNotFound as error:
        raise HTTPException(status_code=404, detail=str(error)) from error
    except RepositoryConflict as error:
        raise HTTPException(status_code=409, detail=str(error)) from error


@app.get("/v1/actions/{action_id}/receipt")
def get_action_receipt(action_id: str) -> dict[str, object]:
    try:
        return repository.action_receipt(action_id)
    except RepositoryNotFound as error:
        raise HTTPException(status_code=404, detail=str(error)) from error


def reset_in_memory_repository_for_testing() -> None:
    if not isinstance(repository, InMemoryControlPlaneRepository):
        raise TypeError("test reset is only available for the in-memory repository")
    repository.reset()


@app.post("/v1/voice/turns", status_code=202)
async def capture_voice_turn(
    model: VoiceTurnModel,
    voice_capture_token: str | None = Header(default=None, alias="X-OLO-Voice-Token"),
) -> dict[str, object]:
    """Capture a final transcript, not an authorization or execution request.

    A deployment token is bound to one explicitly provisioned subject/body
    pair. The request cannot choose another identity. Transport protection
    and access control for other Control Plane endpoints remain required.
    """
    expected_token = os.environ.get("OLO_VOICE_CAPTURE_TOKEN")
    expected_subject = os.environ.get("OLO_VOICE_CAPTURE_SUBJECT_ID")
    expected_body = os.environ.get("OLO_VOICE_CAPTURE_BODY_ID")
    if not all(value and value.strip() and "\x00" not in value
               for value in (expected_token, expected_subject, expected_body)):
        raise HTTPException(status_code=503, detail="voice capture is not configured")
    # compare_digest(str, str) rejects non-ASCII input; compare encoded bytes.
    if not voice_capture_token or not hmac.compare_digest(
        voice_capture_token.encode("utf-8"), expected_token.encode("utf-8")
    ):
        raise HTTPException(status_code=401, detail="invalid voice capture credentials")
    if model.subjectId != expected_subject or model.sourceBodyId != expected_body:
        raise HTTPException(status_code=403, detail="voice capture identity is not authorized")
    try:
        reply = await CaptureOnlyAgentHost(repository).respond(VoiceTurn(
            subject_id=model.subjectId,
            session_id=model.sessionId,
            source_body_id=model.sourceBodyId,
            transcript=model.transcript,
        ))
    except RepositoryConflict as error:
        raise HTTPException(status_code=409, detail=str(error)) from error
    return {"sessionId": reply.session_id, "taskId": reply.task_id, "status": "captured", "message": reply.text}


@app.post("/v1/agent/turns")
async def remote_agent_turn(
    model: RemoteVoiceTurnModel,
    response: Response,
    agent_token: str | None = Header(default=None, alias="X-OLO-Agent-Token"),
) -> dict[str, object]:
    """Explicit remote text Agent, never called by the capture-only endpoint."""
    token = os.environ.get("OLO_REMOTE_AGENT_TOKEN")
    subject = os.environ.get("OLO_VOICE_CAPTURE_SUBJECT_ID")
    body = os.environ.get("OLO_VOICE_CAPTURE_BODY_ID")
    url = os.environ.get("OLO_REMOTE_AGENT_GATEWAY_URL")
    key = os.environ.get("OLO_REMOTE_AGENT_API_KEY")
    if not all(value and value.strip() and "\x00" not in value
               for value in (token, subject, body, url, key)) or token == os.environ.get("OLO_VOICE_CAPTURE_TOKEN"):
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
