import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { heightOf, layOut, middleOf, type Batch, type BrickLayout } from "./brickLayout";
import type { Brick, Result } from "./types";

const H = 9.6 / 8;           // brick height in studs
const GAP = 0.02;            // visible joint between bricks
const STUD_R = 0.3, STUD_H = 0.2125; // 4.8 mm across, 1.7 mm high
const SUPPORT = new THREE.Color("#ff00c8");
/** Above this many bricks they are drawn as plain boxes, which takes a ninth of the triangles. */
const DETAILED = 20_000;

/** A stud without its underside. Fewer sides when there are very many. */
function studGeometry(count: number): THREE.BufferGeometry {
  const sides = count <= 30_000 ? 16 : count <= 150_000 ? 10 : 6;
  const wall = new THREE.CylinderGeometry(STUD_R, STUD_R, STUD_H, sides, 1, true);
  const cap = new THREE.CircleGeometry(STUD_R, sides).rotateX(-Math.PI / 2).translate(0, STUD_H / 2, 0);
  return mergeGeometries([wall, cap]).translate(0, STUD_H / 2 - GAP / 2, 0);
}

/**
 * The side that a slope shows: down to a 4 LDU lip, or the same upside down. x: along the slope, in studs from the middle.
 * y: up, 0 to 1 of the part's height. The small slope is 1 stud deep and ends in a narrow flat top.
 */
const PROFILE = {
  slope: [[-1, 0], [1, 0], [1, 4 / 24], [0, 1], [-1, 1]],
  inverted: [[-1, 0], [0, 0], [1, 20 / 24], [1, 1], [-1, 1]],
  cheese: [[-0.5, 0], [0.5, 0], [0.5, 4 / 16], [-0.3, 1], [-0.5, 1]],
} as const;

/**
 * A corner slope: a 2 x 2 part with one full cell, that goes down to a lip toward DIRS[dir] and toward the next direction.
 * Upside down it is the same shape turned over. Every face is flat and the shape has no dents, so each face is a fan of triangles.
 */
function cornerGeometry(dir: number, upside: boolean): THREE.BufferGeometry {
  const lip = 4 / 24, DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]], [ax, ay] = DIRS[dir], [bx, by] = DIRS[(dir + 1) % 4];
  // u runs toward the first sloped side, v toward the second, both -1 to 1. h is the height, 0 to 1.
  const faces = [
    [[-1, -1, 1], [0, -1, 1], [0, 0, 1], [-1, 0, 1]],                    // the top of the full cell
    [[0, -1, 1], [1, -1, lip], [1, 1, lip], [0, 0, 1]],                  // the slope toward u
    [[0, 0, 1], [1, 1, lip], [-1, 1, lip], [-1, 0, 1]],                  // the slope toward v
    [[-1, -1, 0], [1, -1, 0], [1, -1, lip], [0, -1, 1], [-1, -1, 1]],    // the two upright sides
    [[-1, 1, 0], [-1, -1, 0], [-1, -1, 1], [-1, 0, 1], [-1, 1, lip]],
    [[1, -1, 0], [1, 1, 0], [1, 1, lip], [1, -1, lip]],                  // the two lips
    [[1, 1, 0], [-1, 1, 0], [-1, 1, lip], [1, 1, lip]],
    [[-1, -1, 0], [-1, 1, 0], [1, 1, 0], [1, -1, 0]],                    // the underside
  ];
  const wide = 1 - GAP / 2, high = H - GAP, out: number[] = [];
  // Grid x is world x, up is world y, grid y is world -z.
  const place = ([u, v, h]: number[]) => new THREE.Vector3((u * ax + v * bx) * wide, ((upside ? 1 - h : h) - 0.5) * high, -(u * ay + v * by) * wide);
  for (const face of faces) {
    const p = face.map(place), n = new THREE.Vector3().subVectors(p[1], p[0]).cross(new THREE.Vector3().subVectors(p[2], p[0]));
    const middle = p.reduce((s, q) => s.add(q), new THREE.Vector3()).divideScalar(p.length);
    // Seen from outside, corners go counterclockwise. The middle of the part is near the origin, which lies inside it.
    if (n.dot(middle.sub(new THREE.Vector3(-0.3 * (ax + bx), 0, 0.3 * (ay + by)))) < 0) p.reverse();
    for (let i = 1; i + 1 < p.length; i++) out.push(...p[0].toArray(), ...p[i].toArray(), ...p[i + 1].toArray());
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(out, 3));
  g.computeVertexNormals();
  return g;
}

/** The body of one kind of part, centered, in world orientation. Studs are separate. */
function bodyGeometry({ w, d, kind, dir }: Batch, detailed: boolean): THREE.BufferGeometry {
  const high = heightOf({ kind }) * H - GAP;
  if (kind === "corner" || kind === "corner_inverted") return cornerGeometry(dir!, kind === "corner_inverted");
  if (kind === "round" || kind === "round_plate") return new THREE.CylinderGeometry(w / 2 - GAP / 2, w / 2 - GAP / 2, high, detailed ? 32 : 12);
  if (kind === "slope" || kind === "inverted" || kind === "cheese") {
    const across = dir! % 2 === 0 ? d : w, [dx, dy] = [[1, 0], [0, 1], [-1, 0], [0, -1]][dir!], deep = kind === "cheese" ? 1 : 2;
    const shape = new THREE.Shape(PROFILE[kind].map(([x, y]) => new THREE.Vector2(x * (1 - GAP / deep), (y - 0.5) * high)));
    const g = new THREE.ExtrudeGeometry(shape, { depth: across - GAP, bevelEnabled: false }).translate(0, 0, -(across - GAP) / 2);
    // The profile runs along the slope, and the part is as wide as it is extruded. A rotation: grid +y is world -z.
    return g.applyMatrix4(new THREE.Matrix4().set(dx, 0, dy, 0, 0, 1, 0, 0, -dy, 0, dx, 0, 0, 0, 0, 1));
  }
  const size = [w - GAP, high, d - GAP] as const;
  return detailed ? new RoundedBoxGeometry(...size, 1, 0.045) : new THREE.BoxGeometry(...size);
}

/** Draws the edges of every brick of one shape. Each brick has its own place and color. */
const LINES = {
  vertexShader: "attribute vec3 offset; attribute vec3 tint; varying vec3 vTint; void main() { vTint = tint; gl_Position = projectionMatrix * modelViewMatrix * vec4(position + offset, 1.0); }",
  fragmentShader: "uniform float opacity; varying vec3 vTint; void main() { gl_FragColor = vec4(vTint, opacity);\n#include <colorspace_fragment>\n}",
};
/** Surfaces sit a hair behind their own outline, so the wireframe on top never flickers. */
const BEHIND = { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 };

/** Lines are thin: darker than the brick they outline, or lighter when the brick is nearly black. */
function lineColor(c: THREE.Color, out: THREE.Color): THREE.Color {
  const light = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
  return light > 0.05 ? out.copy(c).multiplyScalar(0.3) : out.copy(c).lerp(WHITE, 0.3);
}
const WHITE = new THREE.Color("#ffffff");

export type Mode = "bricks" | "mesh";

/** Grid cells (x, y, z up) to three.js (y up), centered on the floor. A pure rotation, never a mirror. */
function gridToWorld([nx, ny]: readonly number[]): THREE.Matrix4 {
  return new THREE.Matrix4().set(1, 0, 0, -nx / 2, 0, 0, H, 0, 0, -1, 0, ny / 2, 0, 0, 0, 1);
}

function dispose(o: THREE.Object3D) {
  o.traverse((c) => {
    if (c instanceof THREE.InstancedMesh) c.dispose();
    if (c instanceof THREE.Mesh || c instanceof THREE.LineSegments) {
      c.geometry.dispose();
      for (const m of [c.material].flat()) {
        for (const v of Object.values(m)) if (v instanceof THREE.Texture) v.dispose();
        m.dispose();
      }
    }
  });
  o.removeFromParent();
}

export class Viewer {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(35, 1, 0.1, 2000);
  private controls: OrbitControls;
  private sun = new THREE.DirectionalLight("#ffffff", 2.0);
  private floor: THREE.Mesh;
  private observer: ResizeObserver;
  private pending = 0;
  private bricks: {
    group: THREE.Group;
    seen: THREE.InstancedMesh[]; // per footprint: the bricks with an open side
    cut: THREE.InstancedMesh[];  // per footprint: the hidden bricks of the top layer, refilled when the layer changes
    open: THREE.InstancedMesh; top: THREE.InstancedMesh; // studs, same idea
    // The wireframe, made when first asked for. wires outline `seen`, cutWires outline `cut`.
    lines: THREE.Group | null; wires: THREE.LineSegments<THREE.InstancedBufferGeometry>[]; cutWires: THREE.LineSegments<THREE.InstancedBufferGeometry>[];
    layout: BrickLayout; result: Result; world: THREE.Matrix4;
  } | null = null;
  private mesh: THREE.Group | null = null;
  private meshWires: THREE.Mesh[] = []; // the triangles of the 3D shape as lines, made when first asked for
  private meshToken = 0;
  private mode: Mode = "bricks";
  private layer = Infinity;
  private showSupport = false;
  private wire = false;

  constructor(host: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    host.appendChild(this.renderer.domElement);
    this.scene.background = new THREE.Color("#f5f5f5");
    this.scene.add(new THREE.HemisphereLight("#ffffff", "#b9c0c8", 1.9), this.sun, this.sun.target);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.normalBias = 0.05;
    this.floor = new THREE.Mesh(new THREE.CircleGeometry(1, 64), new THREE.ShadowMaterial({ opacity: 0.1 }));
    this.floor.rotation.x = -Math.PI / 2;
    this.floor.position.y = -0.01;
    this.floor.receiveShadow = true;
    this.scene.add(this.floor);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.zoomToCursor = true; // large models need zooming in on a detail, not only on the middle
    this.controls.addEventListener("change", this.draw);
    this.frame([32, 32, 26]);
    this.observer = new ResizeObserver(() => {
      const { clientWidth: w, clientHeight: h } = host;
      if (!w || !h) return;
      this.renderer.setSize(w, h);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.draw();
    });
    this.observer.observe(host);
  }

  /** Draw on the next frame. Nothing renders while nothing changes. */
  private draw = () => {
    this.pending ||= requestAnimationFrame(() => {
      this.pending = 0;
      this.renderer.render(this.scene, this.camera);
    });
  };

  private frame([nx, ny, nz]: readonly number[]) {
    const size = new THREE.Vector3(nx, nz * H, ny), r = size.length() / 2;
    this.controls.target.set(0, size.y / 2 - r * 0.12, 0); // a little high, the layer bar is below
    const dist = (r / Math.sin((this.camera.fov / 2) * (Math.PI / 180))) * 1.15;
    this.camera.position.set(0.62, 0.42, 0.78).normalize().multiplyScalar(dist).add(this.controls.target);
    this.camera.near = dist / 100;
    this.camera.far = dist * 10;
    this.camera.updateProjectionMatrix();
    this.controls.maxDistance = dist * 4;
    this.controls.minDistance = 2;
    this.sun.position.set(r * 0.9, r * 2.6, r * 1.4);
    const c = this.sun.shadow.camera;
    c.left = c.bottom = -r * 1.5; c.right = c.top = r * 1.5; c.near = 0.1; c.far = r * 6;
    c.updateProjectionMatrix();
    this.floor.scale.setScalar(r * 4);
    this.controls.update();
  }

  resetView() {
    this.frame(this.bricks?.result.shape ?? [32, 32, 26]);
    this.draw();
  }

  setResult(result: Result | null) {
    if (this.bricks) { dispose(this.bricks.group); if (this.bricks.lines) dispose(this.bricks.lines); }
    this.bricks = null;
    if (result) {
      const layout = layOut(result), world = gridToWorld(result.shape), group = new THREE.Group();
      const material = () => new THREE.MeshStandardMaterial({ roughness: 0.45, metalness: 0, ...BEHIND });
      const detailed = layout.batches.reduce((n, b) => n + b.seen.length, 0) <= DETAILED;
      const m = new THREE.Matrix4(), p = new THREE.Vector3();
      const seen: THREE.InstancedMesh[] = [], cut: THREE.InstancedMesh[] = [];
      for (const batch of layout.batches) {
        const { w, d, seen: bricks, buriedUpTo } = batch, box = bodyGeometry(batch, detailed);
        const im = new THREE.InstancedMesh(box, material(), Math.max(bricks.length, 1));
        bricks.forEach((b, i) => im.setMatrixAt(i, m.makeTranslation(p.set(b.x + w / 2, b.y + d / 2, b.z + middleOf(b)).applyMatrix4(world))));
        seen.push(im);
        const most = Math.max(1, ...buriedUpTo.map((n, z) => n - (buriedUpTo[z - 1] ?? 0)));
        cut.push(new THREE.InstancedMesh(box, material(), most));
      }
      const count = layout.open.data.length / 4, stud = studGeometry(count + layout.mostCovered);
      const open = new THREE.InstancedMesh(stud, material(), Math.max(count, 1));
      for (let i = 0, s = layout.open.data; i < count; i++)
        open.setMatrixAt(i, m.makeTranslation(p.set(s[4 * i] + 0.5, s[4 * i + 1] + 0.5, s[4 * i + 2] / 3).applyMatrix4(world)));
      const top = new THREE.InstancedMesh(stud, material(), Math.max(layout.mostCovered, 1));
      for (const im of [...seen, ...cut, open, top]) {
        im.receiveShadow = true;
        im.castShadow = detailed || (im !== open && im !== top);
        im.frustumCulled = false;
        group.add(im);
      }
      this.scene.add(group);
      this.bricks = { group, seen, cut, open, top, lines: null, wires: [], cutWires: [], layout, result, world };
      this.paint();
      this.alignMesh();
      this.frame(result.shape);
    }
    this.apply();
  }

  /** The wireframe: the edges of every brick that is drawn, on top of the bricks. Only made when someone asks for it. */
  private makeLines() {
    const { layout, world, cut } = this.bricks!, lines = new THREE.Group(), p = new THREE.Vector3();
    // With very many bricks the lines get fainter, or a model seen from afar would turn black.
    const drawn = layout.batches.reduce((n, b) => n + b.seen.length, 0), opacity = Math.min(1, Math.max(0.35, 20_000 / drawn));
    const material = new THREE.ShaderMaterial({ ...LINES, uniforms: { opacity: { value: opacity } }, transparent: opacity < 1, depthWrite: false });
    const wire = (edges: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, count: number) => {
      const g = new THREE.InstancedBufferGeometry();
      g.setAttribute("position", edges);
      g.setAttribute("offset", new THREE.InstancedBufferAttribute(new Float32Array(3 * count), 3));
      g.setAttribute("tint", new THREE.InstancedBufferAttribute(new Float32Array(3 * count), 3));
      const l = new THREE.LineSegments(g, material);
      l.frustumCulled = false;
      lines.add(l);
      return l;
    };
    layout.batches.forEach((batch, k) => {
      const { w, d, seen: bricks } = batch;
      // Never the rounded corners: those would give every edge of a brick two lines.
      const edges = new THREE.EdgesGeometry(bodyGeometry(batch, batch.kind === "round"), 25).getAttribute("position");
      const l = wire(edges, Math.max(bricks.length, 1)), offset = l.geometry.getAttribute("offset").array;
      bricks.forEach((b, i) => p.set(b.x + w / 2, b.y + d / 2, b.z + middleOf(b)).applyMatrix4(world).toArray(offset, 3 * i));
      this.bricks!.wires.push(l);
      this.bricks!.cutWires.push(wire(edges, cut[k].instanceMatrix.count));
    });
    this.scene.add(lines);
    this.bricks!.lines = lines;
    this.paint();
  }

  private colors() {
    const map = new Map(this.bricks!.result.colors.map((c) => [c.code, new THREE.Color(c.hex)]));
    return (b: Brick) => (this.showSupport && b.support ? SUPPORT : map.get(b.color)!);
  }

  private paint() {
    if (!this.bricks) return;
    const { layout, seen, open, wires } = this.bricks, color = this.colors(), line = new THREE.Color();
    layout.batches.forEach((b, k) => {
      b.seen.forEach((br, i) => seen[k].setColorAt(i, color(br)));
      if (seen[k].instanceColor) seen[k].instanceColor.needsUpdate = true;
      const tint = wires[k]?.geometry.getAttribute("tint");
      if (!tint) return;
      b.seen.forEach((br, i) => lineColor(color(br), line).toArray(tint.array, 3 * i));
      tint.needsUpdate = true;
    });
    for (let i = 0; i < layout.open.data.length / 4; i++) open.setColorAt(i, color(layout.bricks[layout.open.data[4 * i + 3]]));
    if (open.instanceColor) open.instanceColor.needsUpdate = true;
  }

  async setMesh(url: string | null) {
    const token = ++this.meshToken;
    if (this.mesh) dispose(this.mesh);
    this.mesh = null;
    this.meshWires = [];
    this.draw();
    if (!url) return;
    const gltf = await new GLTFLoader().loadAsync(url);
    const wrap = new THREE.Group();
    wrap.add(gltf.scene);
    if (token !== this.meshToken) return dispose(wrap);
    gltf.scene.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      o.receiveShadow = o.castShadow = true;
      for (const m of [o.material].flat()) Object.assign(m, BEHIND);
    });
    this.meshWires = [];
    this.mesh = wrap;
    this.scene.add(wrap);
    this.alignMesh();
    this.apply();
  }

  /** Put the mesh exactly where the bricks are, or center it when there are no bricks yet. */
  private alignMesh() {
    if (!this.mesh) return;
    this.mesh.matrixAutoUpdate = false;
    if (this.bricks) {
      const g = this.bricks.result.mesh_to_grid.flat() as Parameters<THREE.Matrix4["set"]>;
      this.mesh.matrix.copy(gridToWorld(this.bricks.result.shape)).multiply(new THREE.Matrix4().set(...g));
    } else {
      this.mesh.matrix.identity();
      this.mesh.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(this.mesh), s = box.getSize(new THREE.Vector3());
      const k = 32 / Math.max(s.x, s.y, s.z, 1e-9), c = box.getCenter(new THREE.Vector3());
      this.mesh.matrix.makeScale(k, k, k).setPosition(-c.x * k, -box.min.y * k, -c.z * k);
      this.frame([s.x * k, s.z * k, (s.y * k) / H]);
    }
    this.mesh.updateMatrixWorld(true);
  }

  setMode(mode: Mode) { this.mode = mode; this.apply(); }
  setLayer(layer: number) { this.layer = layer; this.apply(); }
  setShowSupport(on: boolean) { this.showSupport = on; this.paint(); this.apply(); }
  setWireframe(on: boolean) { this.wire = on; this.apply(); }

  private apply() {
    const wantMesh = this.mode === "mesh" || !this.bricks;
    if (this.mesh) {
      this.mesh.visible = wantMesh;
      if (this.wire && wantMesh && !this.meshWires.length) {
        // The same triangles once more, as lines over the shaded surface.
        const lines = new THREE.MeshBasicMaterial({ color: "#000000", wireframe: true, transparent: true, opacity: 0.35, depthWrite: false });
        const meshes: THREE.Mesh[] = [];
        this.mesh.traverse((o) => { if (o instanceof THREE.Mesh) meshes.push(o); });
        this.meshWires = meshes.map((o) => o.add(new THREE.Mesh(o.geometry, lines)).children.at(-1) as THREE.Mesh);
      }
      for (const w of this.meshWires) w.visible = this.wire;
    }
    if (this.bricks) {
      if (this.wire && !wantMesh && !this.bricks.lines) this.makeLines();
      const { group, seen, cut, open, top, lines, wires, cutWires, layout, result, world } = this.bricks;
      group.visible = !wantMesh;
      if (lines) lines.visible = !wantMesh && this.wire;
      const z = Math.min(this.layer, result.shape[2]) - 1;
      const p = new THREE.Vector3(), m = new THREE.Matrix4(), color = this.colors(), line = new THREE.Color();
      layout.batches.forEach((b, k) => {
        seen[k].count = b.seenUpTo[z];
        if (wires[k]) wires[k].geometry.instanceCount = b.seenUpTo[z];
        // Hidden bricks show their top while their layer is the top one.
        const from = b.buriedUpTo[z - 1] ?? 0, to = b.buriedUpTo[z];
        const offset = cutWires[k]?.geometry.getAttribute("offset"), tint = cutWires[k]?.geometry.getAttribute("tint");
        for (let i = from; i < to; i++) {
          const br = b.buried[i];
          p.set(br.x + b.w / 2, br.y + b.d / 2, br.z + middleOf(br)).applyMatrix4(world);
          cut[k].setMatrixAt(i - from, m.makeTranslation(p));
          cut[k].setColorAt(i - from, color(br));
          if (offset && tint) { p.toArray(offset.array, 3 * (i - from)); lineColor(color(br), line).toArray(tint.array, 3 * (i - from)); }
        }
        cut[k].count = to - from;
        cut[k].instanceMatrix.needsUpdate = true;
        if (cut[k].instanceColor) cut[k].instanceColor.needsUpdate = true;
        if (offset && tint) { cutWires[k].geometry.instanceCount = to - from; offset.needsUpdate = tint.needsUpdate = true; }
      });
      open.count = layout.open.upTo[z];
      // The current top layer shows all of its studs, also those the next layer will cover.
      const s = layout.coveredAt(z);
      for (let i = 0; i < s.length / 4; i++) {
        top.setMatrixAt(i, m.makeTranslation(p.set(s[4 * i] + 0.5, s[4 * i + 1] + 0.5, s[4 * i + 2] / 3).applyMatrix4(world)));
        top.setColorAt(i, color(layout.bricks[s[4 * i + 3]]));
      }
      top.count = s.length / 4;
      top.instanceMatrix.needsUpdate = true;
      if (top.instanceColor) top.instanceColor.needsUpdate = true;
    }
    this.draw();
  }

  destroy() {
    this.setResult(null);
    cancelAnimationFrame(this.pending);
    this.meshToken++;
    this.observer.disconnect();
    this.controls.dispose();
    if (this.mesh) dispose(this.mesh);
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
