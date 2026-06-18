"""
Thin compatibility layer over the multi-provider adapter (`providers.py`).

The historical `chat_completion` / `chat_completion_json` helpers keep their
signatures so the dozen existing routes don't change, but they now route through
the provider layer and accept optional `provider` / `model` overrides forwarded
by the Node resolver.
"""
import json
from typing import Any, Dict, List, Optional

from openai import OpenAI

from app import config
from app.services import providers

MODEL = config.DEFAULT_MODEL

# Shared OpenAI client retained for embeddings (text-embedding-3-small) and any
# legacy importers. Chat/vision completions go through the provider layer.
client = OpenAI(
    base_url=config.OPENAI_BASE_URL,
    api_key=config.OPENAI_API_KEY,
)


def chat_completion(
    system_prompt: str,
    user_message: str,
    temperature: float = 0.3,
    *,
    provider: str = config.DEFAULT_PROVIDER,
    model: str = config.DEFAULT_MODEL,
    images: Optional[List[Dict[str, Any]]] = None,
    base_url: Optional[str] = None,
    api_key: Optional[str] = None,
) -> str:
    return providers.complete(
        provider=provider,
        model=model,
        system_prompt=system_prompt,
        user_message=user_message,
        images=images,
        json_mode=False,
        temperature=temperature,
        base_url=base_url,
        api_key=api_key,
    )


def chat_completion_json(
    system_prompt: str,
    user_message: str,
    temperature: float = 0.3,
    *,
    provider: str = config.DEFAULT_PROVIDER,
    model: str = config.DEFAULT_MODEL,
    images: Optional[List[Dict[str, Any]]] = None,
    base_url: Optional[str] = None,
    api_key: Optional[str] = None,
) -> dict:
    return providers.complete_json(
        provider=provider,
        model=model,
        system_prompt=system_prompt,
        user_message=user_message,
        images=images,
        temperature=temperature,
        base_url=base_url,
        api_key=api_key,
    )
