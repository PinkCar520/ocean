import unittest
import os
from unittest.mock import patch
from fastapi.testclient import TestClient
from main import app

class InferenceContract(unittest.TestCase):
    def test_health(self):
        self.assertEqual(TestClient(app).get("/").status_code, 200)

    @patch("routers.embedding.generate_embedding", return_value=[0.1] * 1536)
    def test_embedding_contract(self, generate):
        response = TestClient(app).post("/api/internal/embedding", json={"text": "test"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.json()["embedding"]), 1536)
        generate.assert_called_once_with("test")

    @patch("routers.embedding.generate_embedding")
    def test_invalid_embedding_is_not_published(self, generate):
        for vector in ([0.1] * 1024, ["0.1"] * 1536, [float("nan")] * 1536, [1e100] * 1536):
            with self.subTest(vector_type=type(vector[0])):
                generate.return_value = vector
                response = TestClient(app).post("/api/internal/embedding", json={"text": "test"})
                self.assertEqual(response.status_code, 502)
                self.assertEqual(response.json(), {"detail": "Embedding provider failed"})

    @patch("routers.embedding.generate_embedding", side_effect=RuntimeError("private provider details"))
    def test_provider_failure_does_not_disclose_details(self, generate):
        response = TestClient(app).post("/api/internal/embedding", json={"text": "test"})
        self.assertEqual(response.status_code, 502)
        self.assertNotIn("private provider details", response.text)

    @patch.dict(os.environ, {"DEEPSEEK_API_KEY": "chat-only", "OPENAI_API_KEY": "openai-only",
                             "SPEECH_API_KEY": "old-stt"}, clear=True)
    @patch("routers.audio.httpx.Client")
    def test_speech_does_not_borrow_other_credentials(self, client):
        response = TestClient(app).post("/api/internal/audio/transcriptions/chunk",
            files={"file": ("audio.wav", b"fixture", "audio/wav")})
        self.assertEqual(response.status_code, 503)
        client.assert_not_called()

    @patch.dict(os.environ, {"ELEVENLABS_API_KEY": "speech-key"}, clear=True)
    @patch("routers.audio.httpx.Client")
    def test_speech_provider_contract_and_failure(self, client):
        post = client.return_value.__enter__.return_value.post
        post.return_value.json.return_value = {"text": " hello "}
        http = TestClient(app)
        files = {"file": ("audio.wav", b"fixture", "audio/wav")}
        response = http.post("/api/internal/audio/transcriptions/chunk", files=files)
        self.assertEqual(response.json(), {"success": True, "text": "hello"})
        client.assert_called_once_with(timeout=80.0, follow_redirects=False)
        post.assert_called_once_with("https://api.elevenlabs.io/v1/speech-to-text",
            headers={"xi-api-key": "speech-key"},
            data={"model_id": "scribe_v3", "tag_audio_events": "false", "timestamps_granularity": "none"},
            files=files)
        post.return_value.json.return_value = {"text": 42}
        response = http.post("/api/internal/audio/transcriptions/chunk", files=files)
        self.assertEqual(response.status_code, 502)
        post.side_effect = RuntimeError("private provider details")
        response = http.post("/api/internal/audio/transcriptions/chunk", files=files)
        self.assertEqual(response.status_code, 502)
        self.assertEqual(response.json(), {"detail": "Speech provider failed"})
