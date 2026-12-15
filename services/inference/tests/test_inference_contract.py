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

class EmbeddingAdapterContract(unittest.TestCase):
    def setUp(self):
        from embedding import EmbeddingService
        self.service = EmbeddingService
        self.previous = EmbeddingService._instance
        EmbeddingService._instance = None
        self.addCleanup(setattr, EmbeddingService, "_instance", self.previous)

    @patch("embedding.OpenAI")
    def test_does_not_mix_chat_provider_endpoint_and_other_credentials(self, client):
        with patch.dict(os.environ, {
            "DEFAULT_AI_PROVIDER": "deepseek",
            "DEEPSEEK_BASE_URL": "https://chat.invalid/v1",
            "OPENAI_API_KEY": "unrelated",
            "EMBEDDING_MODEL_NAME": "text-embedding-3-small",
        }, clear=True):
            response = TestClient(app).post("/api/internal/embedding", json={"text": "test"})
            self.assertEqual(response.status_code, 502)
            client.assert_not_called()
            self.assertIsNone(self.service._instance)

    @patch("embedding.OpenAI")
    def test_rejects_incomplete_pair_then_recovers_without_poisoned_singleton(self, client):
        with patch.dict(os.environ, {
            "EMBEDDING_MODEL_NAME": "text-embedding-3-small",
            "EMBEDDING_BASE_URL": "https://embedding.invalid/v1",
            "OPENAI_API_KEY": "unrelated",
        }, clear=True):
            with self.assertRaises(RuntimeError):
                self.service.get_instance()
            client.assert_not_called()
            self.assertIsNone(self.service._instance)
            os.environ["EMBEDDING_API_KEY"] = "dedicated"
            instance = self.service.get_instance()
            self.assertIs(instance, self.service.get_instance())
            client.assert_called_once_with(api_key="dedicated",
                base_url="https://embedding.invalid/v1", timeout=8.0, max_retries=0)

    def test_actual_openai_sdk_wire_and_response_cardinality(self):
        import json
        import httpx
        from openai import OpenAI
        from embedding import EmbeddingService
        requests = []
        def respond(request):
            requests.append(request)
            data = [{"object": "embedding", "index": 0, "embedding": [0.1] * 1536}]
            if len(requests) > 1:
                data.append(data[0])
            return httpx.Response(200, json={"object": "list", "data": data,
                "model": "fixture-model", "usage": {"prompt_tokens": 1, "total_tokens": 1}})
        with httpx.Client(transport=httpx.MockTransport(respond)) as http:
            with OpenAI(api_key="fixture", base_url="https://embedding.invalid/v1",
                        http_client=http, max_retries=0) as client:
                service = EmbeddingService(client, "fixture-model")
                self.assertEqual(len(service.get_embedding("hello\nworld")), 1536)
                self.assertEqual(requests[0].url.path, "/v1/embeddings")
                self.assertEqual(requests[0].headers["authorization"], "Bearer fixture")
                self.assertEqual(json.loads(requests[0].content)["input"], ["hello world"])
                self.assertEqual(json.loads(requests[0].content)["model"], "fixture-model")
                self.assertEqual(json.loads(requests[0].content)["dimensions"], 1536)
                with self.assertRaises(ValueError):
                    service.get_embedding("second")
