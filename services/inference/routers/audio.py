from fastapi import APIRouter, UploadFile, File, HTTPException
import logging
import os
from pathlib import Path
from openai import OpenAI

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/internal/audio", tags=["audio"])
MAX_AUDIO_BYTES = 24 * 1024 * 1024
SUPPORTED_EXTENSIONS = {".wav", ".mp3", ".m4a", ".mp4", ".webm", ".ogg", ".flac"}


@router.post("/transcriptions/chunk")
def transcribe_audio_chunk(file: UploadFile = File(...)):
    # Sync handler: FastAPI runs blocking SDK I/O in its worker thread pool.
    # Bound the read and pass bytes directly; no orphaned temporary file.
    dedicated = bool(os.getenv("SPEECH_API_KEY") or os.getenv("SPEECH_BASE_URL"))
    api_key = os.getenv("SPEECH_API_KEY" if dedicated else "OPENAI_API_KEY")
    base_url = os.getenv("SPEECH_BASE_URL" if dedicated else "OPENAI_BASE_URL") or "https://api.openai.com/v1"
    if not api_key:
        raise HTTPException(status_code=503, detail="Speech provider is not configured")

    data = file.file.read(MAX_AUDIO_BYTES + 1)
    if not data or len(data) > MAX_AUDIO_BYTES:
        raise HTTPException(status_code=400, detail="Audio must be non-empty and at most 24 MiB")
    ext = Path(file.filename or "").suffix.lower()
    if ext not in SUPPORTED_EXTENSIONS:
        ext = ".webm"
    try:
        with OpenAI(api_key=api_key, base_url=base_url, timeout=80.0, max_retries=0) as client:
            transcript = client.audio.transcriptions.create(
                model=os.getenv("SPEECH_MODEL") or "whisper-1",
                file=("audio" + ext, data, file.content_type or "audio/webm"),
                temperature=0.0,
            )
        if not isinstance(transcript.text, str):
            raise ValueError("Invalid transcription response")
        return {"success": True, "text": transcript.text.strip()}
    except Exception:
        logger.warning("Speech provider failed or returned invalid output")
        raise HTTPException(status_code=502, detail="Speech provider failed") from None
