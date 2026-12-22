"""Embedding generation and vector similarity search for clinical documents.

Embeddings are generated via the configured local OpenAI-compatible embedding endpoint
(e.g. Ollama nomic-embed-text or dedicated vLLM embedding server) rather than a cloud API.
"""

import json
import logging
import math
import os
from urllib.parse import urlparse

import requests

# Initial values from environment; functions also read os.getenv dynamically so runtime overrides work.
VLLM_EMBEDDING_URL = os.getenv("VLLM_EMBEDDING_URL", "").rstrip("/")
VLLM_EMBEDDING_MODEL = os.getenv("VLLM_EMBEDDING_MODEL", "")
VLLM_API_KEY = os.getenv("VLLM_API_KEY", "")


def _cfg():
    url = (os.getenv("VLLM_EMBEDDING_URL") or VLLM_EMBEDDING_URL or "").rstrip("/")
    model = os.getenv("VLLM_EMBEDDING_MODEL") or VLLM_EMBEDDING_MODEL or ""
    key = os.getenv("VLLM_API_KEY") or VLLM_API_KEY or ""
    return url, model, key


def _proxies_for(url: str):
    host = (urlparse(url).hostname or "").lower()
    if host in ("localhost", "127.0.0.1") or host.startswith(("192.168.", "10.", "172.16.", "172.17.", "172.18.")):
        return {"http": None, "https": None}
    return None


def generate_embeddings_batch(texts: list[str], *, timeout: int = 30) -> list[list[float] | None]:
    """Return float vectors for a batch of texts using OpenAI-compatible /embeddings."""
    cleaned = [(t or "").strip() for t in texts]
    if not cleaned:
        return []
    url, model, key = _cfg()
    if not url or not model:
        logging.getLogger(__name__).warning("Embeddings not configured: set VLLM_EMBEDDING_URL and VLLM_EMBEDDING_MODEL")
        return [None] * len(cleaned)

    headers = {"Content-Type": "application/json"}
    if key:
        headers["Authorization"] = f"Bearer {key}"
    proxies = _proxies_for(url)

    for attempt in (0, 1):
        try:
            resp = requests.post(
                f"{url}/embeddings",
                json={"model": model, "input": cleaned},
                headers=headers,
                proxies=proxies,
                timeout=timeout,
            )
            resp.raise_for_status()
            data = resp.json().get("data", [])
            by_idx = {int(d.get("index", i)): d.get("embedding") for i, d in enumerate(data)}
            return [list(by_idx[i]) if by_idx.get(i) else None for i in range(len(cleaned))]
        except Exception as exc:
            if attempt == 0:
                continue
            logging.getLogger(__name__).warning("Embedding batch request failed: %s", exc)
            return [None] * len(cleaned)
    return [None] * len(cleaned)


def generate_embedding(text: str):
    """Return a float vector for the given text, or None if embeddings are unavailable."""
    text = (text or "").strip()
    if not text:
        return None
    return generate_embeddings_batch([text])[0]


def cosine_similarity(vector_a, vector_b) -> float:
    if not vector_a or not vector_b or len(vector_a) != len(vector_b):
        return 0.0
    dot = sum(a * b for a, b in zip(vector_a, vector_b))
    norm_a = math.sqrt(sum(a * a for a in vector_a))
    norm_b = math.sqrt(sum(b * b for b in vector_b))
    if norm_a == 0 or norm_b == 0:
        return 0.0
    return dot / (norm_a * norm_b)


def encode_vector(vector) -> str:
    return json.dumps(vector, separators=(",", ":"))


def decode_vector(raw):
    if not raw:
        return None
    try:
        return json.loads(raw)
    except (TypeError, ValueError):
        return None
