"""Check data/parts.json against real LDraw part files: title and measured size.

python scripts/verify_ldraw_parts.py [--base URL_OF_LDRAW_FOLDER] [--cache DIR]
The default base is a GitHub mirror of the official library.
"""
import argparse
import re
import sys
import urllib.error
import urllib.request
from pathlib import Path

import numpy as np

from pic2brick.parts import catalog

ap = argparse.ArgumentParser()
ap.add_argument("--base", default="https://raw.githubusercontent.com/gkjohnson/ldraw-parts-library/master/complete/ldraw")
ap.add_argument("--cache", type=Path, default=Path("/tmp/ldraw-cache"))
args = ap.parse_args()


def read(name: str) -> str:
    name = name.lower().replace("\\", "/")
    f = args.cache / name
    if not f.exists():
        for folder in ("parts", "p"):
            try:
                data = urllib.request.urlopen(f"{args.base}/{folder}/{name}", timeout=30).read()
                break
            except urllib.error.HTTPError:
                continue
        else:
            raise FileNotFoundError(name)
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_bytes(data)
    return f.read_text(errors="replace")


points: dict[str, np.ndarray] = {}


def corners(name: str) -> np.ndarray:
    """Bounding box corners of everything the file draws."""
    if name not in points:
        out = [np.zeros((0, 3))]
        for line in read(name).splitlines():
            t = line.split()
            if t and t[0] == "1":
                v = np.array(t[2:14], float)
                out.append(corners(" ".join(t[14:])) @ v[3:].reshape(3, 3).T + v[:3])
            elif t and t[0] in "234":
                out.append(np.array(t[2:2 + 3 * min(int(t[0]), 4)], float).reshape(-1, 3))
        points[name] = np.concatenate(out)
    return points[name]


bad = 0
for (s, l), part in catalog().items():
    title = " ".join(read(part.ldraw + ".dat").splitlines()[0].split()[1:])
    p = corners(part.ldraw + ".dat")
    lo, hi = p.min(0), p.max(0)
    ok = re.fullmatch(rf"Brick {s} x {l}", title) and np.allclose(lo, [-10 * l, -4, -10 * s]) \
        and np.allclose(hi, [10 * l, 24, 10 * s])
    bad += not ok
    print("ok " if ok else "BAD", part.ldraw, title, lo, hi)
sys.exit(bool(bad))
