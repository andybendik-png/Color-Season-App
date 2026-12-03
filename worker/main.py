"""FASHN VTON v1.5 GPU worker (FastAPI).

POST /api/tryon  multipart: person_image, garment_image, category in {tops, bottoms, one-pieces}
GET  /health

The pipeline is loaded lazily on first request (so cold-start cost is paid once per container and
`/health` + schema validation work without a GPU). Weights/API: https://github.com/fashn-AI/fashn-vton-1.5 (Apache-2.0).
"""
from __future__ import annotations

import io
import os
import threading
from typing import Any, Literal

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response
from PIL import Image

from worker.catalogue import router as catalogue_router

Category = Literal["tops", "bottoms", "one-pieces"]  # no "outerwear": rejected with 422
MAX_BYTES = 12 * 1024 * 1024
WEIGHTS_DIR = os.environ.get("FASHN_WEIGHTS_DIR", "./weights")

app = FastAPI(title="Color-Season Try-On Worker", version="1.0.0")
app.add_middleware(CORSMiddleware, allow_origins=os.environ.get("CORS_ORIGINS", "*").split(","), allow_methods=["POST", "GET", "PATCH", "DELETE"], allow_headers=["*"])

app.include_router(catalogue_router)

_pipeline: Any = None
_lock = threading.Lock()
_dtype_used = "unloaded"


def get_pipeline() -> Any:
    """Load fashn_vton.TryOnPipeline once. Tests replace this function."""
    global _pipeline
    with _lock:
        if _pipeline is None:
            from fashn_vton import TryOnPipeline  # imported lazily: heavy, needs torch + CUDA

            _pipeline = TryOnPipeline(weights_dir=WEIGHTS_DIR)
    return _pipeline


def run_pipeline(pipe: Any, person: Image.Image, garment: Image.Image, category: str) -> Image.Image:
    """bfloat16 when the GPU supports it, automatically retried in float32 if that fails."""
    global _dtype_used
    try:
        import torch
    except Exception:  # pragma: no cover - CPU-only / test environments without torch
        torch = None  # type: ignore[assignment]
    if torch is not None and torch.cuda.is_available() and torch.cuda.is_bf16_supported():
        try:
            with torch.autocast("cuda", dtype=torch.bfloat16):
                out = pipe(person_image=person, garment_image=garment, category=category)
            _dtype_used = "bfloat16"
            return out.images[0]
        except Exception:
            torch.cuda.empty_cache()
    out = pipe(person_image=person, garment_image=garment, category=category)
    _dtype_used = "float32"
    return out.images[0]


def _read(upload: UploadFile, label: str) -> Image.Image:
    raw = upload.file.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES:
        raise HTTPException(413, f"{label} is larger than {MAX_BYTES // (1024 * 1024)} MB")
    try:
        return Image.open(io.BytesIO(raw)).convert("RGB")
    except Exception:
        raise HTTPException(422, f"{label} is not a readable image") from None


@app.get("/health")
def health() -> dict[str, Any]:
    return {"ok": True, "model": "fashn-vton-1.5", "categories": ["tops", "bottoms", "one-pieces"], "dtype": _dtype_used, "loaded": _pipeline is not None}


@app.post("/api/tryon")
def tryon(person_image: UploadFile = File(...), garment_image: UploadFile = File(...), category: Category = Form(...)) -> Response:
    person, garment = _read(person_image, "person_image"), _read(garment_image, "garment_image")
    try:
        result = run_pipeline(get_pipeline(), person, garment, category)
    except HTTPException:
        raise
    except Exception as e:  # surface model failures as 502 so the client falls back to Mock Mode
        raise HTTPException(502, f"try-on failed: {type(e).__name__}") from e
    buf = io.BytesIO()
    result.convert("RGB").save(buf, format="PNG")
    return Response(buf.getvalue(), media_type="image/png", headers={"X-Category": category, "X-Dtype": _dtype_used})
