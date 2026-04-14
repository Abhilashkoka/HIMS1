import os
import sys
import logging
from datetime import datetime

import numpy as np
import joblib
from sklearn.dummy import DummyClassifier, DummyRegressor
from sklearn.ensemble import IsolationForest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(name)s] %(levelname)s: %(message)s")
logger = logging.getLogger("ml-bootstrap")

MODEL_DIR = os.environ.get("ML_MODEL_DIR", os.path.join(os.path.dirname(os.path.dirname(__file__)), "model_store"))

FEATURE_DIMS = {
    "readmission": 8,
    "noshow": 7,
    "churn": 8,
    "los": 8,
    "revenue": 3,
    "demand": 3,
    "fraud": 9,
}


def bootstrap_models():
    os.makedirs(MODEL_DIR, exist_ok=True)

    classifiers = ["readmission", "noshow", "churn"]
    for name in classifiers:
        model_path = os.path.join(MODEL_DIR, f"{name}_model.pkl")
        meta_path = os.path.join(MODEL_DIR, f"{name}_meta.pkl")

        if os.path.exists(model_path):
            logger.info(f"{name}: model already exists, skipping")
            continue

        n_features = FEATURE_DIMS[name]
        X_dummy = np.random.rand(20, n_features)
        y_dummy = np.random.randint(0, 2, 20)
        model = DummyClassifier(strategy="prior")
        model.fit(X_dummy, y_dummy)

        joblib.dump(model, model_path)
        joblib.dump({
            "source": "bootstrap",
            "created_at": datetime.utcnow().isoformat(),
            "version": "bootstrap_v1",
            "n_features": n_features,
            "note": "Dummy model - will be replaced when training data is available",
        }, meta_path)
        logger.info(f"Bootstrapped {name} with DummyClassifier ({n_features} features)")

    regressors = ["los", "revenue", "demand"]
    for name in regressors:
        model_path = os.path.join(MODEL_DIR, f"{name}_model.pkl")
        meta_path = os.path.join(MODEL_DIR, f"{name}_meta.pkl")

        if os.path.exists(model_path):
            logger.info(f"{name}: model already exists, skipping")
            continue

        n_features = FEATURE_DIMS[name]
        X_dummy = np.random.rand(20, n_features)
        y_dummy = np.random.rand(20) * 10
        model = DummyRegressor(strategy="mean")
        model.fit(X_dummy, y_dummy)

        joblib.dump(model, model_path)
        joblib.dump({
            "source": "bootstrap",
            "created_at": datetime.utcnow().isoformat(),
            "version": "bootstrap_v1",
            "n_features": n_features,
            "note": "Dummy model - will be replaced when training data is available",
        }, meta_path)
        logger.info(f"Bootstrapped {name} with DummyRegressor ({n_features} features)")

    fraud_path = os.path.join(MODEL_DIR, "fraud_model.pkl")
    fraud_meta = os.path.join(MODEL_DIR, "fraud_meta.pkl")
    if not os.path.exists(fraud_path):
        n_features = FEATURE_DIMS["fraud"]
        X_dummy = np.random.rand(50, n_features) * 10000
        model = IsolationForest(n_estimators=50, contamination=0.05, random_state=42)
        model.fit(X_dummy)
        joblib.dump(model, fraud_path)
        joblib.dump({
            "source": "bootstrap",
            "created_at": datetime.utcnow().isoformat(),
            "version": "bootstrap_v1",
            "n_features": n_features,
            "note": "Bootstrap IsolationForest - will be retrained with real billing data",
        }, fraud_meta)
        logger.info(f"Bootstrapped fraud with IsolationForest ({n_features} features)")

    rule_based = ["deterioration", "wound", "outbreak"]
    for name in rule_based:
        meta_path = os.path.join(MODEL_DIR, f"{name}_meta.pkl")
        if not os.path.exists(meta_path):
            joblib.dump({
                "source": "rule_based",
                "created_at": datetime.utcnow().isoformat(),
                "version": "rule_v1",
                "note": f"{name} uses deterministic rule-based scoring - no ML model needed",
            }, meta_path)
            logger.info(f"{name}: rule-based only, saved metadata")

    logger.info("Bootstrap complete!")


if __name__ == "__main__":
    bootstrap_models()
