import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { at, bake, glow, hull, mirrorX, plasma, plate, type HullOpts } from "./kit";

export type BossState = {
  /** hp 0..1 */
  ratio: number;
  /** 0, 1, 2: escalates */
  phase: number;
  /** 1 at the moment of firing, decays to 0 */
  fire: number;
  /** 0..1 telegraph before a big attack */
  charge: number;
  /** 0 alive, 0..1 progress of death */
  dying: number;
  /** lateral velocity, sim px/s */
  vx: number;
};
export type BossModel = {
  group: THREE.Group;
  flash: { value: number };
  update(dt: number, t: number, s: BossState): void;
  /** How many pieces have come off. */
  broken: number;
  /** Tear the next piece off; it falls on its own from then on. Returns the wound (follows the boss) or null. */
  sever(): THREE.Object3D | null;
  /** Pieces still in the air. */
  loose: Loose[];
  dispose(): void;
};
export type Loose = { obj: THREE.Object3D; vel: THREE.Vector3; spin: THREE.Vector3; life: number };

type V3 = [number, number, number];
type P2 = [number, number];
type Geo = THREE.BufferGeometry;
type Skin = [Geo, string][];
type Fn = (t: number) => number;

const PI = Math.PI;
const D = PI / 180;
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const WHITE = new THREE.Color("#ffffff");

/* ---------------------------------------------------------------- geometry */

/** Rectangle with cut corners. */
const slab = (w: number, d: number, h: number, cut = 0.14, bevel = 0.04) => {
  const x = w / 2;
  const z = d / 2;
  const c = Math.min(cut, x * 0.9, z * 0.9);
  return plate([[-x + c, -z], [x - c, -z], [x, -z + c], [x, z - c], [x - c, z], [-x + c, z], [-x, z - c], [-x, -z + c]], h, bevel);
};
/** Ring sector. Angle 0 points at the player (+Z), positive toward +X. */
const arc = (r0: number, r1: number, a0: number, a1: number, h: number, n = 8, bevel = 0.04) => {
  const pts: P2[] = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + ((a1 - a0) * i) / n;
    pts.push([Math.sin(a) * r1, Math.cos(a) * r1]);
  }
  for (let i = n; i >= 0; i--) {
    const a = a0 + ((a1 - a0) * i) / n;
    pts.push([Math.sin(a) * r0, Math.cos(a) * r0]);
  }
  return plate(pts, h, bevel);
};
const cyl = (r0: number, r1: number, h: number, seg = 12, open = false) => new THREE.CylinderGeometry(r0, r1, h, seg, 1, open);
const torus = (r: number, tube: number, seg = 32, sides = 6) => new THREE.TorusGeometry(r, tube, sides, seg).rotateX(PI / 2);
const lathe = (pts: P2[], seg = 24) => new THREE.LatheGeometry(pts.map(([r, y]) => new THREE.Vector2(r, y)), seg);
/** Lathe whose axis runs along +Z. */
const latheZ = (pts: P2[], seg = 16) => lathe(pts, seg).rotateX(PI / 2);

/**
 * Tapered body swept along a curve: horns, scythes, petals, legs. Cross-section is a
 * `sides`-gon w wide (sideways) and h tall (up), so 4 sides gives a ridged blade.
 */
function loft(path: V3[], w: Fn, h: Fn, n = 14, sides = 4): Geo {
  const curve = new THREE.CatmullRomCurve3(path.map((p) => new THREE.Vector3(...p)));
  const Y = new THREE.Vector3(0, 1, 0);
  const rings: THREE.Vector3[][] = [];
  const mid: THREE.Vector3[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const c = curve.getPoint(t);
    const T = curve.getTangent(t);
    const S = new THREE.Vector3().crossVectors(Y, T).normalize();
    const U = new THREE.Vector3().crossVectors(T, S);
    const W = Math.max(0.004, w(t));
    const H = Math.max(0.004, h(t));
    const ring: THREE.Vector3[] = [];
    for (let k = 0; k < sides; k++) {
      const a = (k / sides) * PI * 2;
      ring.push(c.clone().addScaledVector(S, Math.cos(a) * W).addScaledVector(U, Math.sin(a) * H));
    }
    rings.push(ring);
    mid.push(c);
  }
  const out: number[] = [];
  const tri = (a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3) => out.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
  for (let k = 0; k < sides; k++) {
    const l = (k + 1) % sides;
    for (let i = 0; i < n; i++) {
      tri(rings[i][k], rings[i][l], rings[i + 1][k]);
      tri(rings[i][l], rings[i + 1][l], rings[i + 1][k]);
    }
    tri(mid[0], rings[0][l], rings[0][k]);
    tri(mid[n], rings[n][k], rings[n][l]);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(out, 3));
  g.computeVertexNormals();
  return g;
}
/** Swelling-then-pointed width profile. */
const swell = (w: number, peak = 0.35, root = 0.4): Fn => (t) =>
  w * (t < peak ? root + (1 - root) * Math.sin(((t / peak) * PI) / 2) : Math.cos((((t - peak) / (1 - peak)) * PI) / 2) ** 0.8);
const taper = (a: number, b: number): Fn => (t) => a + (b - a) * t;

const both = (...g: Geo[]) => g.flatMap((x) => [x, mirrorX(x)]);
const sk = (color: string, ...g: Geo[]): Skin => g.map((x) => [x, color]);

/** Bake coloured parts into one vertex-coloured geometry. Undersides darken, which fakes contact shadow between layers. */
function skinGeo(parts: Skin, crease = 0.6): Geo {
  const c = new THREE.Color();
  const done = parts.map(([g, color]) => {
    const b = bake([g], crease);
    b.computeBoundingBox();
    const y0 = b.boundingBox!.min.y;
    const span = Math.max(0.001, b.boundingBox!.max.y - y0);
    const p = b.attributes.position;
    const arr = new Float32Array(p.count * 3);
    c.set(color);
    for (let i = 0; i < p.count; i++) {
      const k = 0.4 + 0.6 * clamp01((p.getY(i) - y0) / (span * 0.7));
      arr[i * 3] = c.r * k;
      arr[i * 3 + 1] = c.g * k;
      arr[i * 3 + 2] = c.b * k;
    }
    b.setAttribute("color", new THREE.BufferAttribute(arr, 3));
    g.dispose();
    return b;
  });
  const m = mergeGeometries(done, false);
  if (!m) throw new Error("bosses: merge failed");
  done.forEach((g) => g.dispose());
  return m;
}
const paint = (g: Geo, f: (x: number, y: number, z: number, i: number) => number) => {
  const p = g.attributes.position;
  const arr = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) arr.fill(f(p.getX(i), p.getY(i), p.getZ(i), i), i * 3, i * 3 + 3);
  g.setAttribute("color", new THREE.BufferAttribute(arr, 3));
  return g;
};
/** Soft radial light, faces up. */
const halo = (r: number, y = 0, k = 1) => paint(new THREE.RingGeometry(0.001, r, 40, 6).rotateX(-PI / 2), (x, _y, z) => k * (1 - clamp01(Math.hypot(x, z) / r)) ** 2.2).translate(0, y, 0);
/** Soft beam from z=0 to z=len. */
const ray = (len: number, w: number, a: number, k = 1, r0 = 0) => {
  const g = new THREE.PlaneGeometry(1, 1, 2, 6).rotateX(-PI / 2).translate(0, 0, 0.5);
  paint(g, (x, _y, z) => k * (1 - Math.abs(x) * 2) * (1 - z) ** 1.5);
  return g.scale(w, 1, len).translate(0, 0, r0).rotateY(a);
};
const mergeAura = (...g: Geo[]) => {
  const m = mergeGeometries(g.map((x) => { const y = x.index ? x.toNonIndexed() : x; y.deleteAttribute("uv"); return y; }), false);
  if (!m) throw new Error("bosses: aura merge failed");
  return m;
};

/** The family trait: a socketed ring eye, looking up at the camera. */
function eye(r: number, light: string, dark: string, y = 0, teeth = 12) {
  const socket = lathe([[r * 1.32, -r * 0.5], [r * 1.36, 0.02], [r * 1.2, r * 0.2], [r * 1.0, r * 0.22], [r * 0.92, r * 0.05], [r * 0.9, -r * 0.2]], 32);
  const skin: Skin = [
    ...sk(dark, socket, at(new THREE.SphereGeometry(r * 0.66, 24, 10, 0, PI * 2, 0, PI / 2), [0, -r * 0.12, 0], [0, 0, 0], [1, 0.62, 1])),
  ];
  for (let i = 0; i < teeth; i++) {
    const a = ((i + 0.5) / teeth) * PI * 2;
    skin.push(...sk(light, at(arc(r * 1.08, r * 1.42, -PI / teeth * 0.72, PI / teeth * 0.72, r * 0.16, 2, 0.03), [0, r * 0.2, 0], [0, a, 0])));
  }
  return {
    skin: skin.map(([g, c]) => [g.translate(0, y, 0), c] as [Geo, string]),
    ring: [at(torus(r * 0.8, r * 0.085, 40, 6), [0, y + r * 0.1, 0]), at(torus(r * 0.44, r * 0.035, 28, 5), [0, y + r * 0.2, 0])],
    pupil: [at(new THREE.SphereGeometry(r * 0.27, 16, 10), [0, y + r * 0.24, 0], [0, 0, 0], [1, 0.6, 1])],
  };
}

/**
 * kit.hull plus irregular plating: each tile is split recursively into uneven rectangles.
 * (kit's own running-bond panels read as brickwork at boss scale.)
 */
function armour(scale: number, o: HullOpts) {
  const m = hull({ vertexColors: true, metalness: 0.42, roughness: 0.4, rimStrength: 0.4, rimPower: 3, ...o, panels: 0 });
  const base = m.onBeforeCompile;
  const uPlate = { value: scale };
  m.onBeforeCompile = (s, renderer) => {
    base.call(m, s, renderer);
    s.uniforms.uPlate = uPlate;
    s.fragmentShader = s.fragmentShader
      .replace("uniform float uFlash;", "uniform float uPlate; uniform float uFlash;")
      .replace(
        "if (uPanels > 0.0) {",
        `{
  vec3 bn = abs(vObjN);
  vec2 q = (bn.y > bn.x && bn.y > bn.z ? vObj.xz : (bn.x > bn.z ? vObj.zy : vObj.xy)) * uPlate + 0.31;
  vec2 id = floor(q); vec2 f = fract(q); vec2 lo = vec2(0.0); vec2 hi = vec2(1.0);
  float d = 1.0;
  for (int i = 0; i < 4; i++) {
    float h = kitHash(id + float(i) * 7.3);
    if (i > 0 && h > 0.6) break;
    bool ax = (hi.x - lo.x) * (0.7 + 0.6 * h) > (hi.y - lo.y);
    float k = 0.3 + 0.4 * fract(h * 13.7);
    if (ax) { float c = mix(lo.x, hi.x, k); d = min(d, abs(f.x - c)); if (f.x < c) { hi.x = c; id += 1.7; } else { lo.x = c; id += 3.1; } }
    else { float c = mix(lo.y, hi.y, k); d = min(d, abs(f.y - c)); if (f.y < c) { hi.y = c; id += 5.3; } else { lo.y = c; id += 9.7; } }
  }
  float tone = kitHash(id + 2.9);
  diffuseColor.rgb *= (0.8 + 0.26 * tone) * (tone > 0.9 ? 0.6 : 1.0);
  diffuseColor.rgb *= mix(0.55, 1.0, smoothstep(0.01, 0.03, d / max(uPlate, 0.01)));
}
if (uPanels > 0.0) {`,
      );
  };
  m.customProgramCacheKey = () => "boss-armour";
  return m;
}

/* --------------------------------------------------------------------- rig */

type Part = { outer: THREE.Group; rest: V3; drift: V3 };
type Spec = { pos?: V3; drift?: V3; skin?: Skin; glow?: Geo[]; hot?: Geo[]; aura?: Geo; ice?: Skin; parent?: THREE.Object3D };
type Batch = { n: number; meshes: THREE.InstancedMesh[]; gone: Set<number> };
/** One stage of battle damage: what falls off, and where the stump is (root space). */
type Break = { at: V3; parts?: THREE.Group[]; from?: [Batch, number[]][] };

const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler(0, 0, 0, "YXZ");
const _s = new THREE.Vector3();

class Rig {
  group = new THREE.Group();
  /** Everything hangs off root, so the view owns `group` transform outright. */
  root = new THREE.Group();
  flash = { value: 0 };
  accent: THREE.Color;
  hullMat: THREE.MeshStandardMaterial;
  glowMat: THREE.MeshBasicMaterial;
  hotMat: THREE.MeshBasicMaterial;
  auraMat: THREE.MeshBasicMaterial;
  iceMat: THREE.MeshStandardMaterial | null = null;
  parts: Part[] = [];
  geos = new Set<Geo>();
  batches: THREE.InstancedMesh[] = [];
  /** Battle damage in order; set by each boss. */
  breaks: Break[] = [];
  loose: Loose[] = [];
  private debris: THREE.InstancedMesh[] = [];
  /** Smoothed state. */
  p = 0;
  c = 0;
  f = 0;
  d = 0;
  dk = 0;
  bank = 0;
  beat = 0;
  first = true;

  constructor(accent: string, plates: number, o: HullOpts = {}) {
    this.accent = new THREE.Color(accent);
    this.hullMat = armour(plates, { flash: this.flash, ...o });
    this.glowMat = glow(accent, 2);
    this.hotMat = glow(accent, 2);
    this.auraMat = plasma(accent, 1, 1);
    this.auraMat.vertexColors = true;
    this.group.add(this.root);
  }
  ice(color: string, rim: string, opacity: number) {
    this.iceMat = hull({ color, vertexColors: true, flash: this.flash, metalness: 0.1, roughness: 0.08, rim, rimPower: 1.6, rimStrength: 1.1 });
    this.iceMat.transparent = true;
    this.iceMat.opacity = opacity;
    this.iceMat.depthWrite = false;
  }
  private mesh(g: Geo, m: THREE.Material, parent: THREE.Object3D) {
    this.geos.add(g);
    const x = new THREE.Mesh(g, m);
    x.frustumCulled = false;
    parent.add(x);
    return x;
  }
  /** Static cluster with its own drift on death. Returns the inner node for the boss to animate. */
  part(o: Spec) {
    const outer = new THREE.Group();
    const inner = new THREE.Group();
    const rest = o.pos ?? [0, 0, 0];
    outer.position.set(...rest);
    outer.add(inner);
    (o.parent ?? this.root).add(outer);
    this.parts.push({ outer, rest, drift: o.drift ?? [0, 0, 0] });
    if (o.skin) this.mesh(skinGeo(o.skin), this.hullMat, inner);
    if (o.glow) this.mesh(bake(o.glow), this.glowMat, inner);
    if (o.hot) this.mesh(bake(o.hot), this.hotMat, inner);
    if (o.ice && this.iceMat) this.mesh(skinGeo(o.ice, 0.2), this.iceMat, inner).renderOrder = 1;
    if (o.aura) this.mesh(o.aura, this.auraMat, inner).renderOrder = 2;
    return inner;
  }
  batch(n: number, o: Spec): Batch {
    const meshes: THREE.InstancedMesh[] = [];
    const add = (g: Geo, m: THREE.Material, order = 0) => {
      this.geos.add(g);
      const x = new THREE.InstancedMesh(g, m, n);
      x.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      x.frustumCulled = false;
      x.renderOrder = order;
      (o.parent ?? this.root).add(x);
      meshes.push(x);
      this.batches.push(x);
    };
    if (o.skin) add(skinGeo(o.skin), this.hullMat);
    if (o.glow) add(bake(o.glow), this.glowMat);
    if (o.hot) add(bake(o.hot), this.hotMat);
    if (o.ice && this.iceMat) add(skinGeo(o.ice, 0.2), this.iceMat, 1);
    if (o.aura) add(o.aura, this.auraMat, 2);
    return { n, meshes, gone: new Set() };
  }
  /** Euler order is YXZ: ry = heading, rx = pitch, rz = roll. */
  put(b: Batch, i: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = sx, sz = sx) {
    _e.set(rx, ry, rz);
    _m.compose(_p.set(x, y, z), _q.setFromEuler(_e), _s.set(sx, sy, sz));
    if (b.gone.has(i)) _m.makeScale(0, 0, 0);
    for (const m of b.meshes) m.setMatrixAt(i, _m);
  }
  /** Stretch instance i (unit length along +Z) between two points. */
  span(b: Batch, i: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number, w = 1) {
    const dx = bx - ax;
    const dy = by - ay;
    const dz = bz - az;
    const l = Math.hypot(dx, dy, dz) || 0.001;
    this.put(b, i, ax, ay, az, -Math.asin(dy / l), Math.atan2(dx, dz), 0, w, w, l);
  }
  begin(dt: number, t: number, s: BossState) {
    const k = this.first ? 1 : 1 - Math.exp(-dt * 2.6);
    this.first = false;
    this.p += (s.phase - this.p) * k;
    this.c += (s.charge - this.c) * Math.min(1, k * 4);
    this.f = s.fire;
    this.d = s.dying;
    const d = s.dying;
    this.dk = d * d * (3 - 2 * d);
    this.bank += (s.vx - this.bank) * k;
    this.beat += dt * (2.4 + this.p * 1.4 + (1 - s.ratio) * 3 + d * 24);
    const pulse = 0.5 + 0.5 * Math.sin(this.beat);
    const flick = d > 0 ? 0.55 + 0.45 * Math.sin(t * 47) * Math.sin(t * 31) : 1;

    this.glowMat.color.copy(this.accent).lerp(WHITE, clamp01(this.f * 0.35 + d * 0.5)).multiplyScalar((1.25 + this.p * 0.22 + pulse * 0.35 + this.f * 1.3 + this.c * 0.9 + d * 2) * flick);
    this.hotMat.color.copy(this.accent).lerp(WHITE, clamp01(0.35 + this.p * 0.3 + this.c * 0.3 + this.f * 0.4 + d)).multiplyScalar(1.7 + this.p * 0.6 + pulse * 0.4 + this.f * 1.5 + this.c + d * 2);
    this.auraMat.color.copy(this.accent).lerp(WHITE, d * 0.4).multiplyScalar((0.2 + this.p * 0.14 + pulse * 0.06 + this.f * 0.55 + this.c * 0.5 + d * 1.1) * flick);

    const r = this.root;
    const q = d > 0 ? 0.05 + d * 0.14 : (1 - s.ratio) * 0.012;
    r.position.set(Math.sin(t * 63) * q, Math.sin(t * 1.1) * 0.12 - this.dk * 1.6, Math.sin(t * 71) * q);
    r.rotation.set(-this.dk * 0.28, this.dk * 0.12, -this.bank * 0.0016 + this.dk * 0.42);
    for (let i = 0; i < this.parts.length; i++) {
      const a = this.parts[i];
      const j = d * 0.1;
      a.outer.position.set(
        a.rest[0] + a.drift[0] * this.dk + Math.sin(t * 57 + i * 2.1) * j,
        a.rest[1] + a.drift[1] * this.dk,
        a.rest[2] + a.drift[2] * this.dk + Math.sin(t * 49 + i * 3.7) * j,
      );
      a.outer.rotation.set(a.drift[2] * 0.22 * this.dk, a.drift[0] * 0.16 * this.dk, -a.drift[0] * 0.3 * this.dk);
    }
  }
  /** Hand a piece over to free fall, thrown away from the hull. */
  private toss(obj: THREE.Object3D, from: V3) {
    const side = Math.sign(from[0]) || 1;
    this.loose.push({
      obj,
      vel: new THREE.Vector3(side * (2.6 + Math.random() * 1.6), 5.5 + Math.random() * 1.5, (from[2] < 0 ? -1 : 1) * 1.2),
      spin: new THREE.Vector3(Math.random() * 1.6 - 0.8, Math.random() * 1.2 - 0.6, -side * (1.3 + Math.random())),
      life: 4,
    });
  }
  sever(): THREE.Object3D | null {
    const b = this.breaks[this.model_.broken];
    const world = this.group.parent;
    if (!b || !world) return null;
    this.model_.broken += 1;
    this.group.updateWorldMatrix(true, true);
    const centre = new THREE.Vector3(...b.at).applyMatrix4(this.root.matrixWorld);
    const hold = new THREE.Group();
    hold.position.copy(centre);
    world.add(hold);
    hold.updateWorldMatrix(true, false);
    for (const inner of b.parts ?? []) {
      const outer = inner.parent!;
      this.parts = this.parts.filter((p) => p.outer !== outer);
      hold.attach(outer);
    }
    const inv = hold.matrixWorld.clone().invert();
    for (const [batch, ids] of b.from ?? []) {
      for (const src of batch.meshes) {
        const m = new THREE.InstancedMesh(src.geometry, src.material, ids.length);
        m.frustumCulled = false;
        m.renderOrder = src.renderOrder;
        ids.forEach((id, k) => {
          src.getMatrixAt(id, _m);
          m.setMatrixAt(k, _m.premultiply(src.matrixWorld).premultiply(inv));
        });
        hold.add(m);
        this.debris.push(m);
      }
      for (const id of ids) batch.gone.add(id);
    }
    // Spin about the piece's own middle, not the joint it hung from.
    const mid = new THREE.Box3().setFromObject(hold).getCenter(new THREE.Vector3());
    const shift = mid.sub(centre);
    hold.position.add(shift);
    for (const c of hold.children) c.position.sub(shift);
    this.toss(hold, b.at);
    const wound = new THREE.Object3D();
    wound.position.set(...b.at);
    this.root.add(wound);
    return wound;
  }
  private fall(dt: number) {
    for (const l of this.loose) {
      if (l.life <= 0) continue;
      l.life -= dt;
      l.vel.y -= 13 * dt;
      l.obj.position.addScaledVector(l.vel, dt);
      l.obj.rotation.x += l.spin.x * dt;
      l.obj.rotation.y += l.spin.y * dt;
      l.obj.rotation.z += l.spin.z * dt;
      if (l.life <= 0) l.obj.removeFromParent();
    }
  }
  private model_!: BossModel;
  end() {
    for (const b of this.batches) b.instanceMatrix.needsUpdate = true;
  }
  model(update: (dt: number, t: number, s: BossState) => void): BossModel {
    return (this.model_ = {
      broken: 0,
      loose: this.loose,
      sever: () => this.sever(),
      group: this.group,
      flash: this.flash,
      update: (dt, t, s) => {
        this.begin(dt, t, s);
        update(dt, t, s);
        this.end();
        this.fall(dt);
      },
      dispose: () => {
        this.geos.forEach((g) => g.dispose());
        this.batches.forEach((b) => b.dispose());
        for (const m of [this.hullMat, this.glowMat, this.hotMat, this.auraMat, this.iceMat]) m?.dispose();
        for (const m of this.debris) m.dispose();
        for (const l of this.loose) l.obj.removeFromParent();
        this.group.removeFromParent();
      },
    });
  }
}

/* --------------------------------------------------------- 0 SAND CRAWLER */

function sandCrawler(): BossModel {
  const I = "#e2c07c";
  const T = "#8d6a35";
  const G = "#4a4a52";
  const K = "#15161c";
  const r = new Rig("#ff9c1a", 0.6, { rim: "#ffe2a8" });

  // Carapace: 5 overlapping segments, each a spine base with two hinged half shells.
  const SEG = [[-0.05, 1], [-1.5, 0.95], [-2.75, 0.8], [-3.75, 0.62], [-4.5, 0.42]] as const;
  const ribs: Geo[] = [];
  for (let i = 0; i < 4; i++) ribs.push(at(slab(1.5 - i * 0.12, 0.13, 0.12, 0.04, 0.02), [0, 0.62, -0.62 + i * 0.36]));
  const base = r.batch(5, {
    skin: [
      ...sk(K, at(slab(4.4, 1.75, 0.8, 0.5), [0, 0.1, 0])),
      ...sk(G, ...both(at(slab(0.24, 1.6, 0.34, 0.05), [0.42, 0.66, 0]), at(slab(1.0, 0.2, 0.3, 0.05), [2.3, 0.15, -0.5]), at(slab(1.0, 0.2, 0.3, 0.05), [2.3, 0.15, 0.1]))),
    ],
    glow: [...ribs, ...both(at(slab(0.16, 1.35, 0.1, 0.05, 0.02), [0.72, 0.56, 0]), at(slab(0.9, 0.09, 0.1, 0.03, 0.02), [1.35, 0.52, -0.35]), at(slab(0.9, 0.09, 0.1, 0.03, 0.02), [1.35, 0.52, 0.3]))],
  });
  const shell: Skin = [
    ...sk(T, at(plate([[0.42, -0.86], [1.7, -0.98], [2.5, -0.62], [2.86, 0.3], [2.5, 0.98], [1.3, 0.92], [0.42, 0.74]], 0.3, 0.07), [0, 0.72, 0])),
    ...sk(I, at(plate([[0.5, -0.74], [1.05, -0.82], [1.2, 0.72], [0.5, 0.62]], 0.24, 0.06), [0, 1.02, 0])),
    ...sk(I, at(plate([[1.32, -0.8], [1.72, -0.84], [2.32, -0.5], [2.6, 0.26], [2.34, 0.8], [1.46, 0.74]], 0.2, 0.06), [0, 0.98, 0])),
    ...sk(K, ...[0, 1, 2].map((i) => at(slab(0.52, 0.12, 0.1, 0.03, 0.02), [1.9, 1.13, -0.32 + i * 0.26]))),
    ...sk(G, at(loft([[2.55, 0.8, 0.1], [3.05, 0.75, 0.0], [3.35, 0.55, -0.5]], taper(0.2, 0.01), taper(0.16, 0.01), 6))),
  ];
  const lean = (g: Geo) => at(g, [0, 0.16, 0], [0, 0, -0.16]);
  const shellR = r.batch(5, { skin: shell.map(([g, c]) => [lean(g), c] as [Geo, string]) });
  const shellL = r.batch(5, { skin: shell.map(([g, c]) => [mirrorX(g), c] as [Geo, string]) });

  // Track pods with running treads.
  const PODS = [[3.35, 0.35, 1, 0], [2.95, -2.35, 0.82, 1.4]] as const;
  const LINKS = 16;
  const links = r.batch(4 * LINKS, { skin: [...sk(G, slab(1.35, 0.3, 0.16, 0.06, 0.03)), ...sk(T, at(slab(1.2, 0.1, 0.12, 0.03, 0.02), [0, 0.12, 0]))] });
  const pods = r.batch(4, {
    skin: [
      ...sk(I, at(plate([[-0.3, -1.25], [0.3, -1.25], [0.42, -0.9], [0.42, 0.7], [0, 1.4], [-0.42, 0.7], [-0.42, -0.9]], 0.24, 0.06), [0, 0.78, 0])),
      ...sk(K, at(slab(0.7, 2.7, 0.9, 0.3), [0, 0.1, 0]), at(slab(0.34, 0.9, 0.12, 0.08), [0, 0.95, -0.3])),
    ],
    glow: [at(slab(0.14, 0.62, 0.08, 0.04, 0.02), [0, 1.03, -0.3])],
  });

  // Head: collar, brow plates, saw arms.
  r.part({
    drift: [0, 0.4, 1.4],
    skin: [
      ...sk(K, at(slab(3.5, 1.7, 1.0, 0.5), [0, 0.2, 1.5]), ...both(at(loft([[1.2, 0.5, 1.2], [2.2, 0.7, 1.7], [2.75, 0.6, 2.75]], taper(0.4, 0.26), taper(0.3, 0.2), 6, 6)))),
      ...sk(I, ...both(at(plate([[0.95, 0.95], [1.75, 0.85], [2.2, 1.5], [1.75, 2.35], [1.35, 2.45], [1.3, 1.7]], 0.26, 0.06), [0, 0.95, 0], [0, 0, -0.08]))),
      ...sk(T, at(arc(1.2, 1.72, -1.05, 1.05, 0.3, 10, 0.06), [0, 0.72, 0.95]), ...both(at(slab(0.5, 1.0, 0.16, 0.1), [2.42, 0.95, 1.95], [0, 0.45, 0]))),
      ...sk(G, ...both(at(cyl(0.34, 0.42, 0.5, 10), [2.75, 0.85, 2.75]))),
    ],
    glow: both(at(slab(0.5, 0.1, 0.1, 0.03, 0.02), [1.78, 1.12, 1.2], [0, -0.5, 0]), at(slab(0.5, 0.1, 0.1, 0.03, 0.02), [1.8, 1.12, 1.45], [0, -0.5, 0]), at(cyl(0.16, 0.16, 0.1, 10), [2.75, 1.14, 2.75])),
  });
  // Drill maw.
  const cone: Skin = sk(K, latheZ([[1.42, -0.3], [1.42, 0.1], [1.22, 0.2], [1.12, 0.7], [0.92, 0.78], [0.8, 1.25], [0.6, 1.32], [0.45, 1.75], [0.28, 1.8], [0.02, 2.45]], 18));
  for (let b = 0; b < 4; b++) {
    const path: V3[] = [];
    for (let i = 0; i <= 12; i++) {
      const u = i / 12;
      const a = b * (PI / 2) + u * 5.2;
      const R = 1.45 * (1 - u) ** 0.85 + 0.04;
      path.push([Math.cos(a) * R, Math.sin(a) * R, 0.05 + u * 2.35]);
    }
    cone.push(...sk(b % 2 ? T : I, loft(path, taper(0.2, 0.05), taper(0.2, 0.05), 26, 4)));
  }
  const drill = r.part({ pos: [0, 0.35, 2.15], drift: [0, 0, 2.6], skin: cone });
  const teeth: Skin = sk(G, at(new THREE.TorusGeometry(1.55, 0.2, 6, 24), [0, 0, 0]));
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * PI * 2;
    teeth.push(...sk(I, at(new THREE.ConeGeometry(0.17, 0.62, 4), [Math.cos(a) * 1.58, Math.sin(a) * 1.58, 0.34], [PI / 2, 0, 0])));
  }
  const maw = r.part({ pos: [0, 0.35, 2.05], drift: [0.6, 0.5, 1.6], skin: teeth });

  const saw: P2[] = [];
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * PI * 2;
    saw.push([Math.cos(a) * 0.86, Math.sin(a) * 0.86], [Math.cos(a + 0.1) * 1.16, Math.sin(a + 0.1) * 1.16], [Math.cos(a + 0.3) * 0.88, Math.sin(a + 0.3) * 0.88]);
  }
  const saws = r.batch(2, {
    skin: [...sk(I, plate(saw, 0.1, 0.03)), ...sk(K, at(cyl(0.62, 0.7, 0.14, 20), [0, 0.1, 0])), ...sk(T, ...[0, 1, 2].map((i) => at(slab(0.2, 1.1, 0.1, 0.06), [0, 0.2, 0], [0, (i * PI) / 3, 0])))],
    glow: [at(torus(0.66, 0.045, 24, 4), [0, 0.17, 0])],
  });

  const e = eye(0.92, I, K, 1.35);
  const core = r.part({ pos: [0, 0, 0], drift: [0, 1.6, 0], skin: e.skin, glow: e.ring, hot: e.pupil, aura: mergeAura(halo(2.6, 1.75), halo(3.4, 0.9, 0.8)) });

  const tread = (k: number) => Array.from({ length: LINKS }, (_, i) => k * LINKS + i);
  r.breaks = [
    { at: [2.7, 0.3, 1.2], from: [[pods, [0]], [links, tread(0)], [saws, [0]]] },
    { at: [-1.4, 0.8, -2], from: [[shellL, [1, 2, 3]]] },
    { at: [-2.7, 0.3, 1.2], from: [[pods, [1]], [links, tread(1)], [saws, [1]]] },
  ];
  let run = 0;
  let spin = 0;
  return r.model((dt, t) => {
    run += dt * (0.9 + r.p * 0.5 + r.c * 1.5);
    spin += dt * (2.2 + r.p * 1.6 + r.c * 9 + r.f * 4);
    const open = r.p * 0.78 + r.c * 0.18;
    for (let i = 0; i < 5; i++) {
      const [z0, sc] = SEG[i];
      const w = i === 0 ? 0 : 1;
      const wave = Math.sin(t * 2.2 - i * 0.95);
      const x = w * wave * 0.1 * i + r.dk * Math.sin(i * 2.4) * 1.1 * w;
      const y = w * Math.cos(t * 2.2 - i * 0.95) * 0.14 - i * 0.06;
      const z = z0 - r.p * 0.1 * i - r.dk * i * 0.55;
      const ry = w * Math.sin(t * 2.2 - i * 0.95 - 0.7) * 0.05 * i + r.dk * w * Math.sin(i * 4) * 0.7;
      r.put(base, i, x, y, z, 0, ry, 0, sc);
      const o = open * (i === 0 ? 0.55 : 1) + r.dk * 1.5;
      r.put(shellR, i, x + o * 0.72, y + o * 0.5, z, 0, ry - o * 0.12, o * 0.3, sc);
      r.put(shellL, i, x - o * 0.72, y + o * 0.5, z, 0, ry + o * 0.12, -o * 0.3, sc);
    }
    for (let k = 0; k < 4; k++) {
      const side = k % 2 ? -1 : 1;
      const [px, pz, sc, ph] = PODS[k >> 1];
      const x = side * (px + r.p * 0.08 + r.dk * 1.6);
      const y = -0.35 + Math.sin(t * 2.6 + ph + k) * 0.1 - r.dk;
      const z = pz + Math.sin(t * 1.3 + k) * 0.05;
      const ry = side * r.dk * 0.6;
      r.put(pods, k, x, y, z, 0, ry, 0, sc);
      const half = 1.15;
      const rad = 0.52;
      const per = 4 * half + 2 * PI * rad;
      const c = Math.cos(ry);
      const sn = Math.sin(ry);
      for (let i = 0; i < LINKS; i++) {
        let u = ((i / LINKS) * per + run) % per;
        let lz: number;
        let ly: number;
        let rx = 0;
        if (u < 2 * half) { lz = -half + u; ly = rad; }
        else if ((u -= 2 * half) < PI * rad) { const a = u / rad; lz = half + Math.sin(a) * rad; ly = Math.cos(a) * rad; rx = a; }
        else if ((u -= PI * rad) < 2 * half) { lz = half - u; ly = -rad; rx = PI; }
        else { const a = (u - 2 * half) / rad; lz = -half - Math.sin(a) * rad; ly = -Math.cos(a) * rad; rx = PI + a; }
        r.put(links, k * LINKS + i, x + sn * lz * sc, y + (0.1 + ly) * sc, z + c * lz * sc, rx, ry, 0, sc);
      }
      if (k < 2) r.put(saws, k, side * (2.75 + r.dk * 2.2), 1.05 + r.dk * 1.5, 2.75 + r.c * 0.35 + r.dk, r.dk * 2, side * spin * 1.7, 0);
    }
    drill.rotation.z = spin;
    drill.position.z = r.c * 0.3 - r.f * 0.25;
    maw.rotation.z = -spin * 0.5;
    core.position.y = r.p * 0.16;
  });
}

/* ------------------------------------------------------ 1 CABLE LEVIATHAN */

function cableLeviathan(): BossModel {
  const I = "#b4d2d8";
  const T = "#2f6270";
  const G = "#2f3c48";
  const K = "#0d1319";
  const r = new Rig("#10d4c4", 0.6, { rim: "#a8fff2" });

  // Cables: chains of instanced braided links, solved in update().
  const ARMS = 10;
  const N = 15;
  const strand = (a: number) => at(cyl(0.5, 0.5, 1.1, 6, true), [Math.cos(a) * 0.5, Math.sin(a) * 0.5, 0.5], [PI / 2, 0, 0]);
  const link = r.batch(ARMS * N, {
    skin: [...sk(G, strand(PI / 2)), ...sk(T, strand(PI / 2 + 2.1)), ...sk(K, strand(PI / 2 - 2.1)), ...sk(I, at(cyl(1.1, 1.1, 0.26, 8), [0, 0, 0.2], [PI / 2, 0, 0]))],
    glow: [at(cyl(1.02, 1.02, 0.14, 8, true), [0, 0, 0.42], [PI / 2, 0, 0])],
  });
  const tip = r.batch(ARMS, {
    skin: [...sk(I, ...[0, 1, 2].map((i) => { const a = PI / 2 + (i * PI * 2) / 3; return loft([[Math.cos(a) * 0.12, Math.sin(a) * 0.12, 0], [Math.cos(a) * 0.36, Math.sin(a) * 0.36, 0.3], [Math.cos(a) * 0.1, Math.sin(a) * 0.1, 0.95]], taper(0.15, 0.01), taper(0.1, 0.01), 5); })), ...sk(K, at(cyl(0.2, 0.28, 0.3, 8), [0, 0, 0.05], [PI / 2, 0, 0]))],
    glow: [at(new THREE.SphereGeometry(0.16, 8, 6), [0, 0, 0.32])],
  });
  // Tail: trunk line, seven-core bundle with clamps.
  const TAIL = 10;
  const core7: Geo[] = [];
  for (let i = 0; i < 6; i++) core7.push(at(cyl(0.3, 0.3, 1.15, 7, true), [Math.cos((i * PI) / 3) * 0.56, Math.sin((i * PI) / 3) * 0.56, 0.5], [PI / 2, 0, 0]));
  const tail = r.batch(TAIL, {
    skin: [
      ...sk(G, core7[0], core7[2], core7[4]), ...sk(T, core7[1], core7[3], core7[5]),
      ...sk(I, at(plate([[-0.5, 0], [0.5, 0], [0.95, 0.26], [0.72, 0.62], [0, 0.42], [-0.72, 0.62], [-0.95, 0.26]], 0.26, 0.06), [0, 0.86, 0])),
      ...sk(K, at(cyl(0.98, 0.98, 0.34, 12), [0, 0, 0.18], [PI / 2, 0, 0])),
      ...sk(I, ...both(loft([[0.8, 0.2, 0.2], [1.45, 0.2, 0.15], [1.75, 0.05, 0.75]], taper(0.22, 0.01), taper(0.1, 0.01), 5))),
    ],
    glow: [at(cyl(1.02, 1.02, 0.1, 12, true), [0, 0, 0.46], [PI / 2, 0, 0])],
  });

  // Head: a ray's disc with an enormous eye.
  r.part({
    skin: [
      ...sk(K, at(plate([[0, -2.6], [1.3, -2.1], [2.4, -0.9], [2.5, 0.6], [1.7, 1.8], [0.8, 1.7], [0, 1.95], [-0.8, 1.7], [-1.7, 1.8], [-2.5, 0.6], [-2.4, -0.9], [-1.3, -2.1]], 0.7, 0.14), [0, 0, 0])),
      ...sk(G, ...[-3, -2, -1, 0, 1, 2, 3].map((i) => at(cyl(0.17, 0.2, 1.9, 7), [i * 0.3, 0.52 - Math.abs(i) * 0.05, -1.95], [PI / 2, 0, i * 0.07]))),
      ...sk(I, at(plate([[-0.9, -2.0], [0, -2.35], [0.9, -2.0], [0.7, -1.62], [0, -1.8], [-0.7, -1.62]], 0.3, 0.06), [0, 0.86, 0])),
      ...sk(T, at(plate([[-1.05, -2.6], [0, -3.0], [1.05, -2.6], [0.8, -2.2], [0, -2.5], [-0.8, -2.2]], 0.26, 0.06), [0, 0.7, 0])),
    ],
    glow: [...[2, 3, 4, 5].flatMap((i) => both(at(slab(0.42, 0.1, 0.1, 0.03, 0.02), [2.02, 0.42, -1.2 + i * 0.34], [0, 0, -0.1]))), at(torus(1.98, 0.07, 48, 5), [0, 0.46, 0]), ...[...Array(14).keys()].map((i) => at(slab(0.08, 0.34, 0.08, 0.02, 0.01), [Math.sin((i * PI) / 7) * 1.78, 0.47, Math.cos((i * PI) / 7) * 1.78], [0, (i * PI) / 7, 0]))],
  });
  const lidGeo = (): Skin => [
    ...sk(T, at(arc(1.72, 2.5, 0.42, 2.55, 0.3, 12, 0.07), [0, 0.55, 0], [0, 0, -0.1])),
    ...[0, 1, 2, 3, 4].flatMap((i) => sk(i % 2 ? G : I, at(arc(1.86, 2.36 + Math.sin(i + 0.8) * 0.2, 0.42 + i * 0.44, 0.76 + i * 0.44, 0.24, 4, 0.06), [0, 0.86 + i * 0.02, 0], [0, 0, -0.12]))),
    // wing blade
    ...sk(I, at(loft([[2.1, 0.5, -0.9], [3.0, 0.45, -0.75], [3.9, 0.25, 0.1], [4.3, 0.1, 1.2]], swell(0.55, 0.25, 0.7), swell(0.2, 0.25, 0.7), 14))),
    ...sk(T, at(loft([[1.9, 0.3, -1.5], [2.8, 0.25, -1.75], [3.7, 0.1, -1.5], [4.3, 0, -0.7]], swell(0.42, 0.3, 0.7), swell(0.16, 0.3, 0.7), 12))),
    // cephalic horn
    ...sk(I, at(loft([[1.15, 0.6, 1.5], [1.6, 0.7, 2.2], [1.4, 0.55, 3.0], [0.85, 0.35, 3.55]], swell(0.34, 0.3, 0.8), swell(0.24, 0.3, 0.8), 12))),
  ];
  const lidGlow = () => [at(arc(2.42, 2.5, 0.5, 2.5, 0.12, 12, 0.02), [0, 0.72, 0], [0, 0, -0.1]), loft([[2.4, 0.66, -0.72], [3.1, 0.62, -0.55], [3.8, 0.4, 0.25], [4.1, 0.2, 0.95]], taper(0.07, 0.02), () => 0.05, 10)];
  const lidR = r.part({ drift: [2.2, 0.8, 0.3], skin: lidGeo(), glow: lidGlow() });
  const lidL = r.part({ drift: [-2.0, 1.1, -0.4], skin: lidGeo().map(([g, c]) => [mirrorX(g), c] as [Geo, string]), glow: lidGlow().map(mirrorX) });

  const e = eye(1.25, I, K, 0.95, 16);
  const orb = r.part({ drift: [0, 1.8, 0.4], skin: e.skin, glow: [...e.ring, ...[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((i) => at(slab(0.05, 0.3, 0.05, 0.01, 0), [Math.sin(i * PI / 6) * 0.78, 1.24, Math.cos(i * PI / 6) * 0.78], [0, i * PI / 6, 0]))], hot: e.pupil, aura: mergeAura(halo(3.0, 1.5), halo(3.8, 0.4, 0.7)) });

  r.breaks = [
    { at: [1.6, 0, 0.9], from: [[link, [0, 2].flatMap((a) => Array.from({ length: N }, (_, i) => a * N + i))], [tip, [0, 2]]] },
    { at: [-2, 0.6, -0.4], parts: [lidL] },
    { at: [0.3, 0.1, -2.4], from: [[link, [5, 6, 7].flatMap((a) => Array.from({ length: N }, (_, i) => a * N + i))], [tip, [5, 6, 7]], [tail, [4, 5, 6, 7, 8, 9]]] },
  ];
  return r.model((_dt, t) => {
    const open = r.p * 0.42 + r.c * 0.14;
    lidR.position.set(open * 0.9, open * 0.6, 0);
    lidL.position.set(-open * 0.9, open * 0.6, 0);
    lidR.rotation.set(0, -open * 0.35, open * 0.35 + Math.sin(t * 1.5) * 0.05);
    lidL.rotation.set(0, open * 0.35, -open * 0.35 - Math.sin(t * 1.5) * 0.05);
    orb.position.y = r.p * 0.12;
    const amp = 0.42 + r.p * 0.12 + r.dk * 0.5;
    for (let a = 0; a < ARMS; a++) {
      const side = a % 2 ? -1 : 1;
      const j = a >> 1;
      const dir = 0.62 + j * 0.48;
      let x = Math.sin(dir) * 1.75 + r.dk * (0.5 + j * 0.2);
      let z = Math.cos(dir) * 1.6 - 0.25;
      let y = -0.1 - (j % 2) * 0.22;
      const len = [0.17, 0.18, 0.195, 0.2, 0.2][j] * (1 + r.c * 0.1);
      const w0 = [0.27, 0.31, 0.34, 0.32, 0.29][j];
      let h = 0;
      for (let i = 0; i < N; i++) {
        const u = i / (N - 1);
        // sweep out, then hook forward to the player
        h = dir + 0.35 - u * u * (0.5 + j * 0.34) * (1 + r.c * 0.35) + Math.sin(t * (1.5 + r.p * 0.4) - u * 5 + a * 1.7) * amp * (0.25 + u);
        const v = Math.cos(t * 1.3 - u * 4 + a) * 0.28 * u;
        const nx = x + Math.sin(h) * len;
        const nz = z + Math.cos(h) * len;
        const ny = y + v * len * 1.4;
        r.span(link, a * N + i, side * x, y, z, side * nx, ny, nz, w0 * (1 - u * 0.4));
        x = nx;
        y = ny;
        z = nz;
      }
      r.put(tip, a, side * x, y, z, 0, side * h, t * 2 * side, 1.15 + r.f * 0.35);
    }
    let x = 0;
    let z = -2.35;
    for (let i = 0; i < TAIL; i++) {
      const u = i / TAIL;
      const h = PI + Math.sin(t * 1.4 - i * 0.55) * (0.12 + u * 0.75);
      const l = 0.42 - u * 0.1 + r.dk * 0.25;
      const nx = x + Math.sin(h) * l;
      const nz = z + Math.cos(h) * l;
      const w = 0.72 * (1 - u * 0.72);
      r.span(tail, i, x, 0.1, z, nx, 0.1, nz, w);
      x = nx;
      z = nz;
    }
  });
}

/* --------------------------------------------------------- 2 SIEGE SPIDER */

function siegeSpider(): BossModel {
  const I = "#c4b4ea";
  const T = "#5d4699";
  const G = "#3b3a4c";
  const K = "#121119";
  const r = new Rig("#c22bff", 0.7, { rim: "#e8c8ff" });

  const FEET = [[3.9, 3.3, 0.95], [5.1, 1.5, 0.35], [5.15, -1.3, -0.4], [4.0, -3.8, -1.05]] as const;
  const thigh = r.batch(8, {
    skin: [
      ...sk(K, loft([[0, 0, 0], [0, 0.06, 0.5], [0, 0, 1]], taper(0.26, 0.2), taper(0.24, 0.2), 4, 6)),
      ...sk(I, at(plate([[-0.2, 0.08], [0.2, 0.08], [0.28, 0.3], [0.25, 0.78], [0, 0.94], [-0.25, 0.78], [-0.28, 0.3]], 0.16, 0.05), [0, 0.3, 0])),
      ...sk(T, at(plate([[-0.14, 0.02], [0.14, 0.02], [0.2, 0.34], [0, 0.5], [-0.2, 0.34]], 0.14, 0.04), [0, 0.46, 0])),
      ...sk(G, at(new THREE.SphereGeometry(0.34, 10, 8), [0, 0, 1], [0, 0, 0], [1, 1, 0.55])),
    ],
    glow: both(at(slab(0.06, 0.4, 0.06, 0.02, 0.01), [0.3, 0.3, 0.5])),
  });
  const shin = r.batch(8, {
    skin: [
      ...sk(I, loft([[0, 0.08, 0], [0, 0.22, 0.35], [0, 0, 1]], swell(0.3, 0.25, 0.6), swell(0.24, 0.25, 0.6), 10)),
      ...sk(K, loft([[0, -0.06, 0], [0, -0.02, 0.5], [0, -0.06, 0.8]], taper(0.34, 0.06), taper(0.16, 0.05), 5)),
    ],
    glow: [at(torus(0.2, 0.05, 12, 4), [0, 0.28, 0.02])],
  });

  // Hull: thorax deck and gun cradle.
  r.part({
    drift: [0, 0.3, 0.5],
    skin: [
      ...sk(K, at(plate([[-0.9, -1.9], [0.9, -1.9], [1.55, -1.0], [1.65, 0.7], [1.0, 1.5], [-1.0, 1.5], [-1.65, 0.7], [-1.55, -1.0]], 0.9, 0.12), [0, 0.25, 0])),
      ...sk(G, ...both(at(slab(0.9, 1.5, 0.5, 0.18), [0.8, 0.75, 0.95]), at(slab(0.6, 1.0, 0.4, 0.12), [1.85, 0.6, 0.65]))),
      ...sk(T, ...both(at(plate([[1.02, -0.75], [1.75, -1.25], [2.15, -0.35], [2.1, 0.35], [1.3, 0.5]], 0.24, 0.06), [0, 0.98, 0], [0, 0, -0.1]))),
      ...sk(I, at(plate([[-0.3, 1.0], [0.3, 1.0], [0.38, 1.6], [0.16, 2.5], [0, 2.75], [-0.16, 2.5], [-0.38, 1.6]], 0.3, 0.07), [0, 1.0, 0])),
      ...sk(I, ...both(at(loft([[0.5, 0.35, 1.5], [0.85, 0.35, 2.1], [0.7, 0.1, 2.75], [0.3, 0, 2.95]], taper(0.2, 0.02), taper(0.16, 0.02), 8)))),
    ],
    glow: [at(slab(0.12, 0.8, 0.1, 0.04, 0.02), [0, 1.2, 1.75]), ...both(at(new THREE.SphereGeometry(0.11, 8, 6), [0.27, 1.1, 1.45]), at(slab(0.09, 0.6, 0.08, 0.03, 0.02), [1.72, 1.12, -0.4], [0, 0.25, 0]))],
  });
  const shield = (): Skin => [
    ...sk(I, at(plate([[1.12, -1.15], [1.45, -1.35], [1.85, -0.75], [1.9, 0.1], [1.35, 0.35], [1.18, 0.0]], 0.26, 0.07), [0, 1.3, 0], [0, 0, -0.14])),
    ...sk(T, at(plate([[1.3, -1.0], [1.5, -1.05], [1.62, -0.55], [1.4, -0.1]], 0.12, 0.03), [0, 1.52, 0], [0, 0, -0.14])),
  ];
  const plR = r.part({ drift: [2.4, 1.4, -0.4], skin: shield() });
  const plL = r.part({ drift: [-2.2, 1.7, 0.2], skin: shield().map(([g, c]) => [mirrorX(g), c] as [Geo, string]) });

  // Barrels.
  const barrel = r.batch(4, {
    skin: [
      ...sk(G, latheZ([[0.3, 0], [0.3, 0.7], [0.23, 0.75], [0.21, 1.6], [0.17, 1.65], [0.16, 2.7], [0.3, 2.72], [0.31, 3.2], [0.22, 3.25], [0.15, 3.2], [0.14, 2.6]], 14)),
      ...sk(I, at(plate([[-0.3, 0.05], [0.3, 0.05], [0.34, 0.5], [0.2, 1.35], [-0.2, 1.35], [-0.34, 0.5]], 0.16, 0.05), [0, 0.32, 0]), at(slab(0.44, 0.34, 0.16, 0.06), [0, 0.28, 2.95])),
      ...sk(T, ...[1.55, 1.85, 2.15, 2.45].map((z) => at(cyl(0.26, 0.26, 0.12, 10), [0, 0, z], [PI / 2, 0, 0]))),
    ],
    glow: [at(cyl(0.15, 0.15, 0.05, 12), [0, 0, 3.12], [PI / 2, 0, 0]), ...[1.7, 2.0, 2.3].map((z) => at(cyl(0.21, 0.21, 0.1, 10, true), [0, 0, z], [PI / 2, 0, 0])), at(slab(0.08, 0.7, 0.06, 0.02, 0.01), [0, 0.45, 0.72])],
  });
  const muzzle = r.batch(4, { aura: mergeAura(halo(1.1), ray(1.5, 0.55, 0, 1)) });

  // Abdomen: shell magazine.
  const abd: Skin = [
    ...sk(K, at(new THREE.SphereGeometry(1.7, 20, 10), [0, 0, 0], [0, 0, 0], [1, 0.52, 1.02])),
    ...sk(G, ...both(at(cyl(0.42, 0.42, 1.9, 12), [1.62, 0.25, 0.05], [PI / 2, 0, 0.22]))),
    ...sk(T, ...both(...[-0.6, 0, 0.6].map((z) => at(cyl(0.48, 0.48, 0.16, 12), [1.62 - z * 0.2, 0.25, 0.05 + z], [PI / 2, 0, 0.22])))),
  ];
  const vents: Geo[] = [];
  for (let i = 0; i < 5; i++) vents.push(at(slab(1.5 - Math.abs(i - 2) * 0.24, 0.13, 0.1, 0.04, 0.02), [0, 0.88 - Math.abs(i - 1.6) * 0.06, 0.75 - i * 0.42]));
  const abdomen = r.part({ pos: [0, 0.35, -2.55], drift: [0.3, 0.6, -2.4], skin: abd, glow: vents });
  const elytra = (): Skin => [
    ...sk(I, at(plate([[0.14, 1.1], [0.75, 1.05], [1.2, 0.55], [0.8, 0.35], [0.14, 0.5]], 0.2, 0.06), [0, 0.98, 0], [0, 0, -0.16])),
    ...sk(T, at(plate([[0.14, 0.4], [0.8, 0.22], [1.38, 0.35], [1.5, -0.15], [0.9, -0.4], [0.14, -0.2]], 0.2, 0.06), [0, 1.04, 0], [0, 0, -0.16])),
    ...sk(I, at(plate([[0.14, -0.3], [0.9, -0.52], [1.46, -0.3], [1.3, -0.95], [0.6, -1.5], [0.14, -1.75]], 0.2, 0.06), [0, 0.98, 0], [0.06, 0, -0.16])),
  ];
  const elR = r.part({ parent: abdomen, drift: [1.6, 1.2, -0.4], skin: elytra() });
  const elL = r.part({ parent: abdomen, drift: [-1.8, 0.9, 0], skin: elytra().map(([g, c]) => [mirrorX(g), c] as [Geo, string]) });

  const e = eye(0.82, I, K, 1.25);
  const core = r.part({ drift: [0, 1.8, 0], skin: e.skin, glow: e.ring, hot: e.pupil, aura: mergeAura(halo(1.9, 1.6), halo(3.4, 0.5, 0.8)) });

  r.breaks = [
    { at: [1.6, 0.5, 0.9], from: [[thigh, [0]], [shin, [0]]] },
    { at: [-1.5, 0.7, 0.2], parts: [plL], from: [[thigh, [3]], [shin, [3]], [barrel, [1]], [muzzle, [1]]] },
    { at: [1.5, 0.6, -1.4], parts: [elR], from: [[thigh, [4, 6]], [shin, [4, 6]]] },
  ];
  let gait = 0;
  return r.model((dt, t, s) => {
    gait += dt * (2.4 + Math.min(3, Math.abs(s.vx) * 0.025) + r.p * 0.8);
    for (let i = 0; i < 8; i++) {
      const side = i % 2 ? -1 : 1;
      const j = i >> 1;
      const [fx, fz, hz] = FEET[j];
      const ph = gait + ((i + j) % 2) * PI + j * 0.35;
      const lift = Math.max(0, Math.sin(ph));
      const hx = side * (1.35 + r.dk * 0.4);
      const x = side * (fx + r.f * 0.12 + r.dk * (0.7 + j * 0.2)) - side * lift * 0.2;
      const z = fz - Math.cos(ph) * 0.32 + r.f * 0.12;
      const y = -1.0 + lift * 0.75;
      const kx = hx * 0.52 + x * 0.48;
      const kz = hz * 0.5 + z * 0.5 + (j < 2 ? -0.28 : 0.28);
      const ky = 1.35 + lift * 0.35 - r.dk * 1.4;
      const w = j === 0 || j === 3 ? 1.02 : 1.14;
      r.span(thigh, i, hx, 0.45, hz, kx, ky, kz, w);
      r.span(shin, i, kx, ky, kz, x, y, z, w);
    }
    for (let i = 0; i < 4; i++) {
      const side = i % 2 ? -1 : 1;
      const big = i < 2;
      const sc = big ? 1.38 : 0.98;
      const spread = r.p * 0.045 + r.dk * 0.5 * (big ? 1 : -1.4);
      const rec = r.f * (big ? 0.75 : 0.5);
      const x = side * (big ? 0.8 : 1.95);
      const y = (big ? 1.12 : 0.85) + r.dk * 0.8;
      const z = (big ? 0.85 : 0.55) - rec + r.c * 0.18;
      const ry = side * spread;
      const rx = -0.05 - r.f * 0.06;
      r.put(barrel, i, x, y, z, rx, ry, 0, sc);
      const l = 3.25 * sc;
      const m = 0.3 + r.c * 0.5 + r.f * 0.8;
      r.put(muzzle, i, x + Math.sin(ry) * l, y + 0.3, z + Math.cos(ry) * l, 0, ry, 0, m * sc);
    }
    const o = r.p * 0.26 + r.c * 0.1;
    plR.position.set(o * 1.1, o * 0.6, -o * 0.4);
    plL.position.set(-o * 1.1, o * 0.6, -o * 0.4);
    plR.rotation.set(0, -o * 0.4, o * 0.3);
    plL.rotation.set(0, o * 0.4, -o * 0.3);
    elR.position.set(o * 0.95, o * 0.7, -o * 0.3);
    elL.position.set(-o * 0.95, o * 0.7, -o * 0.3);
    elR.rotation.set(0, -o * 0.55, o * 0.6);
    elL.rotation.set(0, o * 0.55, -o * 0.6);
    abdomen.scale.setScalar(1 + Math.sin(t * 2.4) * 0.015 + r.c * 0.06);
    abdomen.position.z = r.f * -0.2;
    core.position.y = r.p * 0.1;
  });
}

/* ------------------------------------------------------ 3 GLACIER MANTIS */

function glacierMantis(): BossModel {
  const I = "#eef6fb";
  const T = "#5d8fb8";
  const G = "#2f4359";
  const K = "#101822";
  const r = new Rig("#5cc4ff", 0.55, { rim: "#d8f4ff", rimStrength: 0.55 });
  r.ice("#4fb4f0", "#9fe4ff", 0.72);

  const shard = (len: number, w: number, a: number, y: number, pitch: number, r0 = 0) => {
    const g = loft([[0, 0, 0], [0, 0, len * 0.4], [0, 0, len]], swell(w, 0.3, 0.35), swell(w * 0.7, 0.3, 0.35), 5, 5);
    return at(at(g, [0, 0, r0], [-pitch, 0, 0]), [0, y, 0], [0, a, 0]);
  };

  // Torso, neck, abdomen.
  r.part({
    drift: [0, 0.2, -0.5],
    skin: [
      ...sk(K, loft([[0, 0.2, 1.9], [0, 0.3, 0.6], [0, 0.25, -0.8], [0, 0.1, -2.4], [0, -0.1, -4.1]], (t) => [0.5, 0.95, 1.05, 0.8, 0.9, 0.55, 0.05][Math.round(t * 6)], (t) => 0.55 * (1 - t * 0.6), 6, 8)),
      ...sk(I, ...both(
        at(plate([[0.12, 1.15], [0.62, 1.2], [0.8, 1.65], [0.35, 2.0], [0.12, 1.9]], 0.24, 0.06), [0, 0.8, 0], [0, 0, -0.12]),
      )),
      ...sk(T, ...both(at(slab(0.5, 0.18, 0.2, 0.06), [0.95, 0.7, 0.95], [0, 0.5, 0]))),
      ...[0, 1, 2, 3, 4].flatMap((i) => sk(i % 2 ? T : I, at(plate([[0, -0.42], [0.92 - i * 0.14, -0.12], [0.78 - i * 0.13, 0.3], [0, 0.12], [-0.78 + i * 0.13, 0.3], [-0.92 + i * 0.14, -0.12]], 0.2, 0.05), [0, 0.8 - i * 0.12, -1.55 - i * 0.55]))),
    ],
    glow: [...[0, 1, 2, 3].map((i) => at(slab(0.9 - i * 0.14, 0.09, 0.1, 0.03, 0.02), [0, 0.74 - i * 0.12, -1.72 - i * 0.55])), ...both(at(slab(0.75, 0.1, 0.1, 0.03, 0.02), [1.1, 0.72, -0.1], [0, 0.3, -0.18]), at(slab(0.75, 0.1, 0.1, 0.03, 0.02), [1.1, 0.72, -0.4], [0, 0.3, -0.18]), at(slab(0.6, 0.1, 0.1, 0.03, 0.02), [1.05, 0.72, 0.2], [0, 0.3, -0.18]))],
  });
  const pauldron = (): Skin => [
    ...sk(I, at(plate([[0.7, 0.7], [1.3, 0.35], [1.8, -0.35], [1.4, -1.05], [0.85, -0.75]], 0.26, 0.07), [0, 0.96, 0], [0, 0, -0.18])),
    ...sk(T, at(plate([[0.95, 0.35], [1.25, 0.15], [1.5, -0.35], [1.2, -0.75], [1.0, -0.6]], 0.12, 0.04), [0, 1.16, 0], [0, 0, -0.18])),
  ];
  const paR = r.part({ drift: [2.2, 1.6, 0.8], skin: pauldron() });
  const paL = r.part({ drift: [-1.9, 1.9, 0.4], skin: pauldron().map(([g, c]) => [mirrorX(g), c] as [Geo, string]) });
  // Triangular head with wide compound eyes.
  const head = r.part({
    pos: [0, 0.75, 2.35],
    drift: [0.4, 1.0, 1.8],
    skin: [
      ...sk(I, at(plate([[-1.0, -0.3], [-0.35, -0.5], [0.35, -0.5], [1.0, -0.3], [0.62, 0.35], [0.2, 1.05], [-0.2, 1.05], [-0.62, 0.35]], 0.3, 0.09), [0, 0, 0])),
      ...sk(T, at(plate([[0, -0.42], [0.24, -0.1], [0.12, 0.8], [-0.12, 0.8], [-0.24, -0.1]], 0.14, 0.04), [0, 0.26, 0])),
      ...sk(K, ...both(at(loft([[0.2, -0.05, 0.9], [0.42, -0.05, 1.2], [0.12, -0.1, 1.55]], taper(0.12, 0.01), taper(0.1, 0.01), 5)))),
      ...sk(T, ...both(loft([[0.35, 0.15, -0.2], [0.9, 0.5, 0.3], [1.5, 0.55, 1.5], [1.7, 0.4, 2.0]], taper(0.06, 0.02), taper(0.06, 0.02), 8, 4))),
    ],
    glow: both(at(new THREE.SphereGeometry(0.34, 12, 8), [0.82, 0.12, -0.04], [0, 0.5, 0], [0.72, 0.6, 1.15])),
  });

  // Hind legs.
  const legs = r.batch(8, { skin: [...sk(T, loft([[0, 0, 0], [0, 0.06, 0.35], [0, 0, 1]], swell(0.16, 0.25, 0.7), swell(0.14, 0.25, 0.7), 6)), ...sk(K, at(new THREE.SphereGeometry(0.17, 8, 6), [0, 0, 0], [0, 0, 0], [1, 1, 0.6]))] });

  // Scythes: shoulder node -> forearm node with the great blade.
  const upper = (): Skin => [
    ...sk(K, loft([[0, 0, 0], [1.0, 0.25, -0.5], [2.2, 0.35, -1.0]], taper(0.36, 0.26), taper(0.34, 0.26), 6, 6)),
    ...sk(I, loft([[0.25, 0.32, -0.15], [1.1, 0.56, -0.6], [2.1, 0.62, -1.0]], swell(0.4, 0.45, 0.5), swell(0.2, 0.45, 0.5), 8)),
    ...sk(G, at(cyl(0.44, 0.5, 0.7, 12), [2.25, 0.35, -1.05])),
    ...sk(T, at(cyl(0.34, 0.34, 0.16, 12), [2.25, 0.76, -1.05])),
  ];
  const bladePath: V3[] = [[-0.15, 0.1, -0.7], [0.55, 0.25, 0.5], [0.75, 0.3, 1.9], [0.25, 0.2, 3.3], [-0.95, 0.05, 4.5]];
  const spine: V3[] = bladePath.map(([x, y, z]) => [x + 0.22, y + 0.1, z] as V3);
  const fore = (): { skin: Skin; ice: Skin; glow: Geo[] } => ({
    skin: [
      ...sk(I, loft(spine, swell(0.36, 0.2, 0.7), swell(0.26, 0.2, 0.7), 22)),
      ...sk(K, loft([[-0.1, 0.05, -0.6], [0.45, 0.2, 0.5], [0.5, 0.2, 1.6]], taper(0.4, 0.1), taper(0.3, 0.1), 8, 6)),
      ...sk(T, ...[0, 1, 2, 3].map((i) => at(slab(0.62 - i * 0.07, 0.16, 0.2, 0.05), [0.62 + i * 0.09, 0.44 + i * 0.01, 0.2 + i * 0.34], [0, 0.35 - i * 0.1, 0]))),
    ],
    ice: [
      ...sk("#bfeaff", loft(bladePath.map(([x, y, z]) => [x - 0.22, y - 0.02, z] as V3), swell(0.62, 0.5, 0.2), swell(0.1, 0.5, 0.3), 22)),
      ...sk("#ffffff", ...[0, 1, 2, 3, 4].map((i) => at(loft([[0, 0, 0], [0, 0, 0.3], [0, 0, 0.95 - i * 0.09]], taper(0.16, 0.01), taper(0.12, 0.01), 3, 4), [0.35 - i * i * 0.015, 0.2, 0.7 + i * 0.52], [0, -1.35 - i * 0.12, 0]))),
    ],
    glow: [loft(spine.map(([x, y, z]) => [x - 0.2, y + 0.12, z] as V3), swell(0.05, 0.3, 0.6), () => 0.05, 20), at(torus(0.24, 0.05, 16, 4), [0.0, 0.62, 0])],
  });
  const SH: V3 = [1.25, 0.75, 0.35];
  const EL: V3 = [2.25, 0.35, -1.05];
  const armR = r.part({ pos: SH, drift: [1.8, 0.6, 0.2], skin: upper() });
  const armL = r.part({ pos: [-SH[0], SH[1], SH[2]], drift: [-1.6, 0.9, 0.4], skin: upper().map(([g, c]) => [mirrorX(g), c] as [Geo, string]) });
  const F = fore();
  const M = fore();
  const mir = (x: Skin): Skin => x.map(([g, c]) => [mirrorX(g), c]);
  const scyR = r.part({ parent: armR, pos: EL, drift: [1.0, 0.8, 0.8], ...F });
  const scyL = r.part({ parent: armL, pos: [-EL[0], EL[1], EL[2]], drift: [-1.2, 0.4, 0.5], skin: mir(M.skin), ice: mir(M.ice), glow: M.glow.map(mirrorX) });

  // Frozen wings: fans of translucent shards behind the thorax.
  const wing = (): Skin => [
    ...sk("#ffffff", shard(3.6, 0.42, 2.72, 0.55, 0.16, 0.7), shard(2.7, 0.36, 2.02, 0.45, 0.1, 0.8)),
    ...sk("#a8dcff", shard(3.4, 0.44, 2.36, 0.35, 0.05, 0.7), shard(2.0, 0.28, 1.7, 0.3, 0.02, 0.9)),
    ...sk("#d0f0ff", shard(1.7, 0.3, 2.5, 0.9, 0.5, 0.6), shard(1.3, 0.24, 2.1, 0.9, 0.5, 0.7), shard(1.5, 0.24, 2.95, 0.85, 0.5, 0.7)),
  ];
  const wR = r.part({ pos: [0.3, 0.2, -0.5], drift: [1.8, 1.4, -1.8], ice: wing() });
  const wL = r.part({ pos: [-0.3, 0.2, -0.5], drift: [-2.1, 1.0, -1.5], ice: mir(wing()) });
  const drift = r.batch(12, { ice: sk("#ffffff", at(loft([[0, 0, -0.5], [0, 0, 0], [0, 0, 0.5]], swell(0.16, 0.45, 0.05), swell(0.14, 0.45, 0.05), 4, 5))) });

  const e = eye(0.72, I, K, 1.02, 10);
  const core = r.part({ drift: [0, 1.7, 0], skin: e.skin, glow: e.ring, hot: e.pupil, aura: mergeAura(halo(1.7, 1.3), halo(3.6, 0.1, 0.9)) });

  r.breaks = [
    { at: [-0.7, 0.5, -0.9], parts: [wL, paL] },
    { at: [1.5, 0.8, 0.2], parts: [armR] },
    { at: [1, 0.5, -1.2], parts: [wR, paR], from: [[legs, [0, 1, 4, 5]]] },
  ];
  let slash = 0;
  return r.model((dt, t) => {
    slash += (r.f - slash) * Math.min(1, dt * 26);
    const idle = Math.sin(t * 1.5) * 0.06;
    const up = r.c;
    const hit = slash * (1 - r.dk);
    armR.rotation.set(0, idle * 0.6 + up * 0.32 - hit * 0.22 + r.p * 0.04, 0.05 + up * 0.42 + idle);
    armL.rotation.set(0, -idle * 0.6 - up * 0.32 + hit * 0.22 - r.p * 0.04, -0.05 - up * 0.42 - idle);
    scyR.rotation.set(-up * 0.5 + hit * 0.12, 0.12 + idle + up * 0.38 - hit * 0.62 + r.p * 0.06, 0);
    scyL.rotation.set(-up * 0.5 + hit * 0.12, -0.12 + idle - up * 0.38 + hit * 0.62 - r.p * 0.06, 0);
    head.rotation.set(0, Math.sin(t * 0.8) * 0.16, 0);
    head.position.z = hit * 0.25;
    const o = r.p * 0.17 + up * 0.08 + Math.sin(t * 2.2) * 0.02;
    wR.rotation.set(0, -o * 1.6, o * 0.7);
    wL.rotation.set(0, o * 1.6, -o * 0.7);
    paR.position.set(r.p * 0.34, r.p * 0.3, -r.p * 0.1);
    paL.position.set(-r.p * 0.34, r.p * 0.3, -r.p * 0.1);
    paR.rotation.set(0, -r.p * 0.16, r.p * 0.2);
    paL.rotation.set(0, r.p * 0.16, -r.p * 0.2);
    wR.position.x = r.p * 0.18;
    wL.position.x = -r.p * 0.18;
    core.position.y = r.p * 0.14;
    for (let i = 0; i < 4; i++) {
      const side = i % 2 ? -1 : 1;
      const j = i >> 1;
      const ph = t * 2.6 + i * PI * 0.5 + j;
      const lift = Math.max(0, Math.sin(ph)) * 0.4;
      const hz = -0.7 - j * 0.9;
      const fx = side * (3.0 - j * 0.5 + r.dk * 0.8);
      const fz = -1.7 - j * 1.6 - Math.cos(ph) * 0.2;
      const kx = side * (1.9 - j * 0.2 + r.dk * 0.4);
      const kz = hz - 0.1;
      r.span(legs, i * 2, side * 0.6, 0.3, hz, kx, 0.75 + lift * 0.5, kz, 1.1);
      r.span(legs, i * 2 + 1, kx, 0.75 + lift * 0.5, kz, fx, -0.9 + lift, fz, 0.95);
    }
    for (let i = 0; i < 12; i++) {
      const a = i * 2.39996 + t * (0.18 + (i % 3) * 0.05);
      const R = 2.6 + (i % 4) * 0.55 + r.p * 0.25 + r.dk * 2;
      r.put(drift, i, Math.sin(a) * R, 0.9 + Math.sin(t * 1.2 + i * 1.7) * 0.5, Math.cos(a) * R * 0.75 - 0.9, i + t * 0.4, i * 1.3 + t * 0.5, 0, (0.45 + (i % 3) * 0.25) * (0.75 + r.p * 0.35 + r.c * 0.3));
    }
  });
}

/* ------------------------------------------------------- 4 CANOPY MIRAGE */

function canopyMirage(): BossModel {
  const I = "#f4fbee";
  const T = "#2f8f6c";
  const G = "#27473f";
  const K = "#0c1714";
  const r = new Rig("#1fe886", 0.25, { rim: "#c8ffe2", metalness: 0.2 });

  // Hologram petal: only light, bright rim and veins.
  const NL = 14;
  const NW = 12;
  const holo = (len: number, w: number, lift: number) => {
    const g = new THREE.PlaneGeometry(2, 1, NW, NL).rotateX(-PI / 2).translate(0, 0, 0.5);
    const p = g.attributes.position;
    const col = new Float32Array(p.count * 3);
    const prof = swell(w, 0.55, 0.12);
    for (let i = 0; i < p.count; i++) {
      const u = p.getX(i);
      const v = p.getZ(i);
      const edge = Math.abs(u);
      const k = 0.1 + 1.6 * edge ** 8 + (edge < 0.05 ? 0.55 : 0) + 0.28 * (Math.round((v + edge * 0.16) * NL) % 3 === 0 ? 1 : 0) + 0.35 * (1 - v) ** 3;
      col.fill(k * 0.9, i * 3, i * 3 + 3);
      p.setXYZ(i, u * prof(v), lift * v * v - 0.25 * edge * edge * prof(v), v * len);
    }
    g.setAttribute("color", new THREE.BufferAttribute(col, 3));
    g.deleteAttribute("uv");
    return g;
  };
  const petal = (len: number, w: number, lift: number, c0: string, c1: string): { skin: Skin; glow: Geo[] } => {
    const path = (dy: number, k = 1): V3[] => [[0, dy, 0.2], [0, dy + lift * 0.12, len * 0.35 * k], [0, dy + lift * 0.45, len * 0.7 * k], [0, dy + lift, len * k]];
    return {
      skin: [
        ...sk(c0, loft(path(0), swell(w, 0.55, 0.3), swell(w * 0.2, 0.5, 0.4), 16, 6)),
        ...sk(K, loft(path(w * 0.13, 0.86), swell(w * 0.34, 0.5, 0.4), swell(w * 0.12, 0.5, 0.4), 12, 4)),
        ...sk(c1, ...both(loft([[w * 0.2, w * 0.17, len * 0.3], [w * 0.62, w * 0.12 + lift * 0.25, len * 0.55], [w * 0.2, w * 0.1 + lift * 0.7, len * 0.86]], swell(w * 0.13, 0.4, 0.2), swell(w * 0.09, 0.4, 0.2), 8))),
      ],
      glow: [loft(path(w * 0.26, 0.8), swell(w * 0.06, 0.4, 0.8), () => w * 0.03, 10)],
    };
  };
  const outer = r.batch(8, { aura: holo(4.0, 1.35, 0.5) });
  const L1 = r.batch(8, petal(3.35, 0.82, 0.35, I, T));
  const L2 = r.batch(8, petal(2.35, 0.62, 0.45, T, I));
  const L3 = r.batch(6, petal(1.55, 0.5, 0.4, I, G));

  // Stem body, manta tail and feelers.
  r.part({
    drift: [0, -0.4, -1],
    skin: [
      ...sk(K, at(lathe([[1.5, -0.5], [1.7, 0], [1.3, 0.5], [0.9, 0.8], [0.01, 0.85]], 24))),
      ...sk(G, ...both(loft([[0.35, 0, -0.9], [0.75, 0, -2.6], [0.3, 0, -3.9], [0.75, 0, -4.9]], taper(0.2, 0.02), taper(0.16, 0.02), 16, 5))),
      ...sk(I, loft([[0, 0.1, -1.0], [0, 0.05, -2.8], [0, 0, -4.9]], swell(0.24, 0.3, 0.6), swell(0.2, 0.3, 0.6), 12)),
      ...sk(I, ...both(loft([[0.4, 0.4, 1.2], [1.0, 0.7, 2.6], [0.8, 0.6, 3.6], [1.3, 0.5, 4.2]], taper(0.12, 0.02), taper(0.1, 0.02), 14))),
    ],
    glow: [...both(at(new THREE.OctahedronGeometry(0.2), [1.33, 0.5, 4.25]), at(new THREE.OctahedronGeometry(0.17), [0.77, 0, -4.95])), at(new THREE.OctahedronGeometry(0.24), [0, 0, -4.95], [0, 0, 0], [0.8, 0.8, 1.6])],
  });
  const hex = (R: number): P2[] => [0, 1, 2, 3, 4, 5].map((i) => [Math.sin((i * PI) / 3) * R, Math.cos((i * PI) / 3) * R * 1.35]);
  const mirrors = r.batch(6, {
    skin: [...sk(I, plate(hex(0.36), 0.08, 0.04)), ...sk(K, at(plate(hex(0.25), 0.08, 0.02), [0, 0.06, 0]))],
    glow: [at(torus(0.17, 0.025, 6, 4), [0, 0.12, 0], [0, 0, 0], [1, 1, 1.35]), at(slab(0.05, 0.3, 0.04, 0.01, 0), [0, 0.12, 0])],
  });

  const e = eye(0.72, I, K, 1.3, 8);
  const core = r.part({ drift: [0, 2.2, 0], skin: e.skin, glow: e.ring, hot: e.pupil, aura: mergeAura(halo(2.6, 1.7), halo(4.4, -0.2, 0.7)) });

  r.breaks = [
    { at: [1.5, 0.3, 0.3], from: [[outer, [2]], [L1, [1, 2]], [L2, [2]]] },
    { at: [-1.5, 0.3, 0.3], from: [[outer, [5, 6]], [L1, [5, 6]], [L2, [6]], [mirrors, [0, 2, 4]]] },
    { at: [0.4, 0.4, 1.4], from: [[outer, [0, 7]], [L1, [0, 7]], [L2, [0]], [L3, [0, 5]]] },
  ];
  let orbit = 0;
  const lay = (b: Batch, t: number, off: number, y: number, r0: number, pitch: number, sc: number, id: number, bias: number) => {
    for (let i = 0; i < b.n; i++) {
      const a = ((i + off) / b.n) * PI * 2;
      const s = Math.sin(a);
      const c = Math.cos(a);
      // manta: broad to the sides, trimmed to the player
      const k = sc * (1 - bias + bias * 1.45 * s * s + (c < 0 ? 0.1 : 0));
      const breathe = Math.sin(t * 1.4 + i * 0.8 + id * 1.3) * 0.05;
      const fly = r.dk * (1.2 + id * 0.5) * (0.6 + 0.4 * Math.sin(i * 5 + id));
      const R = r0 + fly;
      r.put(b, i, s * R, y + fly * 0.5, c * R, -(pitch + breathe) - r.dk * 0.5, a + r.dk * Math.sin(i * 3 + id), breathe * 2, k);
    }
  };
  return r.model((dt, t) => {
    const p = r.p;
    orbit += dt * (0.5 + p * 0.35 + r.c * 1.6);
    lay(outer, t, 0, -0.45, 0.5, 0.02 - p * 0.02 + r.c * 0.1, 0.94 + p * 0.07 + r.f * 0.05, 0, 0.2);
    lay(L1, t, 0.5, 0.0, 0.5 + p * 0.12, 0.3 - p * 0.14 + r.c * 0.12, 0.98 + p * 0.03, 1, 0.22);
    lay(L2, t, 0, 0.55, 0.38 + p * 0.22, 0.62 - p * 0.26 + r.c * 0.12, 1, 2, 0.12);
    lay(L3, t, 0.5, 1.0, 0.72 + p * 0.22, 0.95 - p * 0.36 - r.f * 0.2 + r.c * 0.1, 1, 3, 0);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * PI * 2 + orbit;
      const R = 3.6 + p * 0.3 - r.c * 0.7 + r.dk * 2.5;
      r.put(mirrors, i, Math.sin(a) * R * 1.13, 1.7 + Math.sin(t * 1.7 + i * 2) * 0.35, Math.cos(a) * R * 0.92, 0.25 + Math.sin(t + i) * 0.3, a + PI / 2, Math.sin(t * 0.9 + i * 2) * 0.45 + r.dk * 4, 1.05 + r.c * 0.2);
    }
    core.position.y = p * 0.15;
  });
}

/* ---------------------------------------------------------- 5 CHAOS QUEEN */

function chaosQueen(): BossModel {
  const I = "#f1e9f7";
  const T = "#6d50c4";
  const G = "#2b2147";
  const K = "#0d0a17";
  const r = new Rig("#8436ff", 0.5, { rim: "#9fe8ff", rimStrength: 0.6 });
  const cyan = glow("#38f0ff", 2);

  // Throne: layered bodice, pauldrons and the train of blades.
  const feather = (a: number, len: number, w: number, y: number, rise: number, r0: number) =>
    at(loft([[0, 0, r0], [0, rise * 0.35, r0 + len * 0.45], [0, rise, r0 + len]], swell(w, 0.4, 0.5), swell(w * 0.42, 0.4, 0.5), 9), [0, y, 0], [0, PI + a, 0]);
  const train: Skin = [];
  const trainGlow: Geo[] = [];
  for (let i = -4; i <= 4; i++) {
    const a = i * 0.27;
    const len = 4.5 - Math.abs(i) * 0.38;
    train.push(...sk(G, feather(a, len, 0.46, -0.35, -0.2, 1.1)));
    train.push(...sk(i % 2 ? T : I, feather(a, len * 0.72, 0.3, -0.02, 0.05, 1.3)));
    trainGlow.push(feather(a + 0.135, len * 0.78, 0.045, -0.12, 0, 1.4));
  }
  const body = r.part({
    drift: [0, -0.4, -1.4],
    skin: [
      ...sk(K, at(lathe([[2.5, -0.6], [2.75, -0.1], [2.3, 0.4], [1.8, 0.6], [0.01, 0.62]], 10), [0, 0, 0], [0, PI / 10, 0]), at(plate([[-1.6, 1.2], [1.6, 1.2], [1.1, 2.6], [0.5, 3.4], [-0.5, 3.4], [-1.1, 2.6]], 0.7, 0.12), [0, 0.1, 0])),
      ...train,
      ...sk(T, ...both(at(arc(1.95, 2.75, 0.75, 1.45, 0.3, 6, 0.07), [0, 0.72, 0], [0, 0, -0.1]), at(arc(1.95, 2.75, 1.55, 2.2, 0.3, 6, 0.07), [0, 0.72, 0], [0, 0, -0.1]))),
      ...sk(I, ...both(at(arc(1.8, 2.35, 0.85, 1.4, 0.22, 5, 0.05), [0, 1.0, 0], [0, 0, -0.1]), at(arc(1.8, 2.35, 1.62, 2.12, 0.22, 5, 0.05), [0, 1.0, 0], [0, 0, -0.1]))),
    ],
    glow: [...trainGlow, at(torus(1.85, 0.06, 48, 5), [0, 0.68, 0]), at(slab(0.5, 1.3, 0.2, 0.15), [0, 0.6, 2.7]), ...both(at(arc(2.42, 2.5, 0.8, 2.15, 0.1, 10, 0.02), [0, 0.92, 0], [0, 0, -0.1]))],
  });

  // Crown: spires that climb toward the camera behind the core.
  const spires: Skin = [];
  const jewels: Geo[] = [];
  for (let i = -3; i <= 3; i++) {
    const a = i * 0.36;
    const len = [3.0, 2.0, 2.3, 1.5][Math.abs(i)];
    spires.push(...sk(i % 2 ? T : I, feather(a, len, i ? 0.27 : 0.36, 0.9, 1.7, 1.25)));
    jewels.push(at(new THREE.OctahedronGeometry(i ? 0.14 : 0.2), [Math.sin(PI + a) * 1.55, 1.42, Math.cos(PI + a) * 1.55], [0, a, 0], [0.8, 0.8, 1.5]));
  }
  const crown = r.part({
    drift: [0.5, 2.6, -1.6],
    skin: [...spires, ...sk(K, at(arc(1.2, 1.72, PI - 1.25, PI + 1.25, 0.34, 16, 0.06), [0, 1.0, 0])), ...sk(I, at(arc(1.14, 1.3, PI - 1.3, PI + 1.3, 0.3, 16, 0.05), [0, 1.24, 0]))],
    glow: jewels,
  });

  // Mask: two halves with horns; they part to show the furnace behind.
  const mask = (): Skin => [
    ...sk(I, at(plate([[0.03, 1.55], [0.55, 1.35], [1.15, 1.7], [1.2, 2.3], [0.85, 3.1], [0.4, 4.1], [0.03, 4.7]], 0.34, 0.1), [0, 1.05, 0], [0, 0, -0.14])),
    ...sk(K, at(plate([[0.28, 2.62], [0.98, 2.1], [1.02, 2.42], [0.5, 2.86]], 0.12, 0.02), [0, 1.33, 0], [0, 0, -0.14])),
    ...sk(T, at(plate([[0.03, 1.5], [0.3, 1.42], [0.24, 2.3], [0.03, 2.9]], 0.2, 0.05), [0, 1.36, 0])),
    ...sk(K, at(plate([[0.72, 3.0], [0.88, 2.75], [0.62, 3.6], [0.48, 3.7]], 0.12, 0.02), [0, 1.3, 0], [0, 0, -0.14])),
    // great horn
    ...sk(I, loft([[0.95, 1.2, 1.85], [2.0, 1.75, 1.75], [3.15, 2.1, 2.5], [3.55, 2.2, 3.8], [3.05, 2.1, 5.0]], swell(0.4, 0.2, 0.75), swell(0.36, 0.2, 0.75), 22, 6)),
    ...[0, 1, 2, 3].flatMap((i) => sk(G, at(new THREE.TorusGeometry(0.39 - i * 0.02, 0.06, 5, 12), [1.35 + i * 0.36, 1.45 + i * 0.13, 1.75 + i * i * 0.05], [0, PI / 2 - i * 0.16, 0]))),
    // brow horn
    ...sk(T, loft([[0.75, 1.3, 1.5], [1.35, 1.8, 0.95], [2.2, 2.0, 0.85], [2.95, 2.0, 1.3]], swell(0.2, 0.25, 0.8), swell(0.18, 0.25, 0.8), 12)),
  ];
  const slit = () => [at(plate([[0.4, 2.62], [0.96, 2.2], [0.96, 2.36], [0.54, 2.72]], 0.1, 0), [0, 1.44, 0], [0, 0, -0.14]), loft([[2.2, 2.02, 1.95], [3.15, 2.42, 2.6], [3.45, 2.42, 3.7], [3.05, 2.2, 4.7]], taper(0.06, 0.02), () => 0.04, 14)];
  const mR = r.part({ drift: [1.6, 1.4, 1.6], skin: mask() });
  const mL = r.part({ drift: [-1.9, 0.9, 1.3], skin: mask().map(([g, c]) => [mirrorX(g), c] as [Geo, string]) });
  const eyes = (g: Geo[], parent: THREE.Object3D) => {
    const x = new THREE.Mesh(bake(g), cyan);
    x.frustumCulled = false;
    r.geos.add(x.geometry);
    parent.add(x);
  };
  eyes(slit(), mR);
  eyes(slit().map(mirrorX), mL);

  // Counter-rotating broken rings.
  const seg = (R: number, w: number, n: number, light: string, dark: string): Spec => {
    const h = (PI / n) * 0.82;
    return {
      skin: [
        ...sk(dark, arc(R - w, R + w, -h, h, 0.3, 7, 0.06)),
        ...sk(light, at(arc(R - w * 0.1, R + w * 1.15, -h * 0.9, h * 0.55, 0.16, 6, 0.05), [0, 0.24, 0])),
        ...sk(light, at(plate([[-0.12, R + w * 0.8], [0.12, R + w * 0.8], [0, R + w * 2.6]], 0.16, 0.04), [0, 0.05, 0], [0, h * 0.6, 0])),
        ...sk(K, ...[-0.5, -0.2, 0.1].map((k) => at(slab(0.09, w * 0.7, 0.1, 0.02, 0.01), [Math.sin(h * k) * (R + w * 0.5), 0.36, Math.cos(h * k) * (R + w * 0.5)], [0, h * k, 0]))),
      ],
      glow: [at(arc(R - w * 0.72, R - w * 0.45, -h * 0.85, h * 0.85, 0.1, 7, 0.02), [0, 0.18, 0])],
    };
  };
  const R1 = 3.45;
  const R2 = 4.55;
  const ring1 = r.batch(8, seg(R1, 0.26, 8, "#b9aed0", K));
  const ring2 = r.batch(7, seg(R2, 0.32, 7, T, K));

  // Crescent mantle.
  const cres = (R: number, a0: number, a1: number, w: number, y: number, h: number) => {
    const path: V3[] = [];
    for (let i = 0; i <= 10; i++) {
      const a = a0 + ((a1 - a0) * i) / 10;
      path.push([Math.sin(a) * R, y, Math.cos(a) * R * 0.94]);
    }
    return loft(path, (t) => w * Math.sin(PI * clamp01(t * 0.94 + 0.03)) ** 0.8, (t) => h * Math.sin(PI * clamp01(t * 0.94 + 0.03)) ** 0.7, 26);
  };
  const mantle = (): Skin => [
    ...sk(G, cres(5.62, 28 * D, 158 * D, 0.62, 0.1, 0.34)),
    ...sk(I, cres(6.0, 27 * D, 159 * D, 0.3, 0.24, 0.34)),
    ...sk(K, cres(5.25, 45 * D, 145 * D, 0.5, -0.15, 0.24)),
    ...[60, 78, 96, 114].flatMap((a, i) => sk(i % 2 ? T : I, at(loft([[0, 0, 5.8], [0, 0.05, 6.3], [0, 0, 7.05 - Math.abs(i - 1.4) * 0.22]], swell(0.24, 0.2, 0.8), swell(0.16, 0.2, 0.8), 6), [0, 0.05, 0], [0, a * D, 0]))),
    ...sk(K, ...[52, 70, 88, 106, 124].map((a) => at(slab(0.12, 0.66, 0.16, 0.04, 0.02), [Math.sin(a * D) * 5.72, 0.36, Math.cos(a * D) * 5.38], [0, a * D, 0]))),
  ];
  const mantleGlow = () => [cres(5.36, 40 * D, 150 * D, 0.06, 0.36, 0.06)];
  const maR = r.part({ drift: [2.4, 0.6, 0.6], skin: mantle(), glow: mantleGlow() });
  const maL = r.part({ drift: [-2.6, 0.9, 0], skin: mantle().map(([g, c]) => [mirrorX(g), c] as [Geo, string]), glow: mantleGlow().map(mirrorX) });

  // Attendant blades: rest folded, fan out toward the player when she attacks.
  const lance = r.batch(6, {
    skin: [...sk(I, loft([[0, 0, -0.7], [0, 0, 0.2], [0, 0, 2.0]], swell(0.26, 0.25, 0.3), swell(0.16, 0.25, 0.3), 8)), ...sk(T, at(plate([[-0.45, -0.5], [0, -0.25], [0.45, -0.5], [0, 0.1]], 0.1, 0.03), [0, 0.05, 0]))],
    glow: [at(slab(0.06, 1.2, 0.05, 0.02, 0.01), [0, 0.17, 0.35])],
  });

  const e = eye(1.12, I, K, 1.05, 18);
  const rays: Geo[] = [];
  for (let i = 0; i < 12; i++) rays.push(at(ray(i % 2 ? 3.6 : 5.4, i % 2 ? 0.4 : 0.6, (i / 12) * PI * 2, 0.8, 0.5), [0, 1.35, 0]));
  const core = r.part({ drift: [0, 1.5, 0], skin: e.skin, glow: e.ring });
  const heart = r.part({ pos: [0, 1.32, 0], drift: [0, 1.5, 0], hot: [at(new THREE.SphereGeometry(0.32, 20, 12), [0, 0, 0], [0, 0, 0], [1, 0.6, 1]), at(torus(0.6, 0.06, 32, 5), [0, -0.1, 0])] });
  const flare = r.part({ aura: mergeAura(halo(3.4, 0.75, 1.2), halo(1.7, 1.75, 1.1), halo(6.2, 0.2, 0.6), ...rays) });

  r.breaks = [
    { at: [4.2, 0.2, -0.6], parts: [maR], from: [[lance, [0, 2, 4]]] },
    { at: [-0.9, 1.2, 1.9], parts: [mL] },
    { at: [-3.2, 0.5, -1], parts: [maL, crown], from: [[lance, [1, 3, 5]]] },
  ];
  let a1 = 0;
  let a2 = 0;
  const m = r.model((dt, t) => {
    const p = r.p;
    const late = clamp01(p - 1);
    cyan.color.set("#38f0ff").multiplyScalar(1.5 + p * 0.4 + r.f * 1.5 + r.c * 1.5 + r.d * 2);
    a1 += dt * (0.35 + p * 0.3 + r.c * 1.5 + r.d * 2);
    a2 -= dt * (0.22 + p * 0.22 + r.c * 0.9 + r.d * 1.5);
    const tilt = 0.05 + p * 0.06 + r.dk * 0.4;
    for (let i = 0; i < 8; i++) {
      const a = a1 + (i / 8) * PI * 2;
      const o = p * 0.16 + late * 0.3 * (1 + Math.sin(i * 2.7)) + r.c * 0.12 + r.dk * (1.6 + Math.sin(i * 4));
      r.put(ring1, i, Math.sin(a) * o, 0.75 + Math.sin(a * 2 + t) * tilt * 2 + late * Math.sin(i * 5 + t) * 0.2, Math.cos(a) * o, late * Math.sin(i * 3) * 0.06, a, late * Math.sin(i * 4 + t) * 0.12 + r.dk * Math.sin(i), 1);
    }
    for (let i = 0; i < 7; i++) {
      const a = a2 + (i / 7) * PI * 2;
      const o = p * 0.14 + late * 0.42 * (1 + Math.sin(i * 3.1 + 1)) + r.dk * (2.2 + Math.sin(i * 5));
      r.put(ring2, i, Math.sin(a) * o, -0.35 + Math.cos(a * 2 - t) * tilt, Math.cos(a) * o, 0, a, late * Math.sin(i * 2 - t) * 0.12 - r.dk * Math.sin(i * 2), 1);
    }
    const o = p * 0.2 + r.c * 0.08;
    const breathe = Math.sin(t * 1.2) * 0.025;
    mR.position.set(late * 0.46 + p * 0.07, p * 0.06, o * 0.4);
    mL.position.set(-mR.position.x, p * 0.06, o * 0.4);
    mR.rotation.set(0, late * 0.14, breathe + late * 0.1);
    mL.rotation.set(0, -late * 0.14, -breathe - late * 0.1);
    maR.position.set(o * 0.9, breathe * 4, 0);
    maL.position.set(-o * 0.9, breathe * 4, 0);
    maR.rotation.set(0, -o * 0.22 + r.c * 0.1 - r.f * 0.05, o * 0.15 + breathe * 2);
    maL.rotation.set(0, o * 0.22 - r.c * 0.1 + r.f * 0.05, -o * 0.15 - breathe * 2);
    crown.position.set(0, p * 0.18, -p * 0.16);
    crown.rotation.x = p * 0.03 + breathe;
    body.scale.setScalar(1 + breathe * 0.3);
    core.position.y = p * 0.2;
    heart.position.y = p * 0.2;
    heart.scale.setScalar(1 + p * 0.1 + late * 0.42 + r.c * 0.2 + r.f * 0.12);
    core.scale.setScalar(1 + r.c * 0.06 + r.f * 0.05);
    flare.rotation.y = t * 0.12;
    flare.scale.setScalar(0.62 + p * 0.2 + r.c * 0.2 + r.f * 0.22 + r.dk * 0.5);
    for (let i = 0; i < 6; i++) {
      const side = i % 2 ? -1 : 1;
      const j = i >> 1;
      const a = side * (0.62 + j * 0.3 + r.c * 0.12 + p * 0.03);
      const R = 4.7 - j * 0.12 + r.f * 0.55 - r.c * 0.4 + Math.sin(t * 1.6 + i) * 0.1 + r.dk * 2.4;
      r.put(lance, i, Math.sin(a) * R, 1.0 + Math.sin(t * 1.3 + i * 1.4) * 0.2, Math.cos(a) * R * 0.85, r.dk * i, side * (0.12 + j * 0.16) * (1 - r.c * 0.7), Math.sin(t + i) * 0.2, 0.8);
    }
  });
  const dispose = m.dispose;
  m.dispose = () => {
    dispose();
    cyan.dispose();
  };
  return m;
}

const FORMS = [sandCrawler, cableLeviathan, siegeSpider, glacierMantis, canopyMirage, chaosQueen];

/** 0 Sand Crawler, 1 Cable Leviathan, 2 Siege Spider, 3 Glacier Mantis, 4 Canopy Mirage, 5 Chaos Queen. Faces +Z. */
export function createBoss(form: number): BossModel {
  return FORMS[((form % FORMS.length) + FORMS.length) % FORMS.length]();
}
