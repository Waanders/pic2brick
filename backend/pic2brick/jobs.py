"""Background jobs. One folder per job, so finished models survive a restart."""
from __future__ import annotations

import json
import logging
import shutil
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from .errors import PipelineError
from .export import to_csv, to_ldr
from .meshio import load_mesh
from .pipeline import Options, run
from .providers import Provider, sample_glb

log = logging.getLogger("pic2brick")
STEPS = {"Turning the mesh into cells": 2, "Placing bricks": 3, "Checking and repairing connections": 3}


class Jobs:
    def __init__(self, root: Path, provider: Provider, workers: int = 2):
        self.root, self.provider = Path(root), provider
        self.root.mkdir(parents=True, exist_ok=True)
        self.pool = ThreadPoolExecutor(workers, thread_name_prefix="job")
        self.lock = threading.Lock()
        self.state: dict[str, dict] = {}
        for f in self.root.glob("*/state.json"):
            try:
                s = json.loads(f.read_text())
            except ValueError:
                continue
            if s["state"] in ("queued", "running"):
                s.update(state="failed", error="The server restarted while this model was being made. Please start again.")
            self.state[s["id"]] = s

    def folder(self, job_id: str) -> Path:
        return self.root / job_id

    def get(self, job_id: str) -> dict | None:
        with self.lock:
            s = self.state.get(job_id)
            return dict(s) if s else None

    def _set(self, job_id: str, save: bool = False, **kw) -> None:
        with self.lock:
            s = self.state[job_id]
            s.update(kw)
            if save:
                (self.folder(job_id) / "state.json").write_text(json.dumps(s))

    def _new(self, opt: Options, source: str, demo: bool) -> str:
        job_id = uuid.uuid4().hex
        self.folder(job_id).mkdir()
        self.state[job_id] = {"id": job_id, "state": "queued", "step": 1, "label": "Waiting to start", "progress": 0.0,
                              "error": None, "mesh_ready": False, "source": source, "demo": demo,
                              "options": {k: getattr(opt, k) for k in Options.__dataclass_fields__}}
        self._set(job_id, save=True)
        return job_id

    def from_photo(self, data: bytes, ext: str, opt: Options) -> str:
        job_id = self._new(opt, "photo", self.provider.demo)
        photo = self.folder(job_id) / f"photo{ext}"
        photo.write_bytes(data)
        self.pool.submit(self._work, job_id, opt, lambda p: self.provider.image_to_mesh(photo, p))
        return job_id

    def from_sample(self, name: str, opt: Options) -> str:
        data = sample_glb(name)
        job_id = self._new(opt, "sample", False)
        self.pool.submit(self._work, job_id, opt, lambda p: data)
        return job_id

    def rebuild(self, old_id: str, opt: Options) -> str:
        """Same mesh, new settings. Does not call the provider, so it costs nothing."""
        old = self.get(old_id)
        job_id = self._new(opt, old["source"], old["demo"])
        shutil.copyfile(self.folder(old_id) / "mesh.glb", self.folder(job_id) / "mesh.glb")
        self.pool.submit(self._work, job_id, opt, None)
        return job_id

    def _work(self, job_id: str, opt: Options, get_mesh) -> None:
        folder = self.folder(job_id)
        try:
            self._set(job_id, state="running", label="Making the 3D shape")
            mesh_file = folder / "mesh.glb"
            if get_mesh:
                mesh_file.write_bytes(get_mesh(lambda label, f: self._set(job_id, label=label, progress=f)))
            self._set(job_id, save=True, mesh_ready=True, step=2, label="Reading the 3D shape", progress=0.0)
            result = run(load_mesh(mesh_file), opt,
                         lambda label, f: self._set(job_id, step=STEPS.get(label, 3), label=label, progress=f))
            (folder / "model.ldr").write_text(to_ldr(result, "brick-model"), newline="")
            (folder / "parts.csv").write_text(to_csv(result), newline="")
            (folder / "result.json").write_text(json.dumps(result, separators=(",", ":")))
            self._set(job_id, save=True, state="done", label="Done", progress=1.0)
        except PipelineError as e:
            self._set(job_id, save=True, state="failed", error=str(e))
        except MemoryError:
            self._set(job_id, save=True, state="failed", error="The server ran out of memory. Try a smaller size.")
        except Exception:
            log.exception("job %s failed", job_id)
            self._set(job_id, save=True, state="failed", error="Something went wrong on the server. The server log has the details.")
