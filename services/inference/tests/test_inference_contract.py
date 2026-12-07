import unittest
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
