"""FastAPI backend entry point for Orchid Python fixture."""

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel
from typing import Optional
from .services.voice_service import VoiceProcessor

app = FastAPI()


class ChatRequest(BaseModel):
    message: str


class VoiceRequest(BaseModel):
    """Represents a voice transcription and synthesis request."""
    audio_data: Optional[str] = None
    sample_rate: int = 16000


@app.post("/chat")
async def chat_endpoint(
    request: ChatRequest,
) -> dict:
    """Processes incoming chat text requests."""
    if not request.message:
        raise HTTPException(status_code=400, detail="Empty message")
    return {"reply": request.message}


@app.post("/voice")
async def voice_endpoint(request: VoiceRequest) -> dict:
    """Routes incoming audio payloads to VoiceProcessor."""
    processor = VoiceProcessor()
    return processor.process_audio(request)
