from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
import logging
import math

logger = logging.getLogger(__name__)
from embedding import generate_embedding

# 第 4 条收敛：Python 仅保留无状态计算 Job（Embedding / 音频转写），不再持有业务 ORM。
# 本端点供 NestJS SkillResolver 做语义兜底匹配时调用（返回 1536 维向量）。
router = APIRouter(prefix="/api/internal/embedding", tags=["embedding"])

class EmbeddingRequest(BaseModel):
    text: str

class EmbeddingResponse(BaseModel):
    embedding: list[float]

@router.post("", response_model=EmbeddingResponse)
def create_embedding(request: EmbeddingRequest):
    try:
        vector = generate_embedding(request.text)
        if (not isinstance(vector, list) or len(vector) != 1536
                or any(type(component) not in (int, float)
                       or not math.isfinite(component) or abs(component) > 3.4028234663852886e38
                       for component in vector)):
            raise ValueError("Invalid persisted embedding")
        return EmbeddingResponse(embedding=vector)
    except Exception:
        logger.warning("Embedding provider failed or returned an invalid vector")
        raise HTTPException(status_code=502, detail="Embedding provider failed") from None
