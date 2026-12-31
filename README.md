# Pic2Brick

Turns one photo of an object into a buildable, LEGO-compatible brick model, with a 3D viewer, a building file and a parts list.

1. **Photo to 3D shape.** A hosted image-to-3D model (Tripo). This is the only AI step.
2. **Shape to colored cells.** The shape is scaled and turned into solid cells of 1 x 1 stud x 1 brick (8 x 8 x 9.6 mm), each with the nearest real brick color.
3. **Cells to bricks.** Plain, deterministic code places the bricks, checks which brick holds on to which, and repairs loose parts.

Models are 16 to 256 studs on their longest side, which is 13 cm to 2 m. The tiler uses 20 brick sizes: 1 x 1 to 1 x 16, 2 x 2 to 2 x 10, and the wide 4 x 6, 4 x 10, 4 x 12, 8 x 8 and 8 x 16. The wide ones are only placed where no part of them can be seen, so any color works for them.

The largest size takes time and memory. Measured on a 4-core cloud machine: a solid ball of 256 studs took a little over 3 minutes and 1.3 GB, and has 213,000 bricks. Hollow, it took 1 minute and has 99,000. At 64 studs most models are done in seconds.

## Setup

You need Node 22.18 or newer. Nothing else.

```bash
npm install
npm start
```

Open http://127.0.0.1:8000. Without an API key it runs in demo mode: your photo is not used and you get a sample shape.

### Use real photos

Create an API key in the [Tripo console](https://developers.tripo3d.ai/en/keys), then:

```bash
cp .env.example .env      # fill in TRIPO_API_KEY
npm start
```

The key stays on the server and is never sent to the browser. Your photo is sent to Tripo, without its metadata (location, camera). According to Tripo's documentation on 2026-12-30, one textured model costs 40 credits, about $0.40. Rebuilding with another size reuses the shape and costs nothing.

**There is no login.** Anyone who can open the page can spend your credits and, with a model's link, see that model. Keep it on your own computer or put it behind a login. Photos and models stay in `data/jobs/` until you delete them.

## Command line

The pipeline works without the web server, on a `.glb` or `.gltf` file you already have:

```bash
npm run -s brick -- model.glb -o out --size 48 --hollow
npm run -s brick -- tee -o out        # test shapes: sphere, torus, torus-upright, tee
```

It writes `.json` (for the viewer), `.ldr` and `.csv`. Exit code 2 means the bricks do not form one connected piece. Use `--up` when the model lies on its side, and `--palette all` to allow every solid LDraw color.

## Development

```bash
npm test                 # all tests
npm run check            # types
npm run dev:server       # restarts when the code changes
npm run dev:web          # in a second terminal, the page with live reload
npm run verify-parts     # check part numbers and sizes against LDraw, needs internet
```

Node runs the TypeScript files directly, so only the web page has a build step.

| Files | Job |
|---|---|
| `pipeline/mesh.ts`, `voxelize.ts`, `hollow.ts` | mesh to colored cells |
| `pipeline/layout.ts` | tile each layer, prefer large bricks and staggered joints |
| `pipeline/connectivity.ts`, `repair.ts` | find and fix loose or weak parts |
| `pipeline/export.ts` | LDraw, CSV, parts list |
| `server/providers.ts` | photo to mesh: mock and Tripo |
| `server/jobs.ts`, `worker.ts` | background jobs, each in its own thread |
| `server/app.ts`, `photo.ts` | HTTP API, photo checks |
| `web/` | the page and the 3D viewer |

To add plates, slopes or tiles, start with `assets/parts.json`. Plates also need a finer vertical grid (3 plates = 1 brick).

## Limits

- **The back is a guess.** One photo cannot show it. Check the "3D shape" tab before blaming the bricks.
- **Connected is not the same as strong.** Connections are counted in shared studs. Weak joints and tipping are flagged by simple rules, not a strength calculation.
- **Some colors may not exist for some parts.** LDraw has no availability data. The default color list is a judgment of what is still commonly sold (`COMMON_CODES` in `pipeline/palette.ts`). Which bricks count as "wide, hide them" is also a judgment (`hidden_only` in `assets/parts.json`). The long visible bricks (1 x 10 to 1 x 16, 2 x 10) exist in fewer colors than the short ones.
- **The viewer at large sizes.** Above 20,000 visible bricks they are drawn as plain boxes, and bricks that are closed in on all sides are not drawn until you slide the layers down to them. Tested with 120,000 bricks in Chrome without a graphics card, not on phones.
- **Building order.** A brick with nothing underneath has to be clipped to the layer above first. The building notes say how many there are.
- **Changes to the shape.** To hold a model together, some cells may be recolored and some bricks added. Both are always reported.

## Sources

`assets/LDConfig.ldr` (2024-04-05) is the color file of the [LDraw](https://www.ldraw.org) project, copied from a GitHub mirror. LDraw licenses its parts under CC BY, but this file carries no license line of its own, so check that before you redistribute the app. Sample meshes: see `assets/samples/README.md`. LEGO is a trademark of the LEGO Group, which does not sponsor or endorse this project.
