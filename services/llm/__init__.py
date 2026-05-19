"""Camada de abstração de LLM providers para o Lumen.

Uso típico:

    from services.llm.factory import get_provider

    provider = get_provider()                # lê LLM_PROVIDER do env
    spec = provider.generate_dashboard(prompt, system_prompt)
    # `spec` é um DashboardSpec já validado por Pydantic
"""

from .spec import DashboardSpec, LLMUsage, GenerationResult
from .base import LLMProvider, LLMError

__all__ = [
    "DashboardSpec",
    "LLMUsage",
    "GenerationResult",
    "LLMProvider",
    "LLMError",
]
