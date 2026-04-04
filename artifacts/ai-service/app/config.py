import os

DATABASE_URL = os.environ.get("DATABASE_URL", "")
OPENAI_BASE_URL = os.environ.get("AI_INTEGRATIONS_OPENAI_BASE_URL", "")
OPENAI_API_KEY = os.environ.get("AI_INTEGRATIONS_OPENAI_API_KEY", "")
AI_SERVICE_PORT = int(os.environ.get("AI_SERVICE_PORT", "8090"))
