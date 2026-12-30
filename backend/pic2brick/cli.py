"""Command line: pic2brick mesh.glb -o out/ --size 32 --hollow"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

from .errors import PipelineError
from .export import to_csv, to_ldr
from .meshio import load_mesh
from .pipeline import Options, run
from .shapes import SHAPES


def main(argv=None) -> int:
    p = argparse.ArgumentParser(prog="pic2brick", description="Turn a 3D mesh into a buildable brick model.")
    p.add_argument("mesh", help=f"mesh file (.glb .gltf .obj .ply .stl) or a test shape: {', '.join(SHAPES)}")
    p.add_argument("-o", "--out", type=Path, default=Path("out"), help="output folder (default: out)")
    p.add_argument("--size", type=int, default=32, help="longest side in studs (default: 32)")
    p.add_argument("--hollow", action="store_true", help="remove hidden cells inside")
    p.add_argument("--shell", type=int, default=2, help="shell thickness in cells when hollow (default: 2)")
    p.add_argument("--up", default="auto", choices=["auto", "x", "-x", "y", "-y", "z", "-z"], help="which mesh axis is up")
    p.add_argument("--yaw", type=float, default=0.0, help="turn around the vertical axis, in degrees")
    p.add_argument("--palette", default="common", choices=["common", "all"])
    p.add_argument("--seed", type=int, default=0)
    a = p.parse_args(argv)
    if a.shell < 1:
        p.error("--shell must be at least 1")
    opt = Options(a.size, a.hollow, a.shell, a.up, a.yaw, a.palette, a.seed)
    start = time.time()
    try:
        mesh = SHAPES[a.mesh]() if a.mesh in SHAPES else load_mesh(a.mesh)
        res = run(mesh, opt)
    except PipelineError as e:
        print(f"error: {e}", file=sys.stderr)
        return 1
    name = Path(a.mesh).stem
    a.out.mkdir(parents=True, exist_ok=True)
    (a.out / f"{name}.json").write_text(json.dumps(res))
    (a.out / f"{name}.ldr").write_text(to_ldr(res, name), newline="")
    (a.out / f"{name}.csv").write_text(to_csv(res), newline="")
    s, d = res["stats"], res["stats"]["dimensions_cm"]
    print(f"{s['pieces']} bricks, {s['layers']} layers, {d['width']} x {d['depth']} x {d['height']} cm, "
          f"{'one connected piece' if s['single_connected'] else str(s['components']) + ' SEPARATE PIECES'}, "
          f"{time.time() - start:.1f} s")
    print("repair:", ", ".join(f"{k} {v}" for k, v in s["repair"].items()))
    for w in res["warnings"]:
        print("note:", w)
    print("written to", a.out / f"{name}.[json|ldr|csv]")
    return 0 if s["single_connected"] else 2


if __name__ == "__main__":
    sys.exit(main())
