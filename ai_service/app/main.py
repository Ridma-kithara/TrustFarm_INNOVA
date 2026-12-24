import json, os, threading
from datetime import datetime, timezone
from typing import Optional

import joblib
import numpy as np
import pandas as pd
from fastapi import FastAPI, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from . import trust as trust_engine
from .features import (FORECAST_FEATURES, MEDIUM_BELOW, HIGH_BELOW, WILTING,
                       build_features, need_from_soil)

MODEL_DIR = os.path.join(os.path.dirname(__file__), "..", "models")
app = FastAPI(title="TrustFarm AI API")
M = {}
_LOAD_LOCK = threading.Lock()
REQUIRED_MODELS = ("reg", "clf", "iso", "meta")


def _models_loaded() -> bool:
    with _LOAD_LOCK:
        return all(k in M for k in REQUIRED_MODELS)


def _load() -> bool:
    try:
        loaded = {
            "reg": joblib.load(f"{MODEL_DIR}/forecast.joblib"),
            "clf": joblib.load(f"{MODEL_DIR}/classifier.joblib"),
            "iso": joblib.load(f"{MODEL_DIR}/anomaly.joblib"),
            "meta": json.load(open(f"{MODEL_DIR}/meta.json")),
        }
    except Exception as e:  # models not trained yet -> rule-based fallback
        print("Models not loaded:", e)
        return False
    # Publish the complete model set atomically so requests never observe partial state.
    with _LOAD_LOCK:
        M.clear()
        M.update(loaded)
    return True


_load()


class Reading(BaseModel):
    ts: datetime
    soil1: Optional[float] = None
    soil2: Optional[float] = None
    temp: Optional[float] = None
    hum: Optional[float] = None
    rain: Optional[float] = 0.0


class HistoryIn(BaseModel):
    history: list[Reading] = Field(default_factory=list, max_length=2000)
    thresholds: Optional[dict] = None


def to_df(history: list[Reading]) -> pd.DataFrame:
    df = pd.DataFrame([r.model_dump() for r in history])
    if df.empty:
        return pd.DataFrame(columns=["soil1", "soil2", "temp", "hum", "rain"])
    df["ts"] = pd.to_datetime(df["ts"], utc=True)
    return df.set_index("ts").sort_index()


@app.get("/health")
def health():
    loaded = _models_loaded()
    body = {"ok": loaded, "models_loaded": loaded}
    return JSONResponse(body, status_code=200 if loaded else 503)


@app.post("/trust")
def trust(body: HistoryIn):
    raw = to_df(body.history)
    now = pd.Timestamp(datetime.now(timezone.utc))
    with _LOAD_LOCK:
        iso = M.get("iso")
        threshold = (M.get("meta") or {}).get("anomaly_threshold")
    return trust_engine.evaluate(raw, now, iso, threshold)


@app.post("/predict")
def predict(body: HistoryIn):
    raw = to_df(body.history)
    thresholds = body.thresholds or {}
    high_below = float(thresholds.get("high_below", HIGH_BELOW))
    medium_below = float(thresholds.get("medium_below", MEDIUM_BELOW))
    wilting = float(thresholds.get("wilting", WILTING))
    if raw.empty:
        return {"forecast_soil": None, "need": None, "reason": "No data", "factors": {}}
    soil_series = raw[["soil1", "soil2"]].mean(axis=1)
    if soil_series.dropna().empty:
        raise HTTPException(422, "At least one soil measurement is required for forecasting")
    res = pd.DataFrame({
        "soil": soil_series.resample("5min").mean(),
        "temp": raw["temp"].resample("5min").mean(),
        "hum": raw["hum"].resample("5min").mean(),
        "rain": raw["rain"].fillna(0).resample("5min").sum(),
    })
    res["soil"] = res["soil"].interpolate(limit=6).ffill().bfill()
    if res["soil"].dropna().empty:
        raise HTTPException(422, "At least one soil measurement is required for forecasting")
    f = build_features(res).iloc[[-1]]
    soil = float(f["soil"].iloc[0])
    if not np.isfinite(soil):
        raise HTTPException(422, "Soil measurement is not finite")
    f = f.fillna(0)

    forecast = None
    need = None
    model_version = "rule-fallback"
    with _LOAD_LOCK:
        reg = M.get("reg")
        clf = M.get("clf")
        meta = M.get("meta") or {}
    if reg is not None and clf is not None:
        try:
            candidate_forecast = float(reg.predict(f[FORECAST_FEATURES])[0])
            candidate_need = str(clf.predict(f[FORECAST_FEATURES])[0])
            if np.isfinite(candidate_forecast):
                forecast, need = candidate_forecast, candidate_need
                model_version = meta.get("version", "trained-v1")
        except Exception:
            forecast, need = None, None
    if forecast is None or need is None:  # fallback: persistence + trend
        forecast = soil + float(f["d1h"].iloc[0]) * 3
        need = need_from_soil(forecast, high_below, medium_below)

    # crop-specific safety rule overrides the model
    if soil < wilting:
        need = "High"
    elif need == "Low" and soil < high_below:
        need = "Medium"

    factors = {k: round(float(f[k].iloc[0]), 2) for k in ("soil", "d1h", "rain_6h", "temp")}
    reason = explain(need, soil, forecast, factors, high_below, medium_below)
    return {"forecast_soil": round(float(forecast), 1), "need": need, "reason": reason, "factors": factors,
            "model_version": model_version}


def explain(need, soil, forecast, f, high_below=HIGH_BELOW, medium_below=MEDIUM_BELOW):
    parts = [f"Soil moisture is {soil:.0f}% and is forecast to be {forecast:.0f}% in about 3 hours"]
    if f["d1h"] < -1:
        parts.append(f"it fell {abs(f['d1h']):.1f} points in the last hour")
    if f["rain_6h"] > 1:
        parts.append(f"{f['rain_6h']:.1f} mm of rain fell recently")
    elif f["temp"] > 32:
        parts.append(f"high temperature ({f['temp']:.0f}°C) speeds up drying")
    limit = {"High": f"below the {high_below:.0f}% limit", "Medium": f"approaching the {medium_below:.0f}% limit",
             "Low": "within the safe range"}[need]
    return "; ".join(parts) + f". Irrigation need: {need} ({limit})."
