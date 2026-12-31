"""Explicit, text-only remote Agent Host for the existing Ocean durable Run API."""
from __future__ import annotations

import asyncio
import json
from dataclasses import dataclass
from urllib.parse import urlsplit
from uuid import UUID

import httpx

from .voice_pipeline import AgentReply, VoiceTurn

MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024
ACTIVE = {"queued", "running"}
TERMINAL = {"succeeded", "failed", "cancelled"}
BLOCKED = {"paused", "waiting_for_input", "waiting_for_approval"}


class RemoteAgentError(Exception):
    pass


class RemoteAgentConflict(RemoteAgentError):
    pass


class RemoteAgentTimeout(RemoteAgentError):
    pass


@dataclass(frozen=True, slots=True)
class RemoteRunReceipt:
    run_id: str
    status: str
    text: str | None = None


class GatewayAgentHost:
    """Only a provisioned server-side caller may select this Host.

    Reposting the identical explicit turn ID queries the existing Run, including
    after an unknown network outcome. No local fallback or generated retry ID.
    """

    def __init__(self, gateway_url: str, api_key: str, *,
                 transport: httpx.AsyncBaseTransport | None = None) -> None:
        parsed = urlsplit(gateway_url)
        if (not parsed.hostname or parsed.username is not None or parsed.password is not None
                or parsed.query or parsed.fragment or parsed.path not in ("", "/")
                or (parsed.scheme != "https" and not (
                    parsed.scheme == "http" and parsed.hostname in ("127.0.0.1", "::1")
                ))):
            raise ValueError("invalid remote Gateway origin")
        if not api_key.startswith("ocean_olo_") or not api_key.isascii() or not api_key.strip():
            raise ValueError("invalid remote Gateway credential")
        self.endpoint = gateway_url.rstrip("/") + "/api/runs/olo"
        self.api_key = api_key
        self.transport = transport

    @staticmethod
    def payload(turn: VoiceTurn) -> dict[str, str]:
        if turn.turn_id is None:
            raise ValueError("remote Agent requires an explicit stable turn ID")
        identity = {
            "subjectId": turn.subject_id, "sourceBodyId": turn.source_body_id,
            "sessionId": turn.session_id, "turnId": str(UUID(turn.turn_id)),
        }
        # JavaScript's string length counts UTF-16 code units.
        if any(len(value.encode("utf-16-le")) // 2 > 200 for value in identity.values()):
            raise ValueError("remote Agent identity exceeds the contract")
        if len(turn.transcript.encode("utf-16-le")) // 2 > 16000:
            raise ValueError("remote Agent transcript exceeds the contract")
        return {**identity, "transcript": turn.transcript}

    async def submit_or_poll(self, turn: VoiceTurn) -> RemoteRunReceipt:
        payload = self.payload(turn)
        try:
            async with asyncio.timeout(12):
                async with httpx.AsyncClient(timeout=10.0, follow_redirects=False,
                                             trust_env=False, transport=self.transport) as client:
                    async with client.stream("POST", self.endpoint, json=payload,
                                             headers={"Authorization": "Bearer " + self.api_key}
                                             ) as response:
                        if response.status_code == 409:
                            raise RemoteAgentConflict("remote turn conflicts with an existing Run")
                        if response.status_code not in (200, 201):
                            raise RemoteAgentError("remote Gateway rejected the request")
                        data = bytearray()
                        async for chunk in response.aiter_bytes():
                            if len(data) + len(chunk) > MAX_SNAPSHOT_BYTES:
                                raise RemoteAgentError("remote Run snapshot exceeds the limit")
                            data.extend(chunk)
            snapshot = json.loads(data)
        except (TimeoutError, httpx.TimeoutException) as error:
            raise RemoteAgentTimeout("remote result unknown; retry the same turn ID") from error
        except (httpx.HTTPError, ValueError, UnicodeError) as error:
            raise RemoteAgentError("remote Gateway response unavailable or invalid") from error
        return self._receipt(snapshot, payload)

    @staticmethod
    def _receipt(snapshot: object, payload: dict[str, str]) -> RemoteRunReceipt:
        if not isinstance(snapshot, dict) or not isinstance(snapshot.get("run"), dict):
            raise RemoteAgentError("invalid remote Run snapshot")
        run = snapshot["run"]
        metadata = run.get("metadata")
        identity = {key: value for key, value in payload.items() if key != "transcript"}
        run_id, status = run.get("id"), run.get("status")
        if (not isinstance(run_id, str) or not run_id
                or not isinstance(status, str) or status not in ACTIVE | TERMINAL | BLOCKED
                or not isinstance(metadata, dict)
                or metadata.get("productProfile") != "olo"
                or metadata.get("oloTurn") != identity
                or metadata.get("nonInteractive") is not True
                or metadata.get("toolNames") != []
                or run.get("input") != payload["transcript"]
                or not isinstance(run.get("space"), dict) or run["space"].get("type") != "life"):
            raise RemoteAgentError("remote Run identity or product scope mismatch")
        events = snapshot.get("events")
        if not isinstance(events, list) or any(
            not isinstance(event, dict) or event.get("runId") != run_id for event in events
        ):
            raise RemoteAgentError("invalid remote Run events")
        if status != "succeeded":
            return RemoteRunReceipt(run_id, status)
        text = None
        completed = False
        for event in events:
            step = event.get("step")
            if event.get("type") == "tool.requested" or (
                isinstance(step, dict) and step.get("kind") in ("tool_call", "subagent", "approval")
            ):
                raise RemoteAgentError("unexpected tool or action in text-only Run")
            if (event.get("type") == "run.step_completed" and isinstance(step, dict)
                    and step.get("kind") == "model_call" and step.get("status") == "succeeded"
                    and step.get("runId") == run_id):
                output = step.get("output")
                text = output.get("text") if isinstance(output, dict) else None
            if event.get("type") == "run.status_changed" and event.get("status") == "succeeded":
                completed = True
        if not completed or not isinstance(text, str) or not text.strip():
            raise RemoteAgentError("completed remote Run has no committed text reply")
        return RemoteRunReceipt(run_id, status, text)

    async def respond(self, turn: VoiceTurn) -> AgentReply:
        run_id = None
        try:
            async with asyncio.timeout(25):
                while True:
                    receipt = await self.submit_or_poll(turn)
                    if run_id is not None and receipt.run_id != run_id:
                        raise RemoteAgentError("remote Run identity changed")
                    run_id = receipt.run_id
                    if receipt.status == "succeeded":
                        return AgentReply(receipt.text or "", turn.session_id, run_id=run_id)
                    if receipt.status not in ACTIVE:
                        raise RemoteAgentError("remote Run did not complete")
                    await asyncio.sleep(0.5)
        except TimeoutError as error:
            # This only bounds waiting. Do not claim the durable Run was cancelled.
            raise RemoteAgentTimeout("remote result unknown; retry the same turn ID") from error
