import os
import joblib
import logging
from typing import Dict, Any, Optional
from datetime import datetime

from sklearn.dummy import DummyClassifier, DummyRegressor
import numpy as np

logger = logging.getLogger("ml-service")

MODEL_NAMES = [
    "readmission", "noshow", "los", "deterioration", "revenue",
    "fraud", "wound", "outbreak", "churn", "demand"
]

MODEL_DIR = os.environ.get("ML_MODEL_DIR", os.path.join(os.path.dirname(os.path.dirname(__file__)), "model_store"))


class ModelManager:
    def __init__(self):
        self.models: Dict[str, Any] = {}
        self.model_meta: Dict[str, Dict] = {}
        self.handlers: Dict[str, Any] = {}

    def load_all(self):
        os.makedirs(MODEL_DIR, exist_ok=True)

        from models.readmission import ReadmissionHandler
        from models.noshow import NoshowHandler
        from models.los import LOSHandler
        from models.deterioration import DeteriorationHandler
        from models.revenue import RevenueHandler
        from models.fraud import FraudHandler
        from models.wound import WoundHandler
        from models.outbreak import OutbreakHandler
        from models.churn import ChurnHandler
        from models.demand import DemandHandler

        handler_map = {
            "readmission": ReadmissionHandler,
            "noshow": NoshowHandler,
            "los": LOSHandler,
            "deterioration": DeteriorationHandler,
            "revenue": RevenueHandler,
            "fraud": FraudHandler,
            "wound": WoundHandler,
            "outbreak": OutbreakHandler,
            "churn": ChurnHandler,
            "demand": DemandHandler,
        }

        for name in MODEL_NAMES:
            model_path = os.path.join(MODEL_DIR, f"{name}_model.pkl")
            meta_path = os.path.join(MODEL_DIR, f"{name}_meta.pkl")

            handler_cls = handler_map[name]
            handler = handler_cls()

            if os.path.exists(model_path):
                try:
                    loaded_model = joblib.load(model_path)
                    loaded_meta = {}
                    if os.path.exists(meta_path):
                        loaded_meta = joblib.load(meta_path)

                    source = loaded_meta.get("source", "trained")
                    if source in ("bootstrap", "rule_based"):
                        self.models[name] = handler.create_fallback()
                        self.model_meta[name] = {"source": "fallback", "loaded_at": datetime.utcnow().isoformat()}
                        logger.info(f"Loaded {name}: bootstrap/rule_based model found, using rule-based fallback")
                    else:
                        if self._validate_model(name, loaded_model, handler):
                            self.models[name] = loaded_model
                            loaded_meta["loaded_at"] = datetime.utcnow().isoformat()
                            self.model_meta[name] = loaded_meta
                            logger.info(f"Loaded trained model: {name}")
                        else:
                            self.models[name] = handler.create_fallback()
                            self.model_meta[name] = {"source": "fallback", "loaded_at": datetime.utcnow().isoformat()}
                            logger.warning(f"Model {name} failed validation probe, using fallback")
                except Exception as e:
                    logger.warning(f"Failed to load {name} model: {e}, using fallback")
                    self.models[name] = handler.create_fallback()
                    self.model_meta[name] = {"source": "fallback", "loaded_at": datetime.utcnow().isoformat()}
            else:
                self.models[name] = handler.create_fallback()
                self.model_meta[name] = {"source": "fallback", "loaded_at": datetime.utcnow().isoformat()}
                logger.info(f"No trained model for {name}, using rule-based fallback")

            self.handlers[name] = handler

    def _validate_model(self, name: str, model: Any, handler: Any) -> bool:
        try:
            test_features = {}
            result = handler.predict(model, test_features, False)
            return isinstance(result, dict)
        except Exception as e:
            logger.warning(f"Validation probe failed for {name}: {e}")
            return False

    def predict(self, model_name: str, features: Dict[str, Any], org_id: int, branch_id: int) -> Dict[str, Any]:
        if model_name not in self.handlers:
            raise ValueError(f"Unknown model: {model_name}. Available: {list(self.handlers.keys())}")

        handler = self.handlers[model_name]
        model = self.models.get(model_name)
        meta = self.model_meta.get(model_name, {})
        is_fallback = meta.get("source") == "fallback"

        result = handler.predict(model, features, is_fallback)
        result["model_name"] = model_name
        result["model_source"] = meta.get("source", "unknown")
        result["org_id"] = org_id
        result["branch_id"] = branch_id

        return result

    def get_status(self) -> Dict[str, Any]:
        status = {}
        for name in MODEL_NAMES:
            meta = self.model_meta.get(name, {})
            status[name] = {
                "loaded": name in self.models,
                "source": meta.get("source", "not_loaded"),
                "loaded_at": meta.get("loaded_at"),
                "version": meta.get("version", "1.0"),
            }
        return status
