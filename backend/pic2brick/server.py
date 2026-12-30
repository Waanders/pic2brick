"""HTTP API. Start with: uvicorn pic2brick.server:app"""
from __future__ import annotations

import io
import os
import re
from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from PIL import Image, ImageOps
from pydantic import BaseModel, Field

from .errors import PipelineError
from .jobs import Jobs
from .pipeline import Options
from .providers import SAMPLES, Provider, make_provider

MAX_PHOTO = 20_000_000
MAX_PIXELS = 60_000_000
ROOT = Path(__file__).resolve().parents[2]


class Settings(BaseModel):
    size: int = Field(32, ge=16, le=64)
    hollow: bool = False
    shell: int = Field(2, ge=1, le=6)
    up: str = Field("auto", pattern="^(auto|-?[xyz])$")
    yaw: float = Field(0, ge=-360, le=360)

    def options(self) -> Options:
        return Options(**self.model_dump())


def clean_photo(data: bytes) -> tuple[bytes, str]:
    """Check the image and re-encode it. This applies rotation and drops metadata such as GPS."""
    try:
        im = Image.open(io.BytesIO(data), formats=["JPEG", "PNG", "WEBP"])
        if im.width * im.height > MAX_PIXELS:
            raise HTTPException(400, "This photo has too many pixels. Use one below 60 megapixels.")
        im = ImageOps.exif_transpose(im)
        im.load()
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(400, "This file is not a readable JPEG, PNG or WebP photo.") from None
    if min(im.size) < 128:
        raise HTTPException(400, "This photo is too small. Use at least 256 x 256 pixels.")
    im.thumbnail((2048, 2048))
    out = io.BytesIO()
    if "A" in im.getbands() or "transparency" in im.info:
        im.convert("RGBA").save(out, "PNG")
        return out.getvalue(), ".png"
    im.convert("RGB").save(out, "JPEG", quality=93)
    return out.getvalue(), ".jpg"


def create_app(provider: Provider | None = None, jobs_dir: Path | None = None, static: Path | None = None) -> FastAPI:
    provider = provider or make_provider()
    jobs = Jobs(jobs_dir or Path(os.environ.get("PIC2BRICK_DATA", ROOT / "data")) / "jobs", provider)
    app = FastAPI(title="Pic2Brick")
    app.state.jobs = jobs

    @app.exception_handler(PipelineError)
    async def readable(_: Request, e: PipelineError):
        return JSONResponse({"detail": str(e)}, 400)

    def need(job_id: str) -> dict:
        s = jobs.get(job_id) if re.fullmatch("[0-9a-f]{32}", job_id) else None
        if not s:
            raise HTTPException(404, "This model does not exist.")
        return s

    @app.get("/api/config")
    def config():
        return {"provider": provider.name, "demo": provider.demo, "samples": SAMPLES}

    @app.post("/api/jobs", status_code=202)
    def create(photo: UploadFile | None = File(None), sample: str | None = Form(None), size: int = Form(32, ge=16, le=64),
               hollow: bool = Form(False), shell: int = Form(2, ge=1, le=6)):
        opt = Settings(size=size, hollow=hollow, shell=shell).options()
        if sample:
            return {"id": jobs.from_sample(sample, opt)}
        if photo is None:
            raise HTTPException(400, "Choose a photo first.")
        data = photo.file.read(MAX_PHOTO + 1)
        if len(data) > MAX_PHOTO:
            raise HTTPException(413, "This photo is larger than 20 MB.")
        clean, ext = clean_photo(data)
        return {"id": jobs.from_photo(clean, ext, opt)}

    @app.post("/api/jobs/{job_id}/rebuild", status_code=202)
    def rebuild(job_id: str, settings: Settings):
        if not need(job_id)["mesh_ready"]:
            raise HTTPException(409, "This model has no 3D shape to rebuild from.")
        return {"id": jobs.rebuild(job_id, settings.options())}

    @app.get("/api/jobs/{job_id}")
    def status(job_id: str):
        return need(job_id)

    files = {"mesh.glb": ("model/gltf-binary", None), "result.json": ("application/json", None),
             "model.ldr": ("application/x-ldraw", "brick-model.ldr"), "parts.csv": ("text/csv", "brick-model-parts.csv")}

    @app.get("/api/jobs/{job_id}/{name}")
    def download(job_id: str, name: str):
        s = need(job_id)
        if name not in files:
            raise HTTPException(404, "Unknown file.")
        if not (s["mesh_ready"] if name == "mesh.glb" else s["state"] == "done"):
            raise HTTPException(409, "This file is not ready yet.")
        kind, save_as = files[name]
        return FileResponse(jobs.folder(job_id) / name, media_type=kind, filename=save_as)

    static = static or ROOT / "frontend/dist"
    if static.is_dir():
        app.mount("/", StaticFiles(directory=static, html=True))
    return app


def __getattr__(name: str):  # build the app only when a server asks for it
    if name == "app":
        globals()["app"] = create_app()
        return globals()["app"]
    raise AttributeError(name)
