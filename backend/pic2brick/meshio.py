"""Load a mesh file and answer "what color is this surface point"."""
from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
import trimesh

from .errors import PipelineError

MAX_FACES = 5_000_000
SUPPORTED = {".glb", ".gltf", ".obj", ".ply", ".stl"}


def linear_to_srgb(c: np.ndarray) -> np.ndarray:
    c = np.clip(c, 0, 1)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * c ** (1 / 2.4) - 0.055)


def srgb_to_linear(c: np.ndarray) -> np.ndarray:
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


@dataclass
class ColoredPart:
    """One primitive. Color = factor * texture(uv) * vertex color, in linear RGB."""
    vertices: np.ndarray
    faces: np.ndarray
    factor: np.ndarray = field(default_factory=lambda: np.ones(3))
    uv: np.ndarray | None = None
    image: np.ndarray | None = None        # H x W x 3, uint8, sRGB
    vertex_rgb: np.ndarray | None = None   # N x 3, linear

    def color_at(self, face: np.ndarray, bary: np.ndarray) -> np.ndarray:
        """sRGB 0..255 at barycentric points."""
        out = np.broadcast_to(self.factor, (len(face), 3)).astype(np.float64).copy()
        tri = self.faces[face]
        if self.image is not None and self.uv is not None:
            uv = (self.uv[tri] * bary[..., None]).sum(1)
            h, w = self.image.shape[:2]
            uv = np.nan_to_num(uv)
            x = np.floor((uv[:, 0] % 1.0) * w).astype(int).clip(0, w - 1)
            y = np.floor(((1.0 - uv[:, 1]) % 1.0) * h).astype(int).clip(0, h - 1)
            out *= srgb_to_linear(self.image[y, x] / 255.0)
        if self.vertex_rgb is not None:
            out *= (self.vertex_rgb[tri] * bary[..., None]).sum(1)
        return linear_to_srgb(out) * 255.0


@dataclass
class ColoredMesh:
    parts: list[ColoredPart]
    y_up: bool

    def transformed(self, m: np.ndarray) -> "ColoredMesh":
        parts = []
        for p in self.parts:
            f = p.faces if np.linalg.det(m[:3, :3]) > 0 else p.faces[:, ::-1]
            parts.append(ColoredPart(p.vertices @ m[:3, :3].T + m[:3, 3], f, p.factor, p.uv, p.image, p.vertex_rgb))
        return ColoredMesh(parts, self.y_up)

    @property
    def bounds(self) -> np.ndarray:
        used = [p.vertices[np.unique(p.faces)] for p in self.parts]
        return np.array([np.min([v.min(0) for v in used], 0), np.max([v.max(0) for v in used], 0)])


def _from_trimesh(g: trimesh.Trimesh, gltf: bool) -> ColoredPart | None:
    v = np.asarray(g.vertices, dtype=np.float64)
    f = np.asarray(g.faces, dtype=np.int64)
    if len(f) == 0:
        return None
    f = f[np.isfinite(v[f]).all((1, 2))]
    if len(f) == 0:
        return None
    part = ColoredPart(v, f)
    vis = g.visual

    def set_vertex_colors(c) -> None:
        c = np.asarray(c, dtype=np.float64)
        if c.ndim != 2 or len(c) != len(v):
            return
        c = c[:, :3] / (255.0 if c.max() > 1.0 else 1.0)
        # glTF stores vertex colors as linear RGB, the other formats as sRGB.
        part.vertex_rgb = c if gltf else srgb_to_linear(c)

    if vis.kind == "texture":
        mat = vis.material
        image, factor = None, None
        if isinstance(mat, trimesh.visual.material.PBRMaterial):
            image, factor = mat.baseColorTexture, mat.baseColorFactor
            if factor is not None:
                factor = np.asarray(factor, dtype=np.float64)
                factor = factor[:3] / (255.0 if factor.max() > 1.0 else 1.0)
        else:
            image = getattr(mat, "image", None)
            if image is None:
                diffuse = np.asarray(getattr(mat, "diffuse", [255, 255, 255]), dtype=np.float64)
                factor = srgb_to_linear(diffuse[:3] / 255.0)
        if factor is not None:
            part.factor = factor
        if image is not None and vis.uv is not None and len(vis.uv) == len(v):
            part.uv = np.asarray(vis.uv, dtype=np.float64)
            part.image = np.asarray(image.convert("RGB"))
        if "color" in getattr(vis, "vertex_attributes", {}):
            set_vertex_colors(vis.vertex_attributes["color"])
    elif vis.kind == "vertex":
        set_vertex_colors(vis.vertex_colors)
    elif vis.kind == "face":
        part.vertices = v[f].reshape(-1, 3)
        part.faces = np.arange(len(part.vertices)).reshape(-1, 3)
        c = np.asarray(vis.face_colors)[:, :3]
        if len(c) == len(f):
            part.vertex_rgb = srgb_to_linear(np.repeat(c, 3, axis=0) / 255.0)
    return part


def from_trimesh(obj: trimesh.Trimesh | trimesh.Scene, gltf: bool = False) -> ColoredMesh:
    geoms = obj.dump(concatenate=False) if isinstance(obj, trimesh.Scene) else [obj]
    parts = [p for g in geoms if isinstance(g, trimesh.Trimesh) and (p := _from_trimesh(g, gltf))]
    if not parts:
        raise PipelineError("The 3D file has no usable surface (no triangles).")
    if sum(len(p.faces) for p in parts) > MAX_FACES:
        raise PipelineError(f"The mesh has more than {MAX_FACES:,} triangles, which is too large to process.")
    return ColoredMesh(parts, y_up=gltf)


def load_mesh(path: str | Path) -> ColoredMesh:
    path = Path(path)
    ext = path.suffix.lower()
    if ext not in SUPPORTED:
        raise PipelineError(f"Unsupported mesh format {ext or '(none)'}. Use one of {', '.join(sorted(SUPPORTED))}.")
    if not path.is_file():
        raise PipelineError(f"Mesh file not found: {path}")
    try:
        obj = trimesh.load(path, process=False)
    except Exception as e:
        raise PipelineError(f"Could not read the 3D file, it looks damaged ({type(e).__name__}).") from e
    return from_trimesh(obj, gltf=ext in {".glb", ".gltf"})
