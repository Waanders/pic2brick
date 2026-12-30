"""Part catalog. New families (plates, slopes, tiles) go in data/parts.json.

The tiler only uses the "brick" family. A plate family would need a finer
vertical grid (1 brick = 3 plates), so Placement carries its footprint only and
the layer height lives in units.py.
"""
from __future__ import annotations

import json
from dataclasses import dataclass
from functools import lru_cache
from importlib import resources


@dataclass(frozen=True)
class Part:
    short: int  # studs
    long: int   # studs. LDraw models every one of these with the long side on X.
    ldraw: str
    name: str
    family: str = "brick"

    @property
    def area(self) -> int:
        return self.short * self.long


@lru_cache
def catalog(family: str = "brick") -> dict[tuple[int, int], Part]:
    raw = json.loads(resources.files("pic2brick").joinpath("data/parts.json").read_text())
    out = {}
    for p in raw["families"][family]["parts"]:
        s, l = sorted(p["size"])
        out[(s, l)] = Part(s, l, p["ldraw"], p["name"], family)
    return out


def part_for(w: int, d: int) -> Part:
    return catalog()[(min(w, d), max(w, d))]


@lru_cache
def footprints() -> tuple[tuple[int, int], ...]:
    """Every (x size, y size) footprint, both orientations, largest first."""
    s = {(a, b) for a, b in catalog()} | {(b, a) for a, b in catalog()}
    return tuple(sorted(s, key=lambda t: (-t[0] * t[1], t)))
