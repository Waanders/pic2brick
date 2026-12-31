# Pic2Brick

Turns one photo of an object into a buildable, LEGO-compatible brick model, with a 3D viewer, a building file and a parts list.

1. **Photo to 3D shape.** A hosted image-to-3D model (Tripo). This is the only AI step.
2. **Shape to colored cells.** The shape is scaled and turned into solid cells of 1 x 1 stud x 1 brick (8 x 8 x 9.6 mm), each with the nearest real brick color.
3. **Cells to bricks.** Plain, deterministic code places the bricks, checks which brick holds on to which, and repairs loose parts.

Models are 16 to 256 studs on their longest side, which is 13 cm to 2 m. There are 48 kinds of parts:

- 20 plain bricks: 1 x 1 to 1 x 16, 2 x 2 to 2 x 10, and the wide 4 x 6, 4 x 10, 4 x 12, 8 x 8 and 8 x 16. The wide ones are only placed where no part of them can be seen, so any color works for them.
- 14 plates, a third of a brick high: 1 x 1 to 1 x 12 and 2 x 2 to 2 x 10. For tops that end between two layers.
- 4 slopes (2 x 1 to 2 x 4) and 2 upside-down slopes (2 x 1 and 2 x 2), for sides that slant at about 45 degrees.
- 2 corner slopes (2 x 2, one of them upside down), where two such sides meet around a corner.
- 2 small slopes (1 x 1 and 1 x 2, two thirds of a brick high, about 30 degrees), for tops that slant gently.
- 2 round bricks and 2 round plates (1 x 1 and 2 x 2), for thin round poles and round tips.

No tiles, and nothing is built sideways. Plates are only used on top: the grid is still one brick high, and a top cell holds one or two plates instead of a brick.

## How it builds

The way a set is built, as far as these parts allow:

- **Equal halves.** If the shape is nearly its own mirror image, left to right or front to back, the mirror plane is put between two studs and both halves get the same cells, the same colors and the same bricks. Where the two sides really differ (an arm up on one side, a logo, a knob), they stay different. The result names the share of bricks that have a mirror image.
- **Slopes.** A cell that the shape fills about half, slanting down steeply to the outside, becomes the sloped half of a slope part. Slanting the other way, an upside-down slope. Where two of them meet around a corner, one corner slope takes the place of both.
- **Tops in thirds.** Where the shape ends about a third of a layer above a brick, that brick gets one plate on top. Where it ends about two thirds up, two plates take the place of the brick. Where such a top leans to one side, it gets a small slope instead.
- **Round parts.** A 1 x 1 or 2 x 2 column that stands free on all sides, with open corners in the shape, gets round bricks, and round plates on top.
- **Large bricks first, joints staggered,** as before.

Mirroring can be switched off, and so can all parts other than plain bricks, in the page under Adjust and on the command line.

The largest size takes time and memory. Measured on a 4-core cloud machine: a solid ball of 256 studs took 4 minutes and 1.3 GB, and has 271,000 parts. Hollow, it took a minute and a half and 1.5 GB, and has 152,000. A solid mushroom of 256 studs took just under 3 minutes and has 161,000 parts. At 64 studs most models are done in seconds.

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

It writes `.json` (for the viewer), `.ldr`, `.csv` and `.xml` (the BrickLink wanted list). Exit code 2 means the bricks do not form one connected piece. Use `--up` when the model lies on its side, `--palette all` to allow every solid LDraw color, and `--no-symmetry` or `--no-slopes` for the plain way of building.

## Ordering the bricks

The page has an "Order list for BrickLink" download. On bricklink.com, go to Wanted, Upload, and choose the file. BrickLink then finds shops that have the parts. Nothing is ordered from this app.

- Visible bricks are listed by part and color. Bricks that nobody can see are listed per part without a color, which BrickLink reads as "any color", so you can take the cheapest.
- The parts list (`.csv`) has the BrickLink part number and color number too.
- **Not verified:** the file follows BrickLink's published format, but it was never uploaded to BrickLink from here. The part numbers of the five wide bricks were not looked up, they are assumed equal to the LDraw numbers. The other numbers were read from BrickLink set inventories. Whether a part exists in a color is not checked.
- BrickLink has no API for buyers: its API is for shop owners. BrickOwl has an API call that fills a cart without a key (at most 300 lots), and LEGO's Pick a Brick takes an uploaded list of element numbers. Neither is built in.

## Development

```bash
npm test                 # all tests
npm run check            # types
npm run dev:server       # restarts when the code changes
npm run dev:web          # in a second terminal, the page with live reload
npm run verify-parts     # check part numbers, sizes, studs and slope direction against LDraw, needs internet
```

Node runs the TypeScript files directly, so only the web page has a build step.

| Files | Job |
|---|---|
| `pipeline/mesh.ts`, `voxelize.ts`, `hollow.ts` | mesh to colored cells, mirror plane, which cells get slopes or plates |
| `pipeline/layout.ts` | place slopes and plates, tile the rest of each layer, prefer large bricks and staggered joints, mirrored pairs |
| `pipeline/connectivity.ts`, `repair.ts` | find and fix loose or weak parts |
| `pipeline/export.ts` | LDraw, CSV, parts list, BrickLink wanted list |
| `server/providers.ts` | photo to mesh: mock and Tripo |
| `server/jobs.ts`, `worker.ts` | background jobs, each in its own thread |
| `server/app.ts`, `photo.ts` | HTTP API, photo checks |
| `web/` | the page and the 3D viewer |

Parts are listed in `assets/parts.json`. The rules for mirroring, slopes, plates and round parts are thresholds chosen by eye on the sample models and on simple test shapes, not measured against real sets: `MIRROR_MATCH`, `MIRROR_COLOR`, `SLOPE_FILL`, `STEEP`, `CHEESE_LEAN`, `CORNER_FILL` and `ROUND_COVER` in `pipeline/voxelize.ts`, and the limits in `findTops` there.

## Limits

- **The back is a guess.** One photo cannot show it. Check the "3D shape" tab before blaming the bricks.
- **Connected is not the same as strong.** Connections are counted in shared studs. Weak joints and tipping are flagged by simple rules, not a strength calculation.
- **Some colors may not exist for some parts.** LDraw has no availability data. The default color list is a judgment of what is still commonly sold (`COMMON_CODES` in `pipeline/palette.ts`). Which bricks count as "wide, hide them" is also a judgment (`hidden_only` in `assets/parts.json`). The long visible bricks (1 x 10 to 1 x 16, 2 x 10) exist in fewer colors than the short ones.
- **The viewer at large sizes.** Above 20,000 visible bricks they are drawn as plain boxes, and bricks that are closed in on all sides are not drawn until you slide the layers down to them. Tested with 120,000 bricks in Chrome without a graphics card, not on phones.
- **Mirroring.** Only a mirror plane along the grid is found, so turn a model that stands at an angle with the Turn slider. Only one plane is used, also when a shape has two. Because the plane lies between two studs, a thin part on the middle line (an antenna, a nose) comes out 2 studs wide. On the sample models at 64 studs, 87 to 100% of the bricks have a mirror image. The rest is mostly where the two sides of the source differ, and a few bricks that the repair step moved.
- **Slopes and plates.** There are two steepnesses: one stud for every brick of height (the slopes), and about half of that (the small slopes, on tops only). Steeper sides still get steps, and so do gently slanting undersides. Plates and small slopes only lie on top, on a whole brick, and nothing is ever built on them: an underside or a wall is never refined to thirds. Two plates on each other always have the same footprint, so their joints line up. With all of this switched on, the samples at 64 studs have 15 to 73% more parts than with plain bricks only (duck 3,392 against 1,956, mushroom 5,634 against 3,776), because these parts are small.
- **Bumpy tops.** A top that the source shape leaves slightly uneven now shows that as steps of one plate, where it used to round to whole bricks.
- **Building order.** A brick with nothing underneath has to be clipped to the layer above first. The building notes say how many there are. Upside-down slopes add to that number.
- **Changes to the shape.** To hold a model together, some cells may be recolored and some bricks added. Both are always reported. A slope or a plate next to a loose part, or under a brick that was added, may also be replaced by plain bricks, which is not reported separately.

## Sources

`assets/bricklink-colors.json` maps LDraw colors to BrickLink color numbers. It comes from the color table of BrickLink Studio, as found in two copies on GitHub that agree with each other, not from bricklink.com itself, which could not be read from here. BrickLink part numbers were read from three set inventories on bricklink.com on 2026-12-31.

`assets/LDConfig.ldr` (2024-04-05) is the color file of the [LDraw](https://www.ldraw.org) project, copied from a GitHub mirror. LDraw licenses its parts under CC BY, but this file carries no license line of its own, so check that before you redistribute the app. Sample meshes: see `assets/samples/README.md`. LEGO is a trademark of the LEGO Group, which does not sponsor or endorse this project.
