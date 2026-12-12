from fastapi import APIRouter, UploadFile, File, HTTPException
import logging
import os
from pathlib import Path
import httpx

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/internal/audio", tags=["audio"])
MAX_AUDIO_BYTES = 24 * 1024 * 1024
SUPPORTED_EXTENSIONS = {".wav", ".mp3", ".m4a", ".mp4", ".webm", ".ogg", ".flac"}


@router.post("/transcriptions/chunk")
def transcribe_audio_chunk(file: UploadFile = File(...)):
    # Internal compatibility route; same server-owned ElevenLabs protocol.
    api_key = (os.getenv("ELEVENLABS_API_KEY") or "").strip()
    base_url = (os.getenv("ELEVENLABS_BASE_URL") or "https://api.elevenlabs.io/v1").rstrip("/")
    if not api_key:
        raise HTTPException(status_code=503, detail="Speech provider is not configured")

    data = file.file.read(MAX_AUDIO_BYTES + 1)
    if not data or len(data) > MAX_AUDIO_BYTES:
        raise HTTPException(status_code=400, detail="Audio must be non-empty and at most 24 MiB")
    ext = Path(file.filename or "").suffix.lower()
    if ext not in SUPPORTED_EXTENSIONS:
        ext = ".webm"
    try:
        with httpx.Client(timeout=80.0, follow_redirects=False) as client:
            response = client.post(
                base_url + "/speech-to-text",
                headers={"xi-api-key": api_key},
                data={"model_id": os.getenv("ELEVENLABS_STT_MODEL") or "scribe_v3",
                      "tag_audio_events": "false", "timestamps_granularity": "none"},
                files={"file": ("audio" + ext, data, file.content_type or "audio/webm")},
            )
            response.raise_for_status()
            transcript = response.json()
        if not isinstance(transcript.get("text"), str):
            raise ValueError("Invalid transcription response")
        return {"success": True, "text": transcript["text"].strip()}
    except Exception:
        logger.warning("Speech provider failed or returned invalid output")
        raise HTTPException(status_code=502, detail="Speech provider failed") from None
