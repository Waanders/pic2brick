import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { layOut, type BrickLayout, type Studs } from "./brickLayout";
import type { Brick, Result } from "./types";

const H = 9.6 / 8;           // brick height in studs
const GAP = 0.02;            // visible joint between bricks
const STUD_R = 0.3, STUD_H = 0.2125; // 4.8 mm across, 1.7 mm high
const SUPPORT = new THREE.Color("#ff00c8");

export type Mode = "bricks" | "mesh";

/** Grid cells (x, y, z up) to three.js (y up), centered on the floor. A pure rotation, never a mirror. */
function gridToWorld([nx, ny]: readonly number[]): THREE.Matrix4 {
  return new THREE.Matrix4().set(1, 0, 0, -nx / 2, 0, 0, H, 0, 0, -1, 0, ny / 2, 0, 0, 0, 1);
}

function dispose(o: THREE.Object3D) {
  o.traverse((c) => {
    if (c instanceof THREE.InstancedMesh) c.dispose();
    if (c instanceof THREE.Mesh) {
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
  private bricks: { group: THREE.Group; meshes: THREE.InstancedMesh[]; open: THREE.InstancedMesh; top: THREE.InstancedMesh;
    layout: BrickLayout; result: Result } | null = null;
  private mesh: THREE.Group | null = null;
  private meshToken = 0;
  private mode: Mode = "bricks";
  private layer = Infinity;
  private showSupport = false;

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
    if (this.bricks) dispose(this.bricks.group);
    this.bricks = null;
    if (result) {
      const layout = layOut(result);
      const world = gridToWorld(result.shape);
      const group = new THREE.Group();
      const material = () => new THREE.MeshStandardMaterial({ roughness: 0.45, metalness: 0 });
      const m = new THREE.Matrix4(), p = new THREE.Vector3();
      const meshes = layout.batches.map(({ w, d, bricks }) => {
        const im = new THREE.InstancedMesh(new RoundedBoxGeometry(w - GAP, H - GAP, d - GAP, 1, 0.045), material(), bricks.length);
        bricks.forEach((b, i) => {
          p.set(b.x + w / 2, b.y + d / 2, b.z + 0.5).applyMatrix4(world);
          im.setMatrixAt(i, m.makeTranslation(p));
        });
        return im;
      });
      const stud = () => new THREE.CylinderGeometry(STUD_R, STUD_R, STUD_H, 16).translate(0, STUD_H / 2 - GAP / 2, 0);
      const place = (s: Studs) => {
        const im = new THREE.InstancedMesh(stud(), material(), Math.max(s.data.length / 4, 1));
        for (let i = 0; i < s.data.length / 4; i++) {
          p.set(s.data[4 * i] + 0.5, s.data[4 * i + 1] + 0.5, s.data[4 * i + 2] + 1).applyMatrix4(world);
          im.setMatrixAt(i, m.makeTranslation(p));
        }
        return im;
      };
      const biggest = Math.max(1, ...layout.covered.upTo.map((n, i) => n - (layout.covered.upTo[i - 1] ?? 0)));
      const open = place(layout.open);
      const top = new THREE.InstancedMesh(stud(), material(), biggest);
      for (const im of [...meshes, open, top]) {
        im.castShadow = im.receiveShadow = true;
        im.frustumCulled = false;
        group.add(im);
      }
      this.scene.add(group);
      this.bricks = { group, meshes, open, top, layout, result };
      this.paint();
      this.alignMesh();
      this.frame(result.shape);
    }
    this.apply();
  }

  private colors() {
    const map = new Map(this.bricks!.result.colors.map((c) => [c.code, new THREE.Color(c.hex)]));
    return (b: Brick) => (this.showSupport && b.support ? SUPPORT : map.get(b.color)!);
  }

  private paint() {
    if (!this.bricks) return;
    const { layout, meshes, open } = this.bricks;
    const color = this.colors();
    layout.batches.forEach((b, k) => {
      b.bricks.forEach((br, i) => meshes[k].setColorAt(i, color(br)));
      meshes[k].instanceColor!.needsUpdate = true;
    });
    for (let i = 0; i < layout.open.data.length / 4; i++) open.setColorAt(i, color(layout.bricks[layout.open.data[4 * i + 3]]));
    if (open.instanceColor) open.instanceColor.needsUpdate = true;
  }

  async setMesh(url: string | null) {
    const token = ++this.meshToken;
    if (this.mesh) dispose(this.mesh);
    this.mesh = null;
    this.draw();
    if (!url) return;
    const gltf = await new GLTFLoader().loadAsync(url);
    const wrap = new THREE.Group();
    wrap.add(gltf.scene);
    if (token !== this.meshToken) return dispose(wrap);
    gltf.scene.traverse((o) => { if (o instanceof THREE.Mesh) o.castShadow = o.receiveShadow = true; });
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

  private apply() {
    const wantMesh = this.mode === "mesh" || !this.bricks;
    if (this.mesh) this.mesh.visible = wantMesh;
    if (this.bricks) {
      const { group, meshes, open, top, layout, result } = this.bricks;
      group.visible = !wantMesh;
      const z = Math.min(this.layer, result.shape[2]) - 1;
      meshes.forEach((m, i) => { m.count = layout.batches[i].upTo[z]; });
      open.count = layout.open.upTo[z];
      // The current top layer shows all of its studs, also those the next layer will cover.
      const from = layout.covered.upTo[z - 1] ?? 0, to = layout.covered.upTo[z], s = layout.covered.data;
      const world = gridToWorld(result.shape), p = new THREE.Vector3(), m = new THREE.Matrix4();
      const color = this.colors();
      for (let i = from; i < to; i++) {
        p.set(s[4 * i] + 0.5, s[4 * i + 1] + 0.5, s[4 * i + 2] + 1).applyMatrix4(world);
        top.setMatrixAt(i - from, m.makeTranslation(p));
        top.setColorAt(i - from, color(layout.bricks[s[4 * i + 3]]));
      }
      top.count = to - from;
      top.instanceMatrix.needsUpdate = true;
      if (top.instanceColor) top.instanceColor.needsUpdate = true;
    }
    this.draw();
  }

  destroy() {
    cancelAnimationFrame(this.pending);
    this.meshToken++;
    this.observer.disconnect();
    this.controls.dispose();
    if (this.bricks) dispose(this.bricks.group);
    if (this.mesh) dispose(this.mesh);
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
