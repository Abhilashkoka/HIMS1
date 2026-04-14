import os

VISION_SERVICE_PORT = int(os.environ.get("VISION_SERVICE_PORT", "8099"))
MAX_IMAGE_SIZE = int(os.environ.get("MAX_IMAGE_SIZE", str(10 * 1024 * 1024)))
TESSERACT_CMD = os.environ.get("TESSERACT_CMD", "tesseract")
SUPPORTED_LANGUAGES = os.environ.get("TESSERACT_LANGS", "eng+tel+hin")
