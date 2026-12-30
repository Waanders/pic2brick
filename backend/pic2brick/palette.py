"""Brick colors, read from LDraw's LDConfig.ldr. No RGB value is defined here."""
from __future__ import annotations

import re
from dataclasses import dataclass
from functools import lru_cache
from importlib import resources

import numpy as np

# LDraw codes of solid colors believed to be in current production. This list is
# a judgment call, LDConfig does not record availability. Names and RGB values
# still come from LDConfig. Use palette "all" to match against every solid color.
COMMON_CODES = (
    0, 1, 2, 3, 4, 10, 14, 15, 19, 25, 26, 27, 28, 29, 30, 31, 70, 71, 72, 73, 78,
    84, 92, 191, 212, 226, 272, 288, 308, 320, 321, 322, 326, 330, 353, 378, 379, 484,
)
INTERIOR_CODE = 71  # Light Bluish Grey, used for bricks nobody can see.

_LINE = re.compile(r"^0\s+!COLOUR\s+(\S+)\s+CODE\s+(\d+)\s+VALUE\s+#([0-9A-Fa-f]{6})\s+EDGE\s+(\S+)(.*)$")


@dataclass(frozen=True)
class Color:
    code: int
    name: str
    rgb: tuple[int, int, int]

    @property
    def hex(self) -> str:
        return "#%02X%02X%02X" % self.rgb


def srgb_to_lab(rgb: np.ndarray) -> np.ndarray:
    """sRGB in 0..255 to CIELAB (D65)."""
    c = np.asarray(rgb, dtype=np.float64) / 255.0
    lin = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
    m = np.array([[0.4124564, 0.3575761, 0.1804375],
                  [0.2126729, 0.7151522, 0.0721750],
                  [0.0193339, 0.1191920, 0.9503041]])
    xyz = lin @ m.T / np.array([0.95047, 1.0, 1.08883])
    e = 216 / 24389
    f = np.where(xyz > e, np.cbrt(xyz), (24389 / 27 * xyz + 16) / 116)
    return np.stack([116 * f[..., 1] - 16, 500 * (f[..., 0] - f[..., 1]), 200 * (f[..., 1] - f[..., 2])], -1)


def parse_ldconfig(text: str) -> list[Color]:
    """Solid, opaque, plain-finish colors only (the "LDraw Solid Colours" section)."""
    out, section = [], ""
    for line in text.splitlines():
        s = line.strip()
        if s.startswith("0 // LDraw "):
            section = s[len("0 // LDraw "):]
        m = _LINE.match(s)
        if m and section == "Solid Colours" and not m.group(5).strip():
            h = m.group(3)
            out.append(Color(int(m.group(2)), m.group(1).replace("_", " "),
                             tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))))
    if not out:
        raise ValueError("No solid colors found in LDConfig")
    return out


class Palette:
    def __init__(self, colors: list[Color]):
        self.colors = colors
        self.lab = srgb_to_lab(np.array([c.rgb for c in colors]))

    def nearest(self, lab: np.ndarray) -> np.ndarray:
        """Index of the nearest color by Euclidean CIELAB distance (Delta E 1976)."""
        d = ((np.atleast_2d(lab)[:, None, :] - self.lab[None]) ** 2).sum(-1)
        return d.argmin(1)


@lru_cache
def all_solid() -> dict[int, Color]:
    text = resources.files("pic2brick").joinpath("data/LDConfig.ldr").read_text(encoding="utf-8-sig")
    return {c.code: c for c in parse_ldconfig(text)}


@lru_cache
def load_palette(name: str = "common") -> Palette:
    solid = all_solid()
    if name == "all":
        return Palette(list(solid.values()))
    if name == "common":
        return Palette([solid[c] for c in COMMON_CODES])
    raise ValueError(f"Unknown palette {name!r}")
