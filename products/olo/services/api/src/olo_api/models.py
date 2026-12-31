from __future__ import annotations

from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

from .voice_pipeline import validate_voice_field


class VoiceTurnModel(BaseModel):
    """A final, already-transcribed utterance from a trusted device host."""
    model_config = ConfigDict(extra="forbid")
    subjectId: str = Field(min_length=1)
    sessionId: str = Field(min_length=1)
    sourceBodyId: str = Field(min_length=1)
    transcript: str = Field(min_length=1)

    @field_validator("subjectId", "sessionId", "sourceBodyId", "transcript")
    @classmethod
    def validate_voice_turn_field(cls, value: str) -> str:
        return validate_voice_field(value)


class RemoteVoiceTurnModel(VoiceTurnModel):
    """Separate explicit remote execution intent, never implicit capture."""
    subjectId: str = Field(min_length=1, max_length=200)
    sessionId: str = Field(min_length=1, max_length=200)
    sourceBodyId: str = Field(min_length=1, max_length=200)
    transcript: str = Field(min_length=1, max_length=16000)
    turnId: UUID
