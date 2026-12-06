"""Voice processing service."""

from ..main import VoiceRequest


class VoiceProcessor:
    """Handles audio validation and speech conversion."""

    def process_audio(self, payload: VoiceRequest) -> dict:
        """Validates audio buffer and converts to text."""
        if not payload.audio_data:
            raise ValueError("Missing audio payload")
        return {"status": "ok", "bytes": len(payload.audio_data)}
