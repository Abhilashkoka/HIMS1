"""
Multi-provider LLM adapter layer.

The Node api-server resolves each AI task to a concrete `{provider, model}` (and,
for the operator's local provider, a `base_url` / `api_key`) and forwards that to
this service. This module executes the call against the right provider with a
single unified `complete()` entry point that supports optional image input.

Cloud credentials come from environment variables provisioned by Replit AI
Integrations (see app/config.py). The `local` provider's endpoint + key are
supplied per-request by the caller.

Adapters degrade gracefully: a provider that lacks credentials or whose SDK is
not installed raises a clear `ProviderError`, which the route turns into a 502 so
the Node side can log it and (where configured) fall back.
"""
import base64
import json
import re
from typing import Any, Dict, List, Optional

import httpx

from app import config

# OpenAI SDK is always present (used for openai / openrouter / local — all
# OpenAI-compatible). Gemini and Anthropic SDKs are imported lazily so the
# service still boots if they are not installed.
from openai import OpenAI


class ProviderError(Exception):
    pass


# ─────────────────────────── image normalization ───────────────────────────

_DATA_URL_RE = re.compile(r"^data:(?P<mime>[^;]+);base64,(?P<data>.+)$", re.DOTALL)


class NormalizedImage:
    """An image normalized to both a data URL and its raw base64 + mime parts."""

    def __init__(self, *, data_url: str, mime_type: str, b64: Optional[str], http_url: Optional[str]):
        self.data_url = data_url
        self.mime_type = mime_type
        self.b64 = b64
        self.http_url = http_url


def _normalize_image(img: Dict[str, Any]) -> NormalizedImage:
    """
    Accepts {url|data, mime_type?}. `data` may be a data: URL or bare base64.
    `url` may be a data: URL or an http(s) URL. http(s) URLs are fetched so every
    provider (including those that only accept inline bytes) can be served.
    """
    mime = img.get("mime_type") or "image/jpeg"
    raw = img.get("data")
    url = img.get("url")

    if raw:
        m = _DATA_URL_RE.match(raw)
        if m:
            mime = m.group("mime")
            b64 = m.group("data")
        else:
            b64 = raw
        return NormalizedImage(data_url=f"data:{mime};base64,{b64}", mime_type=mime, b64=b64, http_url=None)

    if url:
        m = _DATA_URL_RE.match(url)
        if m:
            mime = m.group("mime")
            b64 = m.group("data")
            return NormalizedImage(data_url=url, mime_type=mime, b64=b64, http_url=None)
        # Remote URL — fetch bytes so inline-only providers can use it too.
        try:
            resp = httpx.get(url, timeout=20.0, follow_redirects=True)
            resp.raise_for_status()
            mime = resp.headers.get("content-type", mime).split(";")[0]
            b64 = base64.b64encode(resp.content).decode("ascii")
            return NormalizedImage(data_url=f"data:{mime};base64,{b64}", mime_type=mime, b64=b64, http_url=url)
        except Exception as e:  # noqa: BLE001
            raise ProviderError(f"Failed to fetch image URL: {e}") from e

    raise ProviderError("Image entry must include 'url' or 'data'")


def _normalize_images(images: Optional[List[Dict[str, Any]]]) -> List[NormalizedImage]:
    return [_normalize_image(i) for i in (images or [])]


# ─────────────────────────── OpenAI-compatible ───────────────────────────

def _openai_compatible_complete(
    *,
    base_url: str,
    api_key: str,
    model: str,
    system_prompt: str,
    user_message: str,
    images: List[NormalizedImage],
    json_mode: bool,
    temperature: float,
) -> str:
    if not base_url or not api_key:
        raise ProviderError("Provider credentials are not configured")
    client = OpenAI(base_url=base_url, api_key=api_key)

    if images:
        content: List[Dict[str, Any]] = [{"type": "text", "text": user_message}]
        for im in images:
            content.append({"type": "image_url", "image_url": {"url": im.data_url}})
        user_content: Any = content
    else:
        user_content = user_message

    kwargs: Dict[str, Any] = {
        "model": model,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_content},
        ],
        "temperature": temperature,
    }
    if json_mode:
        kwargs["response_format"] = {"type": "json_object"}
    try:
        response = client.chat.completions.create(**kwargs)
    except Exception as e:  # noqa: BLE001
        raise ProviderError(str(e)) from e
    return response.choices[0].message.content or ""


# ─────────────────────────── Gemini ───────────────────────────

def _gemini_complete(
    *,
    model: str,
    system_prompt: str,
    user_message: str,
    images: List[NormalizedImage],
    json_mode: bool,
    temperature: float,
) -> str:
    if not config.GEMINI_API_KEY:
        raise ProviderError("Gemini credentials are not configured")
    try:
        from google import genai
        from google.genai import types
    except ImportError as e:
        raise ProviderError("google-genai SDK is not installed") from e

    client_kwargs: Dict[str, Any] = {"api_key": config.GEMINI_API_KEY}
    if config.GEMINI_BASE_URL:
        client_kwargs["http_options"] = types.HttpOptions(base_url=config.GEMINI_BASE_URL)
    client = genai.Client(**client_kwargs)

    parts: List[Any] = [types.Part.from_text(text=user_message)]
    for im in images:
        if im.b64 is not None:
            parts.append(types.Part.from_bytes(data=base64.b64decode(im.b64), mime_type=im.mime_type))

    cfg = types.GenerateContentConfig(
        system_instruction=system_prompt,
        temperature=temperature,
        response_mime_type="application/json" if json_mode else None,
    )
    try:
        response = client.models.generate_content(
            model=model,
            contents=[types.Content(role="user", parts=parts)],
            config=cfg,
        )
    except Exception as e:  # noqa: BLE001
        raise ProviderError(str(e)) from e
    return response.text or ""


# ─────────────────────────── Anthropic ───────────────────────────

def _anthropic_complete(
    *,
    model: str,
    system_prompt: str,
    user_message: str,
    images: List[NormalizedImage],
    json_mode: bool,
    temperature: float,
) -> str:
    if not config.ANTHROPIC_API_KEY:
        raise ProviderError("Anthropic credentials are not configured")
    try:
        import anthropic
    except ImportError as e:
        raise ProviderError("anthropic SDK is not installed") from e

    client_kwargs: Dict[str, Any] = {"api_key": config.ANTHROPIC_API_KEY}
    if config.ANTHROPIC_BASE_URL:
        client_kwargs["base_url"] = config.ANTHROPIC_BASE_URL
    client = anthropic.Anthropic(**client_kwargs)

    blocks: List[Dict[str, Any]] = []
    for im in images:
        if im.b64 is not None:
            blocks.append({
                "type": "image",
                "source": {"type": "base64", "media_type": im.mime_type, "data": im.b64},
            })
    # Nudge JSON output since Anthropic has no response_format flag.
    text = user_message
    if json_mode:
        text += "\n\nRespond with a single valid JSON object and nothing else."
    blocks.append({"type": "text", "text": text})

    try:
        response = client.messages.create(
            model=model,
            max_tokens=1500,
            temperature=temperature,
            system=system_prompt,
            messages=[{"role": "user", "content": blocks}],
        )
    except Exception as e:  # noqa: BLE001
        raise ProviderError(str(e)) from e
    out = "".join(b.text for b in response.content if getattr(b, "type", None) == "text")
    return out


# ─────────────────────────── unified entry point ───────────────────────────

def complete(
    *,
    provider: str = config.DEFAULT_PROVIDER,
    model: str = config.DEFAULT_MODEL,
    system_prompt: str,
    user_message: str,
    images: Optional[List[Dict[str, Any]]] = None,
    json_mode: bool = False,
    temperature: float = 0.3,
    base_url: Optional[str] = None,
    api_key: Optional[str] = None,
) -> str:
    """Run a completion against `provider`/`model`, optionally with image input."""
    norm_images = _normalize_images(images)
    provider = (provider or config.DEFAULT_PROVIDER).lower()
    model = model or config.DEFAULT_MODEL

    if provider == "openai":
        return _openai_compatible_complete(
            base_url=config.OPENAI_BASE_URL, api_key=config.OPENAI_API_KEY,
            model=model, system_prompt=system_prompt, user_message=user_message,
            images=norm_images, json_mode=json_mode, temperature=temperature,
        )
    if provider == "openrouter":
        return _openai_compatible_complete(
            base_url=config.OPENROUTER_BASE_URL, api_key=config.OPENROUTER_API_KEY,
            model=model, system_prompt=system_prompt, user_message=user_message,
            images=norm_images, json_mode=json_mode, temperature=temperature,
        )
    if provider == "local":
        return _openai_compatible_complete(
            base_url=base_url or "", api_key=api_key or "not-needed",
            model=model, system_prompt=system_prompt, user_message=user_message,
            images=norm_images, json_mode=json_mode, temperature=temperature,
        )
    if provider == "gemini":
        return _gemini_complete(
            model=model, system_prompt=system_prompt, user_message=user_message,
            images=norm_images, json_mode=json_mode, temperature=temperature,
        )
    if provider == "anthropic":
        return _anthropic_complete(
            model=model, system_prompt=system_prompt, user_message=user_message,
            images=norm_images, json_mode=json_mode, temperature=temperature,
        )
    raise ProviderError(f"Unknown provider: {provider}")


def complete_json(
    *,
    provider: str = config.DEFAULT_PROVIDER,
    model: str = config.DEFAULT_MODEL,
    system_prompt: str,
    user_message: str,
    images: Optional[List[Dict[str, Any]]] = None,
    temperature: float = 0.3,
    base_url: Optional[str] = None,
    api_key: Optional[str] = None,
) -> dict:
    raw = complete(
        provider=provider, model=model, system_prompt=system_prompt,
        user_message=user_message, images=images, json_mode=True,
        temperature=temperature, base_url=base_url, api_key=api_key,
    )
    return _coerce_json(raw)


def _coerce_json(raw: str) -> dict:
    """Best-effort parse — some providers wrap JSON in prose or code fences."""
    raw = (raw or "").strip()
    if not raw:
        return {}
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        pass
    fenced = re.search(r"```(?:json)?\s*(\{.*\})\s*```", raw, re.DOTALL)
    if fenced:
        try:
            return json.loads(fenced.group(1))
        except json.JSONDecodeError:
            pass
    brace = re.search(r"\{.*\}", raw, re.DOTALL)
    if brace:
        try:
            return json.loads(brace.group(0))
        except json.JSONDecodeError:
            pass
    return {"raw": raw}
