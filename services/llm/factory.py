"""Factory que devolve o LLMProvider configurado via env."""

from __future__ import annotations

import os

from dotenv import load_dotenv

from .base import LLMError, LLMProvider


# Carrega .env uma vez ao importar a factory.
load_dotenv()


def get_provider(name: str | None = None) -> LLMProvider:
    """
    Retorna o provider configurado.

    - `name`: força um provider específico ("anthropic" | "openai"); se None,
      lê de `LLM_PROVIDER` no env (padrão: "anthropic").
    """
    provider_name = (name or os.getenv("LLM_PROVIDER", "anthropic")).strip().lower()

    if provider_name == "anthropic":
        from .anthropic_provider import AnthropicProvider
        return AnthropicProvider()
    if provider_name == "openai":
        from .openai_provider import OpenAIProvider
        return OpenAIProvider()

    raise LLMError(f"LLM_PROVIDER inválido: '{provider_name}' (use 'anthropic' ou 'openai')")
