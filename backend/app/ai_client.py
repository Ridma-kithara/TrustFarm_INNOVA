import logging

import httpx

from .config import settings

log = logging.getLogger("trustfarm.ai")


def _post(path: str, history: list[dict], thresholds: dict | None = None) -> dict:
    payload: dict = {"history": history}
    if thresholds:
        payload["thresholds"] = thresholds
    r = httpx.post(f"{settings.ai_url}{path}", json=payload, timeout=15)
    r.raise_for_status()
    return r.json()


def trust(history, thresholds=None):
    try:
        out = _post("/trust", history, thresholds)
        out.setdefault("engine_version", "trust-v1")
        return out
    except Exception as exc:  # degrade safely, never Green on unavailable engine
        log.warning("Trust engine unavailable: %s", type(exc).__name__)
        return {"level": "Amber", "score": 50, "engine_version": "unavailable",
                "flags": [{"code": "AI_UNAVAILABLE", "message": "Verification engine temporarily unavailable", "penalty": 50}]}


def predict(history, thresholds=None):
    try:
        return _post("/predict", history, thresholds)
    except Exception as exc:
        log.warning("Forecast engine unavailable: %s", type(exc).__name__)
        return {"forecast_soil": None, "need": None, "model_version": "unavailable",
                "reason": "Forecast service unavailable; irrigation advice withheld"}
