import os
import sys
import json
import logging
from datetime import datetime
from typing import Optional, Dict, Any

import numpy as np
import pandas as pd
import joblib
import psycopg2
from sklearn.ensemble import GradientBoostingClassifier, GradientBoostingRegressor, RandomForestClassifier, IsolationForest
from sklearn.model_selection import train_test_split
from sklearn.metrics import accuracy_score, f1_score, mean_absolute_error, r2_score

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(name)s] %(levelname)s: %(message)s")
logger = logging.getLogger("ml-training")

MODEL_DIR = os.environ.get("ML_MODEL_DIR", os.path.join(os.path.dirname(os.path.dirname(__file__)), "model_store"))
DATABASE_URL = os.environ.get("DATABASE_URL", "")

MIN_SAMPLES = {
    "readmission": 200,
    "noshow": 200,
    "los": 200,
    "deterioration": 100,
    "revenue": 90,
    "fraud": 500,
    "wound": 100,
    "outbreak": 100,
    "churn": 50,
    "demand": 100,
}


def get_db_connection():
    if not DATABASE_URL:
        logger.warning("DATABASE_URL not set, skipping database-based training")
        return None
    try:
        return psycopg2.connect(DATABASE_URL)
    except Exception as e:
        logger.error(f"Database connection failed: {e}")
        return None


def save_model(name: str, model: Any, metrics: Dict[str, Any]):
    os.makedirs(MODEL_DIR, exist_ok=True)
    model_path = os.path.join(MODEL_DIR, f"{name}_model.pkl")
    meta_path = os.path.join(MODEL_DIR, f"{name}_meta.pkl")

    joblib.dump(model, model_path)
    meta = {
        "source": "trained",
        "trained_at": datetime.utcnow().isoformat(),
        "version": datetime.utcnow().strftime("%Y%m%d_%H%M%S"),
        "metrics": metrics,
    }
    joblib.dump(meta, meta_path)
    logger.info(f"Saved model {name} with metrics: {metrics}")


def train_readmission(conn) -> bool:
    query = """
        SELECT
            p.id as patient_id,
            EXTRACT(YEAR FROM AGE(COALESCE(p.created_at, NOW()))) as age,
            a.diagnosis,
            a.admission_date,
            a.discharge_date,
            EXTRACT(EPOCH FROM (a.discharge_date - a.admission_date)) / 86400 as los_days
        FROM ipd_admissions a
        JOIN patients p ON a.patient_id = p.id
        WHERE a.discharge_date IS NOT NULL
        ORDER BY a.discharge_date DESC
    """
    try:
        df = pd.read_sql(query, conn)
    except Exception as e:
        logger.warning(f"readmission query failed: {e}")
        return False

    if len(df) < MIN_SAMPLES["readmission"]:
        logger.info(f"readmission: only {len(df)} samples (need {MIN_SAMPLES['readmission']}), skipping")
        return False

    df["los_days"] = df["los_days"].fillna(3).clip(0, 100)
    df["age"] = df["age"].fillna(50)

    patient_admissions = df.groupby("patient_id").agg(
        admission_count=("patient_id", "count"),
        avg_los=("los_days", "mean"),
        age=("age", "first"),
    ).reset_index()

    patient_admissions["readmitted"] = (patient_admissions["admission_count"] > 1).astype(int)
    patient_admissions["num_comorbidities"] = 0
    patient_admissions["num_medications"] = 2
    patient_admissions["has_abnormal_labs"] = 0
    patient_admissions["discharge_disposition"] = 0
    patient_admissions["cci_score"] = 0

    X = patient_admissions[["age", "cci_score", "num_comorbidities", "admission_count",
                            "avg_los", "num_medications", "has_abnormal_labs", "discharge_disposition"]].fillna(0)
    y = patient_admissions["readmitted"]

    X_train, X_test, y_train, y_test = train_test_split(X, y, test_size=0.2, random_state=42)
    model = GradientBoostingClassifier(n_estimators=100, max_depth=4, random_state=42)
    model.fit(X_train, y_train)

    y_pred = model.predict(X_test)
    metrics = {
        "accuracy": round(accuracy_score(y_test, y_pred), 4),
        "f1": round(f1_score(y_test, y_pred, zero_division=0), 4),
        "samples": len(df),
    }
    save_model("readmission", model, metrics)
    return True


def train_noshow(conn) -> bool:
    query = """
        SELECT
            a.id,
            a.patient_id,
            a.appointment_date,
            a.status,
            a.created_at,
            EXTRACT(EPOCH FROM (a.appointment_date - a.created_at)) / 86400 as lead_time_days,
            EXTRACT(DOW FROM a.appointment_date) as day_of_week,
            EXTRACT(HOUR FROM a.appointment_date) as hour
        FROM appointments a
        WHERE a.status IN ('completed', 'no_show', 'cancelled', 'checked_in')
    """
    try:
        df = pd.read_sql(query, conn)
    except Exception as e:
        logger.warning(f"noshow query failed: {e}")
        return False

    if len(df) < MIN_SAMPLES["noshow"]:
        logger.info(f"noshow: only {len(df)} samples (need {MIN_SAMPLES['noshow']}), skipping")
        return False

    df["no_show"] = (df["status"] == "no_show").astype(int)
    df["lead_time_days"] = df["lead_time_days"].fillna(3).clip(0, 90)
    df["day_of_week"] = df["day_of_week"].fillna(3)
    df["hour"] = df["hour"].fillna(10)
    df["is_weekend"] = (df["day_of_week"] >= 5).astype(int)

    patient_noshow = df.groupby("patient_id")["no_show"].mean().reset_index()
    patient_noshow.columns = ["patient_id", "prior_noshow_rate"]
    df = df.merge(patient_noshow, on="patient_id", how="left")

    df["prior_appointments"] = df.groupby("patient_id")["patient_id"].transform("count")
    df["is_new_patient"] = (df["prior_appointments"] <= 1).astype(int)

    feature_cols = ["lead_time_days", "day_of_week", "is_weekend", "hour",
                    "prior_noshow_rate", "prior_appointments", "is_new_patient"]
    X = df[feature_cols].fillna(0)
    y = df["no_show"]

    X_train, X_test, y_train, y_test = train_test_split(X, y, test_size=0.2, random_state=42)
    model = GradientBoostingClassifier(n_estimators=100, max_depth=4, random_state=42)
    model.fit(X_train, y_train)

    y_pred = model.predict(X_test)
    metrics = {
        "accuracy": round(accuracy_score(y_test, y_pred), 4),
        "f1": round(f1_score(y_test, y_pred, zero_division=0), 4),
        "samples": len(df),
    }
    save_model("noshow", model, metrics)
    return True


def train_los(conn) -> bool:
    query = """
        SELECT
            EXTRACT(YEAR FROM AGE(COALESCE(p.created_at, NOW()))) as age,
            a.diagnosis,
            EXTRACT(EPOCH FROM (a.discharge_date - a.admission_date)) / 86400 as los_days,
            a.status
        FROM ipd_admissions a
        JOIN patients p ON a.patient_id = p.id
        WHERE a.discharge_date IS NOT NULL
    """
    try:
        df = pd.read_sql(query, conn)
    except Exception as e:
        logger.warning(f"los query failed: {e}")
        return False

    if len(df) < MIN_SAMPLES["los"]:
        logger.info(f"los: only {len(df)} samples (need {MIN_SAMPLES['los']}), skipping")
        return False

    df["los_days"] = df["los_days"].fillna(3).clip(0.5, 100)
    df["age"] = df["age"].fillna(50)
    df["admission_type"] = 0
    df["severity_score"] = 2
    df["cci_score"] = 0
    df["num_comorbidities"] = 0
    df["has_surgery"] = 0
    df["icu_admission"] = 0
    df["abnormal_lab_count"] = 0

    X = df[["age", "admission_type", "severity_score", "cci_score",
            "num_comorbidities", "has_surgery", "icu_admission", "abnormal_lab_count"]].fillna(0)
    y = df["los_days"]

    X_train, X_test, y_train, y_test = train_test_split(X, y, test_size=0.2, random_state=42)
    model = GradientBoostingRegressor(n_estimators=100, max_depth=4, random_state=42)
    model.fit(X_train, y_train)

    y_pred = model.predict(X_test)
    metrics = {
        "mae": round(mean_absolute_error(y_test, y_pred), 4),
        "r2": round(r2_score(y_test, y_pred), 4),
        "samples": len(df),
    }
    save_model("los", model, metrics)
    return True


def train_fraud(conn) -> bool:
    query = """
        SELECT
            b.total_amount,
            b.subtotal,
            b.discount,
            b.bill_type,
            EXTRACT(HOUR FROM b.created_at) as hour,
            b.items
        FROM bills b
        WHERE b.total_amount > 0
    """
    try:
        df = pd.read_sql(query, conn)
    except Exception as e:
        logger.warning(f"fraud query failed: {e}")
        return False

    if len(df) < MIN_SAMPLES["fraud"]:
        logger.info(f"fraud: only {len(df)} samples (need {MIN_SAMPLES['fraud']}), skipping")
        return False

    df["total_amount"] = df["total_amount"].fillna(0)
    df["discount"] = df["discount"].fillna(0)
    df["hour"] = df["hour"].fillna(12)
    df["after_hours"] = ((df["hour"] < 7) | (df["hour"] > 20)).astype(int)
    df["discount_pct"] = (df["discount"] / df["subtotal"].clip(lower=1) * 100).clip(0, 100)

    avg_amount = df["total_amount"].mean()
    df["amount_ratio"] = df["total_amount"] / max(avg_amount, 1)
    df["avg_bill_amount"] = avg_amount
    df["num_items"] = 5
    df["avg_items"] = 5
    df["duplicate_items"] = 0
    df["frequent_amendments"] = 0

    feature_cols = ["total_amount", "avg_bill_amount", "amount_ratio",
                    "num_items", "avg_items", "duplicate_items", "after_hours",
                    "frequent_amendments", "discount_pct"]
    X = df[feature_cols].fillna(0)

    model = IsolationForest(n_estimators=100, contamination=0.05, random_state=42)
    model.fit(X)

    scores = model.decision_function(X)
    anomaly_pct = round((model.predict(X) == -1).mean() * 100, 2)

    metrics = {
        "anomaly_percentage": anomaly_pct,
        "samples": len(df),
        "avg_score": round(float(np.mean(scores)), 4),
    }
    save_model("fraud", model, metrics)
    return True


def train_all():
    logger.info("=" * 60)
    logger.info("Starting ML model training pipeline")
    logger.info("=" * 60)

    conn = get_db_connection()
    if not conn:
        logger.warning("No database connection available. Use bootstrap script for default models.")
        return

    trainers = {
        "readmission": train_readmission,
        "noshow": train_noshow,
        "los": train_los,
        "fraud": train_fraud,
    }

    results = {}
    for name, trainer in trainers.items():
        try:
            success = trainer(conn)
            results[name] = "trained" if success else "insufficient_data"
        except Exception as e:
            logger.error(f"Training {name} failed: {e}", exc_info=True)
            results[name] = f"error: {str(e)}"

    untrained = ["deterioration", "revenue", "wound", "outbreak", "churn", "demand"]
    for name in untrained:
        results[name] = "rule_based_only"
        logger.info(f"{name}: Using rule-based fallback (no training data query configured)")

    conn.close()

    logger.info("=" * 60)
    logger.info("Training pipeline complete")
    for name, status in results.items():
        logger.info(f"  {name}: {status}")
    logger.info("=" * 60)


if __name__ == "__main__":
    train_all()
