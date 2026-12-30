"""Stage 1: photo to mesh, behind one small interface.

Add a provider by implementing image_to_mesh() and listing it in make_provider().
API facts for Tripo were taken from https://developers.tripo3d.ai/en/docs on 2026-12-30
(files, generation-image-to-model/standard, task-query, error-handling).
"""
from __future__ import annotations

import hashlib
import os
import time
from importlib import resources
from pathlib import Path
from typing import Callable, Protocol

from .errors import PipelineError

StageProgress = Callable[[str, float], None]
SAMPLES = ("duck", "robot", "mushroom", "avocado")


class Provider(Protocol):
    name: str
    demo: bool  # True when the photo is not really used

    def image_to_mesh(self, image: Path, progress: StageProgress) -> bytes:
        """Return a binary glTF file. Raise PipelineError with a readable message on failure."""


def sample_glb(name: str) -> bytes:
    if name not in SAMPLES:
        raise PipelineError(f"Unknown sample {name!r}.")
    return resources.files("pic2brick").joinpath(f"data/samples/{name}.glb").read_bytes()


class MockProvider:
    """Ignores the photo and returns a bundled sample, chosen by the photo's hash."""
    name = "mock"
    demo = True

    def __init__(self, delay: float = 1.5):
        self.delay = delay

    def image_to_mesh(self, image: Path, progress: StageProgress) -> bytes:
        for i in range(5):
            progress("Demo mode: loading a sample instead of your photo", i / 5)
            time.sleep(self.delay / 5)
        return sample_glb(SAMPLES[hashlib.sha256(image.read_bytes()).digest()[0] % len(SAMPLES)])


class TripoProvider:
    name = "tripo"
    demo = False
    MAX_MODEL_BYTES = 200_000_000
    HINTS = {
        2: "The Tripo API key was not accepted. Check TRIPO_API_KEY.",
        1002: "The Tripo API key was not accepted. Check TRIPO_API_KEY.",
        2000: "Tripo is already working on the maximum number of models for this account. Try again in a minute.",
        1007: "Tripo is rate limiting this account. Try again in a minute.",
        2008: "Tripo rejected this photo under its content policy. Try a different photo.",
        2010: "The Tripo account has not enough credits. Top it up in the Tripo console.",
        2015: "The configured Tripo model version has been retired. Set TRIPO_MODEL to a current version.",
    }

    def __init__(self, api_key: str, model: str = "v3.5-20261108", base_url: str = "https://openapi.tripo3d.ai/v3",
                 timeout: float = 900, poll: float = 3.0, transport=None):
        import httpx
        self._httpx = httpx
        self.model, self.timeout, self.poll = model, timeout, poll
        self.api = httpx.Client(base_url=base_url, headers={"Authorization": f"Bearer {api_key}"},
                                timeout=60, transport=transport)
        # Separate client: the signed download link must not receive the API key.
        self.web = httpx.Client(timeout=120, follow_redirects=True, transport=transport)

    def _call(self, method: str, url: str, retry: bool, **kw) -> dict:
        """Creating a task costs credits, so that call is never repeated after an unclear failure."""
        for attempt in range(5):
            last = attempt == 4
            try:
                r = self.api.request(method, url, **kw)
            except self._httpx.HTTPError as e:
                if retry and not last:
                    time.sleep(min(2 ** attempt, 10) * min(self.poll, 1))
                    continue
                raise PipelineError(f"Could not reach Tripo ({type(e).__name__}).") from e
            try:
                body = r.json()
            except ValueError:
                body = {}
            if not isinstance(body, dict):
                body = {}
            code = body.get("code")
            if r.status_code == 200 and code == 0 and isinstance(body.get("data"), dict):
                return body["data"]
            # 429 means the request was refused, so repeating it is safe for every call.
            if (r.status_code == 429 or (retry and r.status_code >= 500)) and not last:
                wait = r.headers.get("Retry-After", "")
                time.sleep(min(float(wait) if wait.isdigit() else 2 ** attempt, 60) * min(self.poll, 1))
                continue
            text = self.HINTS.get(code) or f"Tripo refused the request: {body.get('message') or 'no reason given'}."
            raise PipelineError(f"{text} (HTTP {r.status_code}, code {code})")
        raise AssertionError("unreachable")

    def image_to_mesh(self, image: Path, progress: StageProgress) -> bytes:
        progress("Sending the photo to Tripo", 0.0)
        mime = "image/png" if image.suffix == ".png" else "image/jpeg"
        with image.open("rb") as f:
            token = self._call("POST", "/files", False, files={"file": (f"photo{image.suffix}", f, mime)}).get("file_token")
        if not token:
            raise PipelineError("Tripo did not confirm the upload.")
        task = self._call("POST", "/generation/image-to-model", False, json={
            "input": token, "model": self.model, "texture": True, "pbr": True, "texture_quality": "standard",
            "delight": True,         # remove shadows from the texture, they would turn into wrong brick colors
            "face_limit": 100_000,   # far more detail than 64 studs can show
        }).get("task_id")
        if not task:
            raise PipelineError("Tripo did not start a task.")
        end = time.monotonic() + self.timeout
        while True:
            t = self._call("GET", f"/tasks/{task}", True)
            status = t.get("status")
            if status == "success":
                break
            if status in ("failed", "cancelled", "banned", "expired"):
                raise PipelineError(f"Tripo could not make a model from this photo ({t.get('error_message') or status}).")
            if time.monotonic() > end:
                raise PipelineError(f"Tripo did not finish within {self.timeout / 60:.0f} minutes. Its task id is {task}.")
            label = "Waiting in Tripo's queue" if status == "queued" else "Tripo is building the 3D shape"
            progress(label, 0.05 + 0.85 * min(float(t.get("progress") or 0), 100) / 100)
            time.sleep(self.poll)
        url = (t.get("output") or {}).get("model_url")
        if not url or not url.startswith("https://"):
            raise PipelineError("Tripo finished but returned no model file.")
        progress("Downloading the 3D shape", 0.92)
        return self._download(url)

    def _download(self, url: str) -> bytes:
        for attempt in range(3):
            try:
                with self.web.stream("GET", url) as r:
                    r.raise_for_status()
                    data = bytearray()
                    for chunk in r.iter_bytes():
                        data += chunk
                        if len(data) > self.MAX_MODEL_BYTES:
                            raise PipelineError("The 3D file from Tripo is too large to process.")
                if data[:4] != b"glTF":
                    raise PipelineError("Tripo returned a file that is not a GLB model.")
                return bytes(data)
            except self._httpx.HTTPError as e:
                if attempt == 2:
                    raise PipelineError(f"Could not download the model from Tripo ({type(e).__name__}).") from e
                time.sleep(min(self.poll, 1) * 2 ** attempt)
        raise AssertionError("unreachable")


def make_provider(env=os.environ) -> Provider:
    """PIC2BRICK_PROVIDER is "mock" or "tripo". Unset: tripo when TRIPO_API_KEY exists, else mock."""
    key = env.get("TRIPO_API_KEY", "").strip()
    name = env.get("PIC2BRICK_PROVIDER", "").strip().lower() or ("tripo" if key else "mock")
    if name == "mock":
        return MockProvider()
    if name == "tripo":
        if not key:
            raise RuntimeError("PIC2BRICK_PROVIDER is tripo, but TRIPO_API_KEY is not set.")
        return TripoProvider(key, model=env.get("TRIPO_MODEL") or "v3.5-20261108")
    raise RuntimeError(f"Unknown PIC2BRICK_PROVIDER {name!r}. Use mock or tripo.")
