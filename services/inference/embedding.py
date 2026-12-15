import os
import logging
from threading import Lock
from openai import OpenAI

logger = logging.getLogger(__name__)

# Keep Skills' configured vector space independent from chat model selection.
# Legacy DEFAULT_AI_PROVIDER is accepted only for these embedding-capable
# transports, with credentials and endpoint from the same provider.
_PROVIDER_BASES = {
    "openai": "https://api.openai.com/v1",
    "dashscope": "https://dashscope.aliyuncs.com/compatible-mode/v1",
    "local": "http://localhost:11434/v1",
}


def _embedding_config():
    model = os.getenv("EMBEDDING_MODEL_NAME", "").strip()
    if not model or model == "text-embedding-v3":
        raise RuntimeError("A compatible indexed embedding model is required")
    key = os.getenv("EMBEDDING_API_KEY", "").strip()
    base = os.getenv("EMBEDDING_BASE_URL", "").strip()
    if key or base:
        if not key or not base:
            raise RuntimeError("Embedding endpoint and credentials must be configured together")
        return key, base, model

    provider = (os.getenv("EMBEDDING_PROVIDER") or
                os.getenv("DEFAULT_AI_PROVIDER") or "openai").strip().lower()
    if provider not in _PROVIDER_BASES:
        raise RuntimeError("Unsupported embedding provider")
    key = os.getenv(f"{provider.upper()}_API_KEY", "").strip()
    base = (os.getenv(f"{provider.upper()}_BASE_URL") or _PROVIDER_BASES[provider]).strip()
    if not key or not base:
        raise RuntimeError("Embedding provider is not configured")
    return key, base, model


class EmbeddingService:
    _instance = None
    _lock = Lock()

    def __init__(self, client, model):
        self._client = client
        self._model_name = model

    @classmethod
    def get_instance(cls):
        # Publish only a completely initialized adapter. Failed configuration
        # must not leave a permanently unusable singleton.
        with cls._lock:
            if cls._instance is None:
                key, base, model = _embedding_config()
                client = OpenAI(api_key=key, base_url=base, timeout=8.0, max_retries=0)
                cls._instance = cls(client, model)
                logger.info("Initialized Skills embedding adapter")
            return cls._instance

    def get_embedding(self, text: str) -> list[float]:
        response = self._client.embeddings.create(
            input=[text.replace("\n", " ")],
            model=self._model_name,
            dimensions=1536,
        )
        if len(response.data) != 1 or response.data[0].index != 0:
            raise ValueError("Invalid embedding response cardinality")
        return response.data[0].embedding


def generate_embedding(text: str) -> list[float]:
    return EmbeddingService.get_instance().get_embedding(text)
