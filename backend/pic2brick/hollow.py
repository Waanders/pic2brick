"""Optional hollowing with internal pillars under wide ceilings."""
from __future__ import annotations

import numpy as np
from scipy import ndimage

from .voxelize import EMPTY, VoxelModel


def hollow(model: VoxelModel, shell: int = 2, max_span: int = 4) -> tuple[VoxelModel, int]:
    """Remove hidden cells deeper than `shell`. Returns the model and the number of pillars.

    Depth uses the full 3x3x3 neighborhood, so on a slope the shell of one layer
    always overlaps the shell of the next. A ceiling cell further than max_span
    studs from a wall or pillar gets a 2x2 pillar down to the first solid cell.
    """
    if shell < 1:
        raise ValueError("Shell thickness must be at least 1")
    void = ndimage.binary_erosion(model.filled, np.ones((3, 3, 3), bool), iterations=shell, border_value=0)
    pillars = 0
    nx, ny, nz = void.shape
    for z in range(nz - 2, -1, -1):
        while True:
            ceiling = void[:, :, z] & ~void[:, :, z + 1]
            if not ceiling.any():
                break
            d = ndimage.distance_transform_cdt(np.pad(void[:, :, z], 1), "chessboard")[1:-1, 1:-1]
            d = np.where(ceiling, d, 0)
            if d.max() <= max_span:
                break
            x, y = np.unravel_index(d.argmax(), d.shape)
            for i in (x, x + 1):
                for j in (y, y + 1):
                    k = z
                    while i < nx and j < ny and k >= 0 and void[i, j, k]:
                        void[i, j, k] = False
                        k -= 1
            pillars += 1
    color = model.color.copy()
    color[void] = EMPTY
    return VoxelModel(model.filled & ~void, color, model.mesh_to_grid, list(model.warnings)), pillars
