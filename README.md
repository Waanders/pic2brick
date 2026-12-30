# Pic2Brick

Turns one photo of an object into a buildable, LEGO-compatible brick model, with a 3D viewer, a building file and a parts list.

1. **Photo to 3D shape.** A hosted image-to-3D model (Tripo). This is the only AI step.
2. **Shape to colored cells.** The shape is scaled and turned into solid cells of 1 x 1 stud x 1 brick (8 x 8 x 9.6 mm), each with the nearest real brick color.
3. **Cells to bricks.** Plain, deterministic code places the bricks, checks which brick holds on to which, and repairs loose parts.

## Setup

You need Python 3.11 or newer and Node 22 or newer.

```bash
cd backend
python3 -m venv .venv
.venv/bin/pip install -e ".[server,dev]"
cd ../frontend
npm ci
npm run build
```

Start it from the repository root:

```bash
backend/.venv/bin/uvicorn pic2brick.server:app
```

Open http://127.0.0.1:8000. Without an API key it runs in demo mode: your photo is not used and you get a sample shape.

### Use real photos

Create an API key in the [Tripo console](https://developers.tripo3d.ai/en/keys), then:

```bash
cp .env.example .env      # and fill in TRIPO_API_KEY
backend/.venv/bin/uvicorn pic2brick.server:app --env-file .env
```

The key stays on the server and is never sent to the browser. Your photo is sent to Tripo, without its metadata (location, camera). According to Tripo's documentation on 2026-12-30, one textured model costs 40 credits, about $0.40. Rebuilding with another size reuses the shape and costs nothing.

**There is no login.** Anyone who can open the page can spend your credits and, with a model's link, see that model. Keep it on your own computer or put it behind a login. Photos and models stay in `data/jobs/` until you delete them.

## Command line

The pipeline works without the web server, on a mesh you already have:

```bash
backend/.venv/bin/pic2brick model.glb -o out --size 48 --hollow
backend/.venv/bin/pic2brick tee -o out        # test shapes: sphere, torus, torus-upright, tee
```

It writes `.json` (for the viewer), `.ldr` and `.csv`. Exit code 2 means the bricks do not form one connected piece. Use `--up` when the model lies on its side, and `--palette all` to allow every solid LDraw color.

## Development

```bash
cd backend && .venv/bin/pytest -n auto
cd frontend && npm test
cd frontend && npm run dev                     # with the server on port 8000
cd backend && .venv/bin/python scripts/verify_ldraw_parts.py   # needs internet
```

| Module in `backend/pic2brick` | Job |
|---|---|
| `providers.py` | photo to mesh: mock and Tripo |
| `meshio.py`, `voxelize.py`, `hollow.py` | mesh to colored cells |
| `layout.py` | tile each layer, prefer large bricks and staggered joints |
| `connectivity.py`, `repair.py` | find and fix loose or weak parts |
| `export.py` | LDraw, CSV, statistics |
| `jobs.py`, `server.py` | background jobs and HTTP API |

To add plates, slopes or tiles, start with `data/parts.json`. Plates also need a finer vertical grid (3 plates = 1 brick).

## Limits

- **The back is a guess.** One photo cannot show it. Check the "3D shape" tab before blaming the bricks.
- **Connected is not the same as strong.** Connections are counted in shared studs. Weak joints and tipping are flagged by simple rules, not a strength calculation.
- **Some colors may not exist for some parts.** LDraw has no availability data. The default color list is a judgment of what is still commonly sold (`COMMON_CODES` in `palette.py`).
- **Building order.** A brick with nothing underneath has to be clipped to the layer above first. The building notes say how many there are.
- **Changes to the shape.** To hold a model together, some cells may be recolored and some bricks added. Both are always reported.

## Sources

`LDConfig.ldr` (2024-04-05) is the color file of the [LDraw](https://www.ldraw.org) project, copied from a GitHub mirror. LDraw licenses its parts under CC BY, but this file carries no license line of its own, so check that before you redistribute the app. Sample meshes: see `backend/pic2brick/data/samples/README.md`. LEGO is a trademark of the LEGO Group, which does not sponsor or endorse this project.
