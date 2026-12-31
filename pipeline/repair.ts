/**
 * Stage 3c: make the layout one connected, grounded piece and strengthen weak joints.
 *
 * For a loose or weakly held group, in this order:
 *   1. re-tile next to it so one brick bridges the gap, or shuffle the bricks around the gap,
 *   2. the same, but recolor a few visible cells so the brick may cross a color border,
 *   3. add support bricks through empty space, from below or above if possible. Where one has to
 *      stand on plates or on a small slope, those become plain bricks, which do have studs.
 * Everything that changed the look, and everything that failed, is reported.
 */
import { components, largerThan, type WeakJoint, weakJoints } from "./connectivity.ts";
import { coords, inside, type Mask, MinHeap, SIDES } from "./grid.ts";
import { type Brick, type Layout, NO_SOCKET, NO_STUD, random, type Swap } from "./layout.ts";
import { BEAM_LENGTHS, FOOTPRINTS, isLow } from "./parts.ts";
import { EMPTY, FREE } from "./voxelize.ts";

export interface RepairReport {
  components_before: number; components_after: number;
  weak_before: number; weak_after: number;
  retiled: number; recolored_cells: number; support_bricks: number;
}
type Cell = [number, number, number];
interface Pair { z: number; ax: number; ay: number; bx: number; by: number }
interface Option { brick: Brick; recolored: number; grip: number }

export const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

export class Repairer {
  readonly support: Mask;
  readonly unresolved: string[] = [];
  readonly report: RepairReport = {
    components_before: 0, components_after: 0, weak_before: 0, weak_after: 0, retiled: 0, recolored_cells: 0, support_bricks: 0,
  };
  private readonly lay: Layout;
  private readonly original: Int16Array;

  constructor(lay: Layout) {
    this.lay = lay;
    this.original = lay.req.slice();
    this.support = new Uint8Array(lay.req.length);
  }

  private eachCell(b: Brick, fn: (i: number) => void) {
    for (let y = b.y; y < b.y + b.d; y++) for (let x = b.x; x < b.x + b.w; x++) fn(this.lay.at(x, y, b.z));
  }

  /** Did the last change attach this group to something, without breaking anything else off? */
  private joined(group: Set<number>, before: number): () => boolean {
    const { lay } = this, bricks = [...group].map((id) => lay.bricks.get(id)!), [b] = bricks;
    const start = lay.at(b.x, b.y, b.z), cells = bricks.reduce((s, b) => s + b.w * b.d, 0);
    return () => largerThan(lay, start, cells) && components(lay).n < before;
  }

  // -- bridging inside the model ---------------------------------------------------

  /** Side by side cells, one in the group and one outside it, spread over the border. */
  private pairs(group: Set<number>, limit = 60): Pair[] {
    const { ids, dims } = this.lay, out: Pair[] = [];
    for (let z = 0; z < dims[2]; z++)
      for (let ax = 0; ax < dims[0]; ax++)
        for (let ay = 0; ay < dims[1]; ay++) {
          const a = ids[this.lay.at(ax, ay, z)];
          if (a < 0 || !group.has(a)) continue;
          for (const [dx, dy] of SIDES) {
            if (!inside(dims, ax + dx, ay + dy, z)) continue;
            const b = ids[this.lay.at(ax + dx, ay + dy, z)];
            if (b >= 0 && !group.has(b)) out.push({ z, ax, ay, bx: ax + dx, by: ay + dy });
          }
        }
    const step = Math.max(1, Math.floor(out.length / limit));
    return out.filter((_, i) => i % step === 0).slice(0, limit + 1);
  }

  /** Bricks covering both cells that would clip onto the group and onto something else, best first. */
  private bridges(group: Set<number>, { z, ax, ay, bx, by }: Pair, recolor: boolean): Option[] {
    const { lay } = this, { ids, req, dims } = lay, s = dims[0] * dims[1], out: Option[] = [];
    for (const [w, d, hiddenOnly] of FOOTPRINTS) {
      if (hiddenOnly) continue; // a bridge is small, and usually visible
      for (let x = Math.max(ax, bx) - w + 1; x <= Math.min(ax, bx); x++)
        for (let y = Math.max(ay, by) - d + 1; y <= Math.min(ay, by); y++) {
          if (x < 0 || y < 0 || x + w > dims[0] || y + d > dims[1]) continue;
          const brick: Brick = { x, y, z, w, d, color: FREE }, tally = new Map<number, number>(), own = new Set<number>();
          let full = true, visible = 0, mine = 0, others = 0;
          this.eachCell(brick, (i) => {
            if (ids[i] < 0 || lay.bricks.get(ids[i])!.kind) { full = false; return; } // slopes stay as they are
            if (group.has(ids[i])) own.add(ids[i]);
            if (req[i] >= 0) { visible++; tally.set(req[i], (tally.get(req[i]) ?? 0) + 1); }
            // What a plain brick here would clip onto: studs below, sockets above.
            for (const j of [z > 0 && !(lay.caps[i - s] & NO_STUD) ? i - s : -1, z < dims[2] - 1 && !(lay.caps[i + s] & NO_SOCKET) ? i + s : -1]) {
              if (j < 0 || ids[j] < 0) continue;
              if (group.has(ids[j])) mine++; else others++;
            }
          });
          if (!full || !others) continue;
          let recolored = 0;
          if (visible) {
            const [color, n] = [...tally].sort((p, q) => q[1] - p[1] || p[0] - q[0])[0];
            brick.color = color;
            recolored = visible - n;
          }
          if (recolored > 0 !== recolor) continue;
          // Without a grip on the group, the new brick must swallow the group entirely.
          const swallows = own.size === group.size && [...own].every((id) => {
            const b = lay.bricks.get(id)!;
            return b.x >= x && b.y >= y && b.x + b.w <= x + w && b.y + b.d <= y + d;
          });
          if (mine || swallows) out.push({ brick, recolored, grip: Math.min(others, mine || 9, 4) });
        }
    }
    return out.sort((p, q) => p.recolored - q.recolored || q.grip - p.grip || q.brick.w * q.brick.d - p.brick.w * p.brick.d
      || p.brick.x - q.brick.x || p.brick.y - q.brick.y || p.brick.w - q.brick.w);
  }

  /** Place a brick and re-tile what it cuts through, in one of several ways. Returns how to undo it. */
  private force(b: Brick, variant: number): () => void {
    const { lay } = this, hit = new Set<number>(), saved: [number, number][] = [];
    this.eachCell(b, (i) => { hit.add(lay.ids[i]); saved.push([i, lay.req[i]]); });
    const rest = lay.retile([...hit], b.z, variant % 2, variant > 1 ? random(variant) : undefined, b);
    if (b.color >= 0) for (const [i, c] of saved) if (c >= 0) lay.req[i] = b.color;
    const token: Swap = lay.swap(hit, [b, ...rest]);
    return () => {
      lay.undo(token);
      for (const [i, c] of saved) lay.req[i] = c;
    };
  }

  private tryBridge(group: Set<number>, accept: () => boolean, budget: number, perPair: number, variants: number): boolean {
    const pairs = this.pairs(group);
    for (const recolor of [false, true]) {
      // First with the slopes left alone. If that fails, a slope at the border may become plain bricks: holding together matters more.
      if (recolor && (this.tryShake(pairs, accept, 40 * (variants - 1)) || this.tryShake(pairs, accept, 40 * (variants - 1), true))) return true;
      const options = pairs.flatMap((p) => this.bridges(group, p, recolor).slice(0, perPair));
      if (recolor) options.sort((p, q) => p.recolored - q.recolored || q.brick.w * q.brick.d - p.brick.w * p.brick.d);
      const unique = [...new Map(options.map((o) => [Object.values(o.brick).join(), o.brick])).values()].slice(0, budget);
      for (let v = 0; v < variants; v++)
        for (const brick of unique) {
          const undo = this.force(brick, v);
          if (accept()) { this.report.retiled++; return true; }
          undo();
        }
    }
    return false;
  }

  /**
   * Randomly re-tile small areas along the border. Finds fixes that need several bricks to change at once.
   * With slopes: slopes and round bricks in the area are replaced by plain bricks too.
   */
  private tryShake(pairs: Pair[], accept: () => boolean, tries: number, slopes = false): boolean {
    const { lay } = this, rng = random(tries);
    for (let t = 0; t < tries && pairs.length; t++) {
      const { ax, ay, z } = pairs[Math.floor(rng() * pairs.length)], r = 1 + (t % 3);
      const near = lay.inWindow({
        x0: Math.max(ax - r, 0), y0: Math.max(ay - r, 0), x1: Math.min(ax + r + 1, lay.dims[0]), y1: Math.min(ay + r + 1, lay.dims[1]),
      }, z).filter((id) => slopes || !lay.bricks.get(id)!.kind);
      if (!near.length) continue; // only slopes and round bricks here
      const token = lay.swap(near, lay.retile(near, z, t % 2, rng, undefined, 8));
      if (accept()) { this.report.retiled++; return true; }
      lay.undo(token);
    }
    return false;
  }

  // -- support bricks ----------------------------------------------------------------

  /**
   * Cheapest route through empty cells that starts and ends with a vertical contact.
   * With sideways it starts and ends next to a brick instead. sideStep is the cost of a step to the side.
   */
  private supportPath(group: Set<number>, sideways = false, sideStep = 1.6): Cell[] | null {
    const { ids, dims } = this.lay;
    const contacts: Cell[] = sideways ? SIDES.map(([x, y]): Cell => [x, y, 0]) : [[0, 0, 1], [0, 0, -1]];
    const touches = (i: number, mine: boolean, dirs = contacts) => {
      const [x, y, z] = coords(dims, i);
      return dirs.some(([a, b, c]) => {
        if (!inside(dims, x + a, y + b, z + c)) return false;
        const j = this.lay.at(x + a, y + b, z + c), id = ids[j];
        // A brick here would not clip onto the sloped side of a slope. It can stand where plates or a small slope are: trySupport makes a brick of those.
        if ((c === 1 && this.lay.caps[j] & NO_SOCKET) || (c === -1 && this.lay.caps[j] & NO_STUD && !isLow(this.lay.bricks.get(id)?.kind))) return false;
        return id >= 0 && group.has(id) === mine;
      });
    };
    const dist = new Map<number, number>(), prev = new Map<number, number>(), heap = new MinHeap();
    for (let i = 0; i < ids.length; i++)
      if (ids[i] < 0 && touches(i, true)) {
        // Prefer hanging below the group: hidden from most angles, and it carries weight.
        const cost = !sideways && touches(i, true, [[0, 0, 1]]) ? 0 : 1;
        dist.set(i, cost);
        heap.push(cost, i);
      }
    const moves: [Cell, number][] = [[[0, 0, -1], 1], [[0, 0, 1], 1.2], ...SIDES.map(([x, y]): [Cell, number] => [[x, y, 0], sideStep])];
    while (heap.size) {
      const [dc, i] = heap.pop();
      if (dc > dist.get(i)!) continue;
      if (touches(i, false)) {
        const path = [coords(dims, i)];
        for (let c = i; prev.has(c);) { c = prev.get(c)!; path.push(coords(dims, c)); }
        return path.reverse();
      }
      const [x, y, z] = coords(dims, i);
      for (const [[a, b, c], cost] of moves) {
        if (!inside(dims, x + a, y + b, z + c)) continue;
        const j = this.lay.at(x + a, y + b, z + c);
        if (ids[j] >= 0 || dc + cost >= (dist.get(j) ?? Infinity)) continue;
        dist.set(j, dc + cost);
        prev.set(j, i);
        heap.push(dc + cost, j);
      }
    }
    return null;
  }

  /** Turn a path into bricks: runs of up to 8, joints doubled in the next layer, 2 x 2 columns. */
  private pathBricks(path: Cell[], color: number): Brick[] | null {
    const { lay } = this, { dims } = lay, out: Brick[] = [], used = new Set(path.map((c) => c.join()));
    const free = (x: number, y: number, z: number) => inside(dims, x, y, z) && lay.ids[lay.at(x, y, z)] < 0;
    const span = (cells: Cell[]): Brick => {
      const xs = cells.map((c) => c[0]), ys = cells.map((c) => c[1]), x = Math.min(...xs), y = Math.min(...ys);
      return { x, y, z: cells[0][2], w: Math.max(...xs) - x + 1, d: Math.max(...ys) - y + 1, color };
    };
    const levels: Cell[][] = [], columns: Cell[] = [];
    for (const c of path) {
      if (levels.at(-1)?.[0][2] === c[2]) levels.at(-1)!.push(c);
      else levels.push([c]);
    }
    for (const run of levels) {
      if (run.length === 1) { columns.push(run[0]); continue; }
      const pieces: Cell[][] = [];
      for (let i = 0; i < run.length;) {
        let j = i + 1;
        while (j < run.length && run[j][0] - run[j - 1][0] === run[i + 1][0] - run[i][0] && run[j][1] - run[j - 1][1] === run[i + 1][1] - run[i][1]) j++;
        const n = BEAM_LENGTHS.find((l) => l <= j - i)!;
        pieces.push(run.slice(i, i + n));
        i += n;
      }
      out.push(...pieces.map(span));
      for (let i = 0; i + 1 < pieces.length; i++) {
        const p = pieces[i].at(-1)!, q = pieces[i + 1][0];
        const tie = [-1, 1].map((dz): Cell[] => [[p[0], p[1], p[2] + dz], [q[0], q[1], q[2] + dz]])
          .find((t) => t.every((c) => free(...c) && !used.has(c.join())));
        if (!tie) return null;
        out.push(span(tie));
        for (const c of tie) used.add(c.join());
      }
    }
    // Widen each vertical column to 2 x 2 where there is room.
    columns.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
    for (let i = 0; i < columns.length;) {
      let j = i + 1;
      while (j < columns.length && columns[j][0] === columns[i][0] && columns[j][1] === columns[i][1] && columns[j][2] === columns[j - 1][2] + 1) j++;
      const [x, y] = columns[i], zs = columns.slice(i, j).map((c) => c[2]);
      const corner = [[0, 0], [-1, 0], [0, -1], [-1, -1]].find(([ox, oy]) => [0, 1].every((a) => [0, 1].every((b) => zs.every((z) => {
        const cx = x + ox + a, cy = y + oy + b;
        return free(cx, cy, z) && ((cx === x && cy === y) || !used.has([cx, cy, z].join()));
      }))));
      for (const z of zs) {
        const b: Brick = corner ? { x: x + corner[0], y: y + corner[1], z, w: 2, d: 2, color } : { x, y, z, w: 1, d: 1, color };
        out.push(b);
        for (let cx = b.x; cx < b.x + b.w; cx++) for (let cy = b.y; cy < b.y + b.d; cy++) used.add([cx, cy, z].join());
      }
      i = j;
    }
    return out;
  }

  /** Try the cheapest route first, then one that mostly goes straight up or down, which needs no joints. */
  private trySupport(group: Set<number>, accept: () => boolean, maxCells = Infinity): boolean {
    return [1.6, 12].some((sideStep) => {
      const { lay } = this, path = this.supportPath(group, false, sideStep);
      if (!path || path.length > maxCells) return false;
      // Match the color of the part being supported.
      const [x, y, z] = path[0];
      const color = [z + 1, z - 1].filter((k) => k >= 0 && k < lay.dims[2])
        .map((k) => lay.bricks.get(lay.ids[lay.at(x, y, k)])?.color ?? FREE).find((c) => c >= 0) ?? FREE;
      const bricks = this.pathBricks(path, color);
      if (!bricks) return false;
      // Plates and small slopes right under the route have no stud at the height of a brick: plain bricks take their place.
      const low = new Map<number, Brick>();
      for (const b of bricks)
        if (b.z > 0) this.eachCell({ ...b, z: b.z - 1 }, (i) => { const under = lay.bricks.get(lay.ids[i]); if (under && isLow(under.kind)) low.set(lay.ids[i], under); });
      const raised = lay.swap(low.keys(), [...low.values()].flatMap((b) => lay.cover([b], b.z)));
      const token = lay.swap([], bricks);
      if (!accept()) { lay.undo(token); lay.undo(raised); return false; }
      for (const b of bricks) this.eachCell(b, (i) => { lay.req[i] = color; this.support[i] = 1; });
      return true;
    });
  }

  /** Last resort: a two-layer beam between side faces, locked in by re-tiling both ends. */
  private tryBeam(group: Set<number>, before: number): boolean {
    const { lay } = this, { dims } = lay, path = this.supportPath(group, true);
    if (!path) return false;
    const cells = new Set(path.map((c) => lay.at(...c)));
    const second = [1, -1].map((dz) => path.map(([x, y, z]): Cell => [x, y, z + dz])).find((cs) =>
      cs.every((c) => inside(dims, ...c) && (lay.ids[lay.at(...c)] < 0 || cells.has(lay.at(...c)))));
    if (!second) return false;
    for (const c of second) cells.add(lay.at(...c));
    const saved = { ids: lay.ids.slice(), bricks: new Map(lay.bricks), req: lay.req.slice(), support: this.support.slice(), retiled: this.report.retiled, nextId: lay.nextId };
    for (const i of cells) { lay.req[i] = FREE; this.support[i] = 1; }
    const area = dims[0] * dims[1];
    for (const z of [...new Set([...cells].map((i) => Math.floor(i / area)))].sort((a, b) => a - b)) {
      const need = new Int16Array(area).fill(EMPTY);
      for (const i of cells) if (Math.floor(i / area) === z) need[i % area] = FREE;
      lay.swap([], lay.tile(need, lay.whole(), z, z % 2));
    }
    for (let round = 0; round < 40; round++) {
      const { of, n } = components(lay);
      if (n < before) return true;
      const members = Array.from({ length: n }, () => new Set<number>());
      of.forEach((c, id) => { if (c >= 0) members[c].add(id); });
      const touched = [...new Set([...cells].map((i) => of[lay.ids[i]]))].sort((a, b) => members[a].size - members[b].size || a - b);
      if (!touched.some((c) => this.tryBridge(members[c], this.joined(members[c], n), 60, 16, 3))) break;
    }
    lay.ids = saved.ids;
    lay.bricks = saved.bricks;
    lay.nextId = saved.nextId;
    lay.req.set(saved.req);
    this.support.set(saved.support);
    this.report.retiled = saved.retiled;
    return false;
  }

  // -- driver -------------------------------------------------------------------------

  connect(progress?: (f: number) => void): void {
    const { lay, report } = this;
    let { of, n } = components(lay);
    report.components_before = n;
    const failed = new Set<string>();
    const grouped = () => {
      const groups = Array.from({ length: n }, () => ({ members: new Set<number>(), cells: 0, grounded: false }));
      for (const [id, b] of lay.bricks) {
        const g = groups[of[id]];
        g.members.add(id);
        g.cells += b.w * b.d;
        g.grounded ||= b.z === 0;
      }
      groups.sort((a, b) => +b.grounded - +a.grounded || b.cells - a.cells); // the main body is the largest one on the ground
      return { main: groups[0], loose: groups.slice(1).sort((a, b) => a.cells - b.cells) };
    };
    while (n > 1) {
      const before = n;
      const fixed = grouped().loose.some(({ members }) => {
        const key = [...members].join();
        if (failed.has(key)) return false;
        const accept = this.joined(members, before);
        if (this.tryBridge(members, accept, 200, 16, 5) || this.trySupport(members, accept) || this.tryBeam(members, before)) return true;
        failed.add(key);
        return false;
      });
      if (!fixed) break;
      ({ of, n } = components(lay));
      progress?.(1 - n / report.components_before);
    }
    report.components_after = n;
    if (n > 1)
      for (const { members } of grouped().loose) {
        const b = lay.bricks.get(Math.min(...members))!;
        this.unresolved.push(`A group of ${plural(members.size, "brick")} near ${this.where(b)} is not attached to the model.`);
      }
  }

  private where(b: Brick) { return `column ${b.x + 1}, row ${b.y + 1}, layer ${b.z + 1}`; }

  strengthen(attempts = 60): void {
    const { lay, report } = this;
    const badness = (ws: WeakJoint[]) => ws.reduce((s, w) => s + w.cells / w.studs, 0);
    const spot = (w: WeakJoint) => JSON.stringify([lay.bricks.get(w.a), lay.bricks.get(w.b)]);
    let weak = weakJoints(lay), score = badness(weak);
    report.weak_before = weak.length;
    const skip = new Set<string>();
    for (let t = 0; t < attempts && weak.length; t++) {
      const w = weak.sort((a, b) => b.cells / b.studs - a.cells / a.studs || a.a - b.a || a.b - b.b).find((j) => !skip.has(spot(j)));
      if (!w) break;
      const accept = () => components(lay).n <= report.components_after && badness(weakJoints(lay)) < score - 1e-6;
      const here = spot(w), side = new Set(w.side);
      if (this.tryBridge(side, accept, 24, 4, 1) || this.trySupport(side, accept, 6)) {
        weak = weakJoints(lay);
        score = badness(weak);
      } else skip.add(here);
    }
    report.weak_after = weak.length;
    weak.sort((a, b) => b.cells - a.cells);
    for (const w of weak.slice(0, 10))
      this.unresolved.push(`Weak spot near ${this.where(lay.bricks.get(w.b)!)}: ${plural(w.cells, "cell")} held by ${plural(w.studs, "stud")}. Handle with care.`);
    if (weak.length > 10) this.unresolved.push(`${plural(weak.length - 10, "more weak spot")} not listed.`);
  }

  isSupport(b: Brick): boolean {
    let yes = false;
    this.eachCell(b, (i) => { yes ||= this.support[i] === 1; });
    return yes;
  }

  run(progress?: (f: number) => void): this {
    this.connect(progress);
    this.strengthen();
    this.original.forEach((c, i) => { if (c >= 0 && c !== this.lay.req[i]) this.report.recolored_cells++; });
    for (const b of this.lay.bricks.values()) if (this.isSupport(b)) this.report.support_bricks++;
    return this;
  }
}
