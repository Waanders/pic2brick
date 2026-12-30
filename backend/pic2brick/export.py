"""LDraw, CSV and stats output."""
from __future__ import annotations

import csv
import io
from collections import Counter

from .parts import part_for
from .units import BRICK_LDU, BRICK_MM, STUD_LDU, STUD_MM


def ldraw_line(b: dict) -> str:
    """Origin of an LDraw brick is the center of its top face, before studs. -Y is up."""
    x = b["x"] * STUD_LDU + b["w"] * STUD_LDU // 2
    z = b["y"] * STUD_LDU + b["d"] * STUD_LDU // 2
    y = -(b["z"] + 1) * BRICK_LDU
    # The long side of every part lies on LDraw X. Turn 90 degrees when ours is on Y.
    rot = "1 0 0 0 1 0 0 0 1" if b["w"] >= b["d"] else "0 0 1 0 1 0 -1 0 0"
    return f"1 {b['color']} {x} {y} {z} {rot} {b['part']}.dat"


def to_ldr(result: dict, name: str = "model") -> str:
    lines = [f"0 {name}", f"0 Name: {name}.ldr", "0 Author: pic2brick", "0 !LDRAW_ORG Unofficial_Model",
             "0 BFC CERTIFY CCW", ""]
    layer = None
    for b in result["bricks"]:
        if layer is not None and b["z"] != layer:
            lines.append("0 STEP")
        layer = b["z"]
        lines.append(ldraw_line(b))
    lines += ["0 STEP", "0", ""]
    return "\r\n".join(lines)


def parse_ldr(text: str) -> list[tuple[int, tuple[float, ...], tuple[float, ...], str]]:
    """Strict reader for line type 1: (color, position, 3x3 matrix, file). Raises on bad lines."""
    out = []
    for n, raw in enumerate(text.splitlines(), 1):
        t = raw.split()
        if not t or t[0] == "0":
            continue
        if t[0] != "1" or len(t) != 15:
            raise ValueError(f"line {n}: not a valid part reference: {raw!r}")
        num = tuple(float(v) for v in t[2:14])
        out.append((int(t[1]), num[:3], num[3:], t[14]))
    return out


def parts_list(result: dict) -> list[dict]:
    count, hidden = Counter(), Counter()
    for b in result["bricks"]:
        key = (b["part"], b["color"])
        count[key] += 1
        hidden[key] += b["interior"]
    colors = {c["code"]: c for c in result["colors"]}
    names = {(b["part"]): part_for(b["w"], b["d"]).name for b in result["bricks"]}
    return [{"part": p, "name": names[p], "color_code": c, "color": colors[c]["name"], "hex": colors[c]["hex"],
             "quantity": n, "any_color": hidden[(p, c)]}
            for (p, c), n in sorted(count.items(), key=lambda kv: (-kv[1], kv[0]))]


def to_csv(result: dict) -> str:
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["ldraw_part", "part_name", "ldraw_color_code", "color_name", "color_hex", "quantity",
                "of_which_hidden_any_color_works"])
    for r in result["stats"]["parts"]:
        w.writerow([r["part"], r["name"], r["color_code"], r["color"], r["hex"], r["quantity"], r["any_color"]])
    return buf.getvalue()


def dimensions_cm(shape) -> dict:
    x, y, z = shape
    return {"width": round(x * STUD_MM / 10, 1), "depth": round(y * STUD_MM / 10, 1),
            "height": round((z * BRICK_MM) / 10, 1)}
