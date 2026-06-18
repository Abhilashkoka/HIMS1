import os

DATABASE_URL = os.environ.get("DATABASE_URL", "")

# OpenAI (default provider) via Replit AI Integrations.
OPENAI_BASE_URL = os.environ.get("AI_INTEGRATIONS_OPENAI_BASE_URL", "")
OPENAI_API_KEY = os.environ.get("AI_INTEGRATIONS_OPENAI_API_KEY", "")

# Additional cloud providers via Replit AI Integrations. Each may be absent;
# the provider adapter raises a clear error if it is called without creds.
GEMINI_BASE_URL = os.environ.get("AI_INTEGRATIONS_GEMINI_BASE_URL", "")
GEMINI_API_KEY = os.environ.get("AI_INTEGRATIONS_GEMINI_API_KEY", "")

ANTHROPIC_BASE_URL = os.environ.get("AI_INTEGRATIONS_ANTHROPIC_BASE_URL", "")
ANTHROPIC_API_KEY = os.environ.get("AI_INTEGRATIONS_ANTHROPIC_API_KEY", "")

OPENROUTER_BASE_URL = os.environ.get("AI_INTEGRATIONS_OPENROUTER_BASE_URL", "")
OPENROUTER_API_KEY = os.environ.get("AI_INTEGRATIONS_OPENROUTER_API_KEY", "")

AI_SERVICE_PORT = int(os.environ.get("AI_SERVICE_PORT", "8090"))

# Default model used when the caller (Node resolver) does not specify one.
DEFAULT_MODEL = "gpt-4o"
DEFAULT_PROVIDER = "openai"
