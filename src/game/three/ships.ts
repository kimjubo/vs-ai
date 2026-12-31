import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { Kind, PickKind } from "../contract";
import { at, bake, glow, hull, mirrorX, plasma, plate } from "./kit";

/**
 * Player, enemies and pickups. Every colour is baked into the vertices, so a ship is one hull mesh
 * + one glow mesh + whatever has to move on its own. Geometry is built once per process and shared;
 * materials belong to the instance (flash / pulse).
 */
export type ShipModel = {
  group: THREE.Group;
  /** 0..1 white hit flash */
  flash: { value: number };
  /** bank: -1..1, positive = moving right. charge / thrust: 0..1 (thrust may go a little over). */
  update(dt: number, t: number, s: { bank?: number; charge?: number; thrust?: number }): void;
};

type V2 = [number, number];
type V3 = [number, number, number];
type Geo = THREE.BufferGeometry;

// ---------------------------------------------------------------- palette
const IVORY = "#f3ecdc";
const SAND = "#8b877f";
const STEEL = "#444a58";
const SOOT = "#1b1e27";
const PEARL = "#d8cdf0";
const LILAC = "#665b98";
const VIOLET = "#33285a";
const GUN = "#2c2645";
const VOID = "#0b0814";
const CYAN = "#37e6ff";
const ICE = "#c9fbff";
const MAGENTA = "#ff1f7a";
const ULTRA = "#8a4bff";

// ---------------------------------------------------------------- geometry helpers
const cache = new Map<string, Geo>();
function once(key: string, make: () => Geo) {
  let g = cache.get(key);
  if (!g) cache.set(key, (g = make()));
  return g;
}

const paint = new THREE.Color();
/** Bake parts and stamp one colour (HDR allowed through `k`) on them. */
function tint(color: string, parts: Geo[], k = 1, crease = 0.5) {
  const g = bake(parts, crease);
  paint.set(color).multiplyScalar(k);
  const n = g.attributes.position.count;
  const c = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) c.set([paint.r, paint.g, paint.b], i * 3);
  g.setAttribute("color", new THREE.BufferAttribute(c, 3));
  return g;
}
function join(parts: Geo[]) {
  const g = mergeGeometries(parts, false);
  if (!g) throw new Error("ships: merge failed");
  g.computeBoundingSphere();
  return g;
}
const both = (...gs: Geo[]) => gs.flatMap((g) => [g, mirrorX(g)]);

/** Closed skin through rings of equal length. Winding is fixed from the signed volume. */
function loft(rings: V3[][]): Geo {
  const p: number[] = [];
  const n = rings[0].length;
  const tri = (a: V3, b: V3, c: V3) => p.push(...a, ...b, ...c);
  for (let r = 0; r + 1 < rings.length; r++)
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      tri(rings[r][i], rings[r + 1][i], rings[r + 1][j]);
      tri(rings[r][i], rings[r + 1][j], rings[r][j]);
    }
  const cap = (ring: V3[], keep: boolean) => {
    // project along the dominant normal so that concave plates triangulate properly
    const areas = [[1, 2], [0, 2], [0, 1]].map(([u, v]) => Math.abs(THREE.ShapeUtils.area(ring.map((q) => new THREE.Vector2(q[u], q[v])))));
    const drop = areas.indexOf(Math.max(...areas));
    const [u, v] = [0, 1, 2].filter((k) => k !== drop);
    const flat = ring.map((q) => new THREE.Vector2(q[u], q[v]));
    const turn = Math.sign(THREE.ShapeUtils.area(flat));
    for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(flat, [])) {
      const same = Math.sign(THREE.ShapeUtils.area([flat[a], flat[b], flat[c]])) === turn;
      if (same === keep) tri(ring[a], ring[b], ring[c]);
      else tri(ring[a], ring[c], ring[b]);
    }
  };
  cap(rings[0], true);
  cap(rings[rings.length - 1], false);
  let vol = 0;
  for (let i = 0; i < p.length; i += 9)
    vol +=
      p[i] * (p[i + 4] * p[i + 8] - p[i + 5] * p[i + 7]) -
      p[i + 1] * (p[i + 3] * p[i + 8] - p[i + 5] * p[i + 6]) +
      p[i + 2] * (p[i + 3] * p[i + 7] - p[i + 4] * p[i + 6]);
  if (vol < 0)
    for (let i = 0; i < p.length; i += 9)
      for (let k = 0; k < 3; k++) [p[i + 3 + k], p[i + 6 + k]] = [p[i + 6 + k], p[i + 3 + k]];
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(p, 3));
  return g;
}

/** Armour slab: outline [x, z, topY]; walls lean in by `lean` toward the centroid. */
function slab(pts: V3[], y0: number, lean = 0.12): Geo {
  const cx = pts.reduce((a, q) => a + q[0], 0) / pts.length;
  const cz = pts.reduce((a, q) => a + q[1], 0) / pts.length;
  return loft([
    pts.map(([x, z]): V3 => [x, y0, z]),
    pts.map(([x, z, y]): V3 => [x, y0 + (y - y0) * 0.55, z]),
    pts.map(([x, z, y]): V3 => [x + (cx - x) * lean, y, z + (cz - z) * lean]),
  ]);
}

const HEX: V2[] = [[1, 0], [0.55, 0.85], [-0.55, 0.85], [-1, 0], [-0.55, -0.7], [0.55, -0.7]];
/** Fuselage along Z. sections: [z, halfWidth, halfHeight, y?] */
function spindle(sec: [number, number, number, number?][], x = 0, prof: V2[] = HEX): Geo {
  return loft(sec.map(([z, w, h, y = 0]) => prof.map(([a, b]): V3 => [x + a * w, y + b * h, z])));
}

/** Diamond-section blade along a path. stations: [x, y, z, halfWidth, halfHeight] */
function blade(st: [number, number, number, number, number][]): Geo {
  return loft(
    st.map(([x, y, z, w, h], i) => {
      const a = st[Math.max(0, i - 1)];
      const b = st[Math.min(st.length - 1, i + 1)];
      const l = Math.hypot(b[0] - a[0], b[2] - a[2]) || 1;
      const sx = -(b[2] - a[2]) / l;
      const sz = (b[0] - a[0]) / l;
      return [[x + sx * w, y, z + sz * w], [x, y + h, z], [x - sx * w, y, z - sz * w], [x, y - h * 0.7, z]] as V3[];
    }),
  );
}
/** Crescent blade: arc round (cx, cz) from a0 to a1, widest in the middle, sharp at both ends. */
function crescent(cx: number, cz: number, r: number, a0: number, a1: number, w: number, h: number, y = 0, n = 12, skew = 1) {
  const st: [number, number, number, number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const u = i / n;
    const a = a0 + (a1 - a0) * u;
    const s = Math.max(0.03, Math.sin(Math.PI * Math.pow(u, skew)));
    st.push([cx + Math.cos(a) * r, y, cz + Math.sin(a) * r, w * s, h * s]);
  }
  return blade(st);
}
/** Lathe laid along +Z. pts: [z, radius] */
function turned(pts: V2[], seg = 12): Geo {
  return new THREE.LatheGeometry(pts.map(([z, r]) => new THREE.Vector2(r, z)), seg).rotateX(Math.PI / 2);
}
const ring = (r: number, tube: number, seg = 24) => new THREE.TorusGeometry(r, tube, 6, seg).rotateX(Math.PI / 2);
const puck = (r0: number, r1: number, h: number, seg = 16) => new THREE.CylinderGeometry(r1, r0, h, seg);
const box = (w: number, h: number, d: number, x: number, y: number, z: number) => at(new THREE.BoxGeometry(w, h, d), [x, y, z]);

/** The AI eye: dark socket (hull) + ring, iris (glow). Faces up. */
const socket = (r: number, x: number, y: number, z: number) => [at(puck(r * 1.55, r * 1.3, r * 0.5, 8), [x, y, z], [0, Math.PI / 8, 0])];
const eye = (r: number, x: number, y: number, z: number, k = 2.4) => [
  tint(CYAN, [at(ring(r, r * 0.2), [x, y + r * 0.3, z])], k),
  tint(ICE, [at(new THREE.SphereGeometry(r * 0.42, 10, 6), [x, y + r * 0.22, z], [0, 0, 0], [1, 0.6, 1])], k),
];

/** Soft additive ribbon in XZ, from z = 0 to z = len; black = transparent. */
function plume(x: number, y: number, z: number, w: number, len: number, color: string, k: number, dir = 1): Geo {
  const cols = 8;
  const rows = 9;
  const g = new THREE.PlaneGeometry(1, 1, cols, rows);
  const p = g.attributes.position;
  const c = new Float32Array(p.count * 3);
  paint.set(color).multiplyScalar(k);
  for (let i = 0; i < p.count; i++) {
    const u = p.getX(i) * 2;
    const v = 0.5 - p.getY(i);
    const width = w * (0.75 + 0.6 * Math.sin(Math.min(1, v * 3.2) * Math.PI * 0.6)) * (1 - v * 0.72);
    p.setXYZ(i, x + u * width, y, z + dir * v * len);
    const a = Math.pow(1 - u * u, 2) * Math.pow(1 - v, 1.4);
    c.set([paint.r * a, paint.g * a, paint.b * a], i * 3);
  }
  g.setAttribute("color", new THREE.BufferAttribute(c, 3));
  g.deleteAttribute("uv");
  return g.toNonIndexed();
}
/** Soft additive disc in XZ. */
function halo(r: number, color: string, k: number, hole = 0, y = 0): Geo {
  const g = new THREE.RingGeometry(0.001, r, 28, 8);
  const p = g.attributes.position;
  const c = new Float32Array(p.count * 3);
  paint.set(color).multiplyScalar(k);
  for (let i = 0; i < p.count; i++) {
    const d = Math.hypot(p.getX(i), p.getY(i)) / r;
    const a = d < hole ? 0.25 : Math.pow(Math.max(0, 1 - (d - hole) / (1 - hole)), 2.2);
    c.set([paint.r * a, paint.g * a, paint.b * a], i * 3);
  }
  g.setAttribute("color", new THREE.BufferAttribute(c, 3));
  g.deleteAttribute("uv");
  return g.rotateX(-Math.PI / 2).translate(0, y, 0).toNonIndexed();
}

// ---------------------------------------------------------------- materials
type Flash = { value: number };
const enemyHull = (flash: Flash) =>
  hull({ color: "#ffffff", vertexColors: true, metalness: 0.3, roughness: 0.46, rim: "#b9a2ff", rimStrength: 0.85, rimPower: 2.1, flash });
/** The hero alone wears camo: hard-edged grey blotches over ivory, as on the cover art. */
function heroHull(flash: Flash) {
  const m = hull({ color: "#ffffff", vertexColors: true, metalness: 0.35, roughness: 0.42, rim: "#ffeccb", rimStrength: 0.5, rimPower: 2.4, flash });
  const base = m.onBeforeCompile;
  m.onBeforeCompile = (s, r) => {
    base.call(m, s, r);
    s.fragmentShader = s.fragmentShader
      .replace(
        "void main() {",
        `float camoNoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(kitHash(i), kitHash(i + vec2(1, 0)), f.x), mix(kitHash(i + vec2(0, 1)), kitHash(i + 1.0), f.x), f.y); }
void main() {`,
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
{ vec2 q = vec2(abs(vObj.x), vObj.z) + vec2(3.1, 7.7);
  float n = camoNoise(q * vec2(9.0, 5.5)) * 0.62 + camoNoise(floor(q * 38.0) / 38.0 * 21.0) * 0.38;
  diffuseColor.rgb *= mix(vec3(1.0), vec3(0.26, 0.27, 0.31), smoothstep(0.54, 0.57, n)); }`,
      )
      // Highlights stop short of the bloom threshold: no glow around the ship.
      .replace("#include <opaque_fragment>", "outgoingLight = min(outgoingLight, vec3(0.95));\n#include <opaque_fragment>");
  };
  m.customProgramCacheKey = () => "ships-hero";
  return m;
}
function light(k = 1) {
  const m = glow("#ffffff", k);
  m.vertexColors = true;
  return m;
}
function haze(opacity = 1) {
  const m = plasma("#ffffff", 1, opacity);
  m.vertexColors = true;
  return m;
}
function mount(parent: THREE.Object3D, g: Geo, m: THREE.Material) {
  const mesh = new THREE.Mesh(g, m);
  parent.add(mesh);
  return mesh;
}
/** `group` is the caller's to move; `body` is ours to animate. */
function shell() {
  const group = new THREE.Group();
  const body = new THREE.Group();
  group.add(body);
  return { group, body, flash: { value: 0 } };
}

// ---------------------------------------------------------------- player
function playerHull() {
  const ivory: Geo[] = [];
  const sand: Geo[] = [];
  const steel: Geo[] = [];
  const soot: Geo[] = [];

  // dark keel: everything the armour does not cover is a black gap
  const keel: V2[] = [[0, -1.4], [0.13, -0.95], [0.27, -0.5], [0.43, -0.02], [0.5, 0.42], [0.4, 0.6], [0.2, 0.8], [0.09, 1.08]];
  soot.push(plate([...keel, ...keel.slice(1).reverse().map(([x, z]): V2 => [-x, z])], 0.1, 0.02));

  // nose cone and armour shells: high along the spine, falling to the flank
  ivory.push(...both(slab([[0.012, -1.45, 0.05], [0.1, -1.1, 0.08], [0.2, -0.72, 0.1], [0.12, -0.66, 0.2], [0.075, -0.74, 0.21], [0.05, -1.05, 0.16]], -0.03, 0.06)));
  sand.push(...both(slab([[0.215, -0.68, 0.09], [0.31, -0.36, 0.11], [0.24, -0.26, 0.2], [0.135, -0.26, 0.27], [0.125, -0.6, 0.22]], -0.03, 0.07)));
  ivory.push(...both(slab([[0.325, -0.32, 0.1], [0.45, 0.02, 0.12], [0.45, 0.1, 0.13], [0.3, 0.02, 0.24], [0.255, -0.2, 0.22]], -0.03, 0.07)));
  sand.push(...both(slab([[0.24, -0.2, 0.25], [0.285, 0.06, 0.27], [0.27, 0.3, 0.29], [0.11, 0.38, 0.32], [0.11, -0.2, 0.29]], 0, 0.08)));
  ivory.push(...both(slab([[0.31, 0.08, 0.23], [0.46, 0.17, 0.14], [0.52, 0.44, 0.13], [0.46, 0.56, 0.16], [0.3, 0.46, 0.26]], -0.03, 0.07)));
  ivory.push(...both(slab([[0.27, 0.35, 0.27], [0.27, 0.5, 0.25], [0.2, 0.78, 0.2], [0.17, 1.12, 0.06], [0.105, 0.84, 0.18], [0.105, 0.44, 0.3]], -0.03, 0.08)));
  steel.push(...both(slab([[0.33, 0.14, 0.27], [0.42, 0.21, 0.2], [0.45, 0.36, 0.2], [0.33, 0.33, 0.28]], 0.08, 0.12)));
  // vents
  for (const z of [0, 0.07, 0.14]) soot.push(...both(at(new THREE.BoxGeometry(0.1, 0.03, 0.03), [0.2, 0.285, z], [0, -0.45, 0])));

  // spine: segmented, running out into the tail needle
  soot.push(spindle([[-0.2, 0.09, 0.16, 0.12], [0.5, 0.09, 0.18, 0.12], [1.0, 0.07, 0.1, 0.06]]));
  for (let i = 0; i < 6; i++) sand.push(slab([[-0.05, -0.14 + i * 0.125, 0.33], [0.05, -0.14 + i * 0.125, 0.33], [0.062, -0.06 + i * 0.125, 0.35], [-0.062, -0.06 + i * 0.125, 0.35]], 0.2, 0.1));
  ivory.push(spindle([[0.62, 0.07, 0.1, 0.2], [0.9, 0.08, 0.1, 0.14], [1.14, 0.05, 0.06, 0.07], [1.25, 0.015, 0.02, 0.04]]));

  // cockpit cradle + glass
  steel.push(slab([[0, -0.86, 0.17], [0.07, -0.72, 0.22], [0.115, -0.5, 0.26], [0.09, -0.27, 0.3], [-0.09, -0.27, 0.3], [-0.115, -0.5, 0.26], [-0.07, -0.72, 0.22]], 0, 0.05));

  // wings: thick faceted blade, armoured leading edge, dark hinge line, flap
  steel.push(...both(blade([[0.36, 0.0, 0.26, 0.3, 0.07], [0.66, 0.0, 0.43, 0.24, 0.055], [0.98, -0.01, 0.68, 0.14, 0.035], [1.27, -0.02, 0.96, 0.012, 0.01]])));
  ivory.push(...both(slab([[0.42, -0.06, 0.09], [0.72, 0.2, 0.075], [1.05, 0.55, 0.05], [1.28, 0.98, 0.02], [0.98, 0.64, 0.055], [0.7, 0.36, 0.085], [0.46, 0.18, 0.11]], -0.03, 0.04)));
  sand.push(...both(slab([[0.54, 0.31, 0.095], [0.72, 0.43, 0.09], [0.79, 0.62, 0.07], [0.55, 0.52, 0.09]], 0.0, 0.08)));
  ivory.push(...both(slab([[0.77, 0.47, 0.08], [0.97, 0.68, 0.06], [1.12, 0.87, 0.04], [0.85, 0.67, 0.065]], 0.0, 0.06)));
  soot.push(...both(blade([[0.52, 0.09, 0.24, 0.018, 0.03], [0.98, 0.05, 0.615, 0.012, 0.025]])));

  // engine nacelles
  const nac: V2[] = [[0.42, 0.02], [0.44, 0.115], [0.6, 0.13], [0.74, 0.12], [0.88, 0.088], [0.88, 0.07], [0.78, 0.075]];
  soot.push(...both(at(turned(nac, 10), [0.37, 0.05, 0])));
  steel.push(...both(at(turned([[0.55, 0.138], [0.6, 0.146], [0.66, 0.142], [0.66, 0.12]], 10), [0.37, 0.05, 0])));
  for (const a of [-0.9, 0, 0.9]) sand.push(...both(at(new THREE.BoxGeometry(0.055, 0.02, 0.17), [0.37 + Math.sin(a) * 0.12, 0.05 + Math.cos(a) * 0.12, 0.77], [0.12, 0, -a])));

  return join([tint(IVORY, ivory), tint(SAND, sand), tint(STEEL, steel), tint(SOOT, soot)]);
}
const playerGlow = () =>
  join([
    // canopy: deep blue glass with a cold highlight facet
    tint("#0d3f6b", [slab([[0, -0.76, 0.22], [0.045, -0.68, 0.26], [0.07, -0.48, 0.32], [0.05, -0.32, 0.34], [-0.05, -0.32, 0.34], [-0.07, -0.48, 0.32], [-0.045, -0.68, 0.26]], 0.1, 0.12)], 1),
    tint(ICE, [slab([[-0.035, -0.64, 0.3], [-0.012, -0.64, 0.31], [-0.012, -0.42, 0.345], [-0.045, -0.44, 0.335]], 0.2, 0.05)], 0.9),
    // nose crystal
    tint(CYAN, [slab([[0, -1.18, 0.15], [0.03, -1.08, 0.185], [0, -0.98, 0.19], [-0.03, -1.08, 0.185]], 0.05, 0.3)], 2.6),
    // nozzles: hot discs tipped up so the top-down camera sees them
    tint(CYAN, both(at(puck(0.072, 0.072, 0.02, 10), [0.37, 0.05, 0.86], [Math.PI / 2, 0, 0]), box(0.02, 0.02, 0.13, 0.335, 0.172, 0.69), box(0.02, 0.02, 0.13, 0.405, 0.172, 0.69)), 2.6),
    tint(ICE, both(at(new THREE.SphereGeometry(0.05, 8, 6), [0.37, 0.07, 0.88])), 3),
    tint(CYAN, both(box(0.018, 0.02, 0.09, 1.2, 0.02, 0.9)), 2),
  ]);

/** What each power level adds; level n shows 1..n. */
const POD_HULL: (() => Geo)[] = [
  // 1: inboard cannons on the wing roots
  () => join([
    tint(SAND, both(spindle([[-0.14, 0.04, 0.045, 0.13], [-0.04, 0.07, 0.075, 0.13], [0.3, 0.075, 0.08, 0.13], [0.52, 0.03, 0.03, 0.12]], 0.62))),
    tint(SOOT, both(at(turned([[-0.4, 0.0], [-0.4, 0.036], [-0.32, 0.036], [-0.32, 0.024], [-0.1, 0.028]], 8), [0.62, 0.13, 0]))),
  ]),
  // 2: outboard cannons
  () => join([
    tint(IVORY, both(spindle([[0.22, 0.03, 0.04, 0.1], [0.3, 0.06, 0.065, 0.1], [0.6, 0.065, 0.07, 0.1], [0.82, 0.02, 0.02, 0.09]], 0.92))),
    tint(SOOT, both(at(turned([[0.0, 0.0], [0.0, 0.032], [0.07, 0.032], [0.07, 0.021], [0.25, 0.024]], 8), [0.92, 0.1, 0]))),
  ]),
  // 3: canards at the cheeks
  () => join([
    tint(IVORY, both(blade([[0.24, 0.1, -0.42, 0.13, 0.04], [0.42, 0.11, -0.34, 0.08, 0.03], [0.62, 0.12, -0.2, 0.01, 0.01]]))),
    tint(STEEL, both(blade([[0.27, 0.13, -0.37, 0.05, 0.03], [0.45, 0.13, -0.28, 0.025, 0.02]]))),
  ]),
  // 4: tail scythes framing the engines
  () => join([
    tint(IVORY, both(blade([[0.5, 0.14, 0.46, 0.07, 0.05], [0.66, 0.2, 0.74, 0.075, 0.06], [0.74, 0.24, 1.0, 0.05, 0.05], [0.72, 0.26, 1.28, 0.008, 0.01]]))),
    tint(STEEL, both(blade([[0.52, 0.19, 0.55, 0.025, 0.03], [0.68, 0.26, 0.82, 0.025, 0.03], [0.73, 0.27, 1.04, 0.01, 0.02]]))),
  ]),
];
const POD_GLOW: (() => Geo)[] = [
  () => tint(CYAN, both(box(0.03, 0.02, 0.22, 0.62, 0.2, 0.12), at(new THREE.SphereGeometry(0.03, 8, 5), [0.62, 0.14, -0.38])), 2.4),
  () => tint(CYAN, both(box(0.026, 0.02, 0.18, 0.92, 0.16, 0.45), at(new THREE.SphereGeometry(0.027, 8, 5), [0.92, 0.11, 0.02])), 2.4),
  () => tint(CYAN, both(blade([[0.36, 0.15, -0.3, 0.012, 0.012], [0.58, 0.14, -0.17, 0.008, 0.01]])), 2.4),
  () => tint(CYAN, both(blade([[0.6, 0.2, 0.55, 0.012, 0.014], [0.77, 0.26, 0.84, 0.014, 0.014], [0.8, 0.27, 1.05, 0.006, 0.01]])), 2.6),
];
const pods = (level: number, kind: string, src: (() => Geo)[]) => once(`pods-${kind}-${level}`, () => join(src.slice(0, level).map((f) => f())));

export function createPlayer(): ShipModel {
  const { group, body, flash } = shell();
  const metal = heroHull(flash);
  // Plain painted lights: the hero does not bloom.
  const lamp = light(0.3);
  mount(body, once("player", playerHull), metal);
  mount(body, once("player-glow", playerGlow), lamp);
  const fire = haze();
  fire.color.setScalar(0.4);
  const jets = mount(body, once("player-jet", () => join([
    ...[-0.37, 0.37].flatMap((x) => [plume(x, 0.05, 0, 0.15, 1.2, "#1e8dff", 1.0), plume(x, 0.07, 0, 0.06, 0.75, ICE, 1.9)]),
  ])), fire);
  jets.position.z = 0.87;
  const podHull = mount(body, pods(1, "hull", POD_HULL), metal);
  const podGlow = mount(body, pods(1, "glow", POD_GLOW), lamp);
  podHull.visible = podGlow.visible = false;
  let level = 0;
  let unfold = 1;
  // built up front: swapping geometry mid-fight must not hitch
  for (let l = 1; l <= 4; l++) { pods(l, "hull", POD_HULL); pods(l, "glow", POD_GLOW); }
  group.userData.setPower = (n: number) => {
    const next = Math.max(0, Math.min(4, Math.round(n)));
    if (next === level) return;
    if (next > level) unfold = 0;
    level = next;
    podHull.visible = podGlow.visible = level > 0;
    if (level > 0) {
      podHull.geometry = pods(level, "hull", POD_HULL);
      podGlow.geometry = pods(level, "glow", POD_GLOW);
    }
  };
  let roll = 0;
  let push = 0.6;
  return {
    group,
    flash,
    update(dt, t, s) {
      roll += ((s.bank ?? 0) - roll) * Math.min(1, dt * 12);
      push += ((s.thrust ?? 0.6) - push) * Math.min(1, dt * 9);
      body.rotation.z = -roll * 0.62;
      body.rotation.y = -roll * 0.07;
      const flick = 0.9 + 0.1 * Math.sin(t * 61) + 0.07 * Math.sin(t * 97 + 1.3);
      jets.scale.set(0.85 + push * 0.25, 1, (0.45 + push * 0.85) * flick);
      fire.opacity = (0.65 + 0.35 * push) * flick;
      if (unfold < 1) {
        unfold = Math.min(1, unfold + dt * 4);
        const e = 1 - (1 - unfold) * (1 - unfold);
        podHull.scale.set(0.45 + 0.55 * e, 1, 0.8 + 0.2 * e);
        podGlow.scale.copy(podHull.scale);
      }
    },
  };
}

// ---------------------------------------------------------------- enemies (nose toward +Z)
const droneBody = () =>
  join([
    tint(VOID, [
      spindle([[-0.62, 0.05, 0.05], [-0.4, 0.19, 0.14], [0, 0.26, 0.17], [0.3, 0.14, 0.12], [0.42, 0.06, 0.07]]),
      ...socket(0.13, 0, 0.18, -0.06),
    ]),
    // two carapace halves with a black seam, split again front/back
    tint(PEARL, both(
      slab([[0.07, -0.66, 0.1], [0.2, -0.5, 0.1], [0.3, -0.18, 0.09], [0.22, -0.2, 0.22], [0.13, -0.32, 0.23]], -0.05, 0.05),
      slab([[0.3, 0.02, 0.09], [0.2, 0.32, 0.08], [0.07, 0.48, 0.1], [0.1, 0.24, 0.2], [0.21, 0.06, 0.22]], -0.05, 0.05),
    )),
    tint(LILAC, [
      ...both(slab([[0.31, -0.14, 0.1], [0.33, -0.06, 0.1], [0.31, 0.0, 0.1], [0.21, 0.0, 0.2], [0.21, -0.14, 0.2]], -0.05, 0.05)),
      at(turned([[0.3, 0.09], [0.42, 0.06], [0.92, 0.004]], 8)),
      at(turned([[0.44, 0.03], [0.46, 0.085], [0.52, 0.075], [0.54, 0.03]], 8)),
      at(turned([[0.6, 0.02], [0.62, 0.06], [0.66, 0.05], [0.68, 0.02]], 8)),
    ]),
    tint(VIOLET, both(blade([[0.08, 0.05, -0.5, 0.04, 0.03], [0.2, 0.06, -0.78, 0.004, 0.005]]), blade([[0.14, 0, 0.28, 0.035, 0.03], [0.34, 0.02, 0.44, 0.03, 0.03], [0.3, 0.02, 0.66, 0.004, 0.005]]))),
  ]);
const droneWing = () =>
  join([
    tint(PEARL, [blade([[0.1, 0.03, -0.04, 0.03, 0.03], [0.24, 0.05, -0.15, 0.115, 0.05], [0.48, 0.06, -0.38, 0.125, 0.045], [0.76, 0.07, -0.78, 0.004, 0.005]])]),
    tint(VIOLET, [blade([[0.2, 0.09, -0.11, 0.03, 0.03], [0.47, 0.105, -0.36, 0.045, 0.025], [0.62, 0.09, -0.58, 0.004, 0.01]])]),
    tint(GUN, [at(puck(0.08, 0.06, 0.12, 8), [0.07, 0.03, 0])]),
  ]);

const miteBody = () =>
  join([
    tint(VOID, [spindle([[-0.36, 0.07, 0.06], [-0.18, 0.17, 0.12], [0.06, 0.17, 0.12], [0.3, 0.05, 0.05]]), ...socket(0.11, 0, 0.13, -0.05)]),
    tint(PEARL, both(
      slab([[0.13, -0.3, 0.12], [0.42, -0.4, 0.03], [0.34, -0.08, 0.06], [0.2, 0.1, 0.1], [0.17, -0.1, 0.17]], -0.04, 0.05),
      blade([[0.17, 0.02, 0.1, 0.05, 0.05], [0.21, 0.02, 0.3, 0.05, 0.05], [0.05, 0.02, 0.56, 0.004, 0.005]]),
    )),
    tint(LILAC, [slab([[-0.05, 0.1, 0.13], [0.05, 0.1, 0.13], [0.07, 0.2, 0.12], [0, 0.36, 0.05], [-0.07, 0.2, 0.12]], 0, 0.1), ...both(slab([[0.05, -0.42, 0.08], [0.12, -0.36, 0.1], [0.13, -0.24, 0.14], [0.05, -0.24, 0.17]], 0, 0.08))]),
    tint(VIOLET, both(blade([[0.3, 0.06, -0.12, 0.03, 0.03], [0.4, 0.05, -0.3, 0.03, 0.03], [0.5, 0.04, -0.52, 0.004, 0.005]]))),
  ]);

const swooperBody = () =>
  join([
    tint(VOID, [spindle([[-0.72, 0.05, 0.05], [-0.4, 0.13, 0.12], [-0.05, 0.2, 0.16], [0.35, 0.16, 0.13], [0.9, 0.012, 0.02]]), ...socket(0.13, 0, 0.17, -0.06),
      ...both(blade([[0.12, 0.02, 0.0, 0.08, 0.06], [0.42, 0.02, 0.08, 0.06, 0.05], [0.8, 0.0, -0.04, 0.05, 0.05]]))]),
    tint(PEARL, both(
      // overlapping chevrons down the dagger
      slab([[0.015, 0.16, 0.2], [0.19, 0.14, 0.1], [0.2, 0.3, 0.08], [0.015, 0.46, 0.18]], -0.02, 0.04),
      slab([[0.015, 0.68, 0.12], [0.1, 0.56, 0.06], [0.08, 0.7, 0.04], [0.008, 0.98, 0.04]], -0.02, 0.04),
      slab([[0.05, -0.74, 0.08], [0.1, -0.66, 0.08], [0.15, -0.36, 0.1], [0.17, -0.2, 0.12], [0.07, -0.26, 0.19]], -0.02, 0.05),
      slab([[0.24, 0.0, 0.1], [0.42, 0.06, 0.09], [0.52, 0.03, 0.08], [0.46, 0.17, 0.08], [0.26, 0.12, 0.1]], 0, 0.06),
    )),
    tint(LILAC, both(slab([[0.015, 0.44, 0.17], [0.17, 0.36, 0.08], [0.13, 0.52, 0.06], [0.015, 0.7, 0.13]], -0.02, 0.04))),
  ]);
/** One scythe, arm end near x = 0.8. */
const swooperWing = () =>
  join([
    tint(PEARL, [crescent(0.0, -0.06, 1.0, -1.18, 0.86, 0.13, 0.075, 0, 16, 1.15)]),
    tint(VIOLET, [crescent(-0.03, -0.06, 0.93, -0.72, 0.5, 0.055, 0.1, 0.02, 10)]),
    tint(LILAC, [slab([[0.74, -0.2, 0.1], [0.98, -0.16, 0.1], [1.02, -0.02, 0.1], [0.96, 0.12, 0.1], [0.74, 0.08, 0.1]], -0.05, 0.12)]),
  ]);

const turretBody = () =>
  join([
    tint(VOID, [
      plate([[0, -1.12], [0.3, -1.04], [0.58, -0.7], [0.68, -0.1], [0.52, 0.42], [0.22, 0.66], [-0.22, 0.66], [-0.52, 0.42], [-0.68, -0.1], [-0.58, -0.7], [-0.3, -1.04]], 0.22, 0.04),
      ...socket(0.17, 0, 0.36, -0.66),
      // barrel core
      at(turned([[0.2, 0.2], [0.72, 0.18], [0.74, 0.13], [1.3, 0.12], [1.5, 0.115], [1.5, 0.07], [1.4, 0.06]], 12), [0, 0.12, 0]),
    ]),
    tint(PEARL, [
      ...both(
        // carapace: overlapping flank plates, each ending in a forward-hooked point
        slab([[0.1, -1.18, 0.2], [0.34, -1.06, 0.16], [0.62, -0.78, 0.12], [0.86, -0.36, 0.06], [0.52, -0.58, 0.26], [0.3, -0.64, 0.38], [0.24, -0.92, 0.36]], 0.03, 0.04),
        slab([[0.28, 0.02, 0.33], [0.52, 0.12, 0.22], [0.74, 0.34, 0.1], [0.66, 0.92, 0.04], [0.46, 0.5, 0.14], [0.26, 0.42, 0.24]], 0.03, 0.04),
      ),
      at(turned([[0.92, 0.12], [0.95, 0.18], [1.06, 0.18], [1.1, 0.12]], 12), [0, 0.12, 0]),
      at(turned([[1.3, 0.12], [1.33, 0.19], [1.45, 0.165], [1.5, 0.115]], 12), [0, 0.12, 0]),
    ]),
    tint(LILAC, [
      ...both(slab([[0.3, -0.56, 0.38], [0.54, -0.48, 0.25], [0.8, -0.2, 0.12], [0.92, 0.26, 0.04], [0.56, 0.02, 0.23], [0.27, -0.08, 0.34]], 0.03, 0.05)),
      slab([[-0.13, -0.36, 0.44], [0.13, -0.36, 0.44], [0.2, -0.05, 0.42], [0.12, 0.26, 0.36], [-0.12, 0.26, 0.36], [-0.2, -0.05, 0.42]], 0.1, 0.12),
      at(turned([[0.42, 0.19], [0.46, 0.25], [0.66, 0.24], [0.72, 0.17]], 12), [0, 0.12, 0]),
    ]),
    tint(GUN, both(slab([[0.04, -0.3, 0.47], [0.09, -0.3, 0.47], [0.13, -0.05, 0.46], [0.08, 0.2, 0.4], [0.04, 0.2, 0.4]], 0.3, 0.05))),
  ]);
/** Right-hand legs, pivoting on the body centre. */
const turretLegs = () => {
  const armour: Geo[] = [];
  const bone: Geo[] = [];
  const claw: Geo[] = [];
  // [hipX, hipZ, kneeX, kneeZ, footX, footZ]
  for (const [hx, hz, kx, kz, fx, fz] of [[0.45, -0.72, 0.9, -1.08, 1.28, -0.5], [0.6, -0.14, 1.16, -0.3, 1.4, 0.36], [0.5, 0.3, 0.98, 0.42, 0.98, 1.16]]) {
    bone.push(blade([[hx, 0.02, hz, 0.07, 0.07], [kx, 0.16, kz, 0.06, 0.06]]), at(puck(0.1, 0.075, 0.2, 8), [kx, 0.12, kz]));
    armour.push(blade([[hx + (kx - hx) * 0.3, 0.1, hz + (kz - hz) * 0.3, 0.06, 0.06], [hx + (kx - hx) * 0.6, 0.17, hz + (kz - hz) * 0.6, 0.11, 0.08], [kx, 0.2, kz, 0.05, 0.05]]));
    claw.push(blade([[kx, 0.14, kz, 0.06, 0.06], [kx + (fx - kx) * 0.35 + 0.04, 0.12, kz + (fz - kz) * 0.35, 0.12, 0.08], [fx, -0.08, fz, 0.006, 0.01]]));
  }
  return join([tint(GUN, bone), tint(LILAC, armour), tint(PEARL, claw)]);
};

const mineShellGeo = () => {
  const ico = new THREE.IcosahedronGeometry(1, 0).attributes.position;
  const dark: Geo[] = [];
  const spikes: Geo[] = [];
  const collars: Geo[] = [];
  const seen = new Set<string>();
  const up = new THREE.Vector3(0, 1, 0);
  const v = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const q = new THREE.Quaternion();
  for (let i = 0; i < ico.count; i += 3) {
    v.forEach((p, k) => p.fromBufferAttribute(ico, i + k));
    const c = v[0].clone().add(v[1]).add(v[2]).divideScalar(3);
    const face = (r: number, shrink: number) => v.map((p): V3 => p.clone().sub(c).multiplyScalar(shrink).add(c).multiplyScalar(r).toArray() as V3);
    dark.push(loft([face(0.42, 0.72), face(0.5, 0.72), face(0.55, 0.42)]));
    for (const p of v) {
      const key = p.toArray().map((n) => n.toFixed(2)).join();
      if (seen.has(key)) continue;
      seen.add(key);
      q.setFromUnitVectors(up, p.clone().normalize());
      const put = (g: Geo, r: number) => g.applyQuaternion(q).translate(p.x * r, p.y * r, p.z * r);
      collars.push(put(new THREE.CylinderGeometry(0.085, 0.13, 0.1, 6), 0.47));
      spikes.push(put(new THREE.ConeGeometry(0.078, 0.36, 6), 0.67));
    }
  }
  return join([tint(GUN, dark), tint(PEARL, spikes), tint(VIOLET, collars)]);
};

const lancerBody = () =>
  join([
    tint(VOID, [
      spindle([[-1.16, 0.06, 0.06], [-0.9, 0.2, 0.14], [-0.35, 0.3, 0.18], [0.05, 0.22, 0.14], [0.2, 0.1, 0.08]]),
      ...socket(0.13, 0, 0.2, -0.62),
    ]),
    tint(PEARL, both(
      slab([[0.06, -1.2, 0.1], [0.2, -1.02, 0.12], [0.34, -0.6, 0.12], [0.2, -0.62, 0.27], [0.17, -0.84, 0.25]], -0.05, 0.05),
      // swept shoulder fins
      blade([[0.28, 0.04, -0.4, 0.17, 0.07], [0.5, 0.05, -0.56, 0.11, 0.05], [0.72, 0.06, -0.98, 0.005, 0.01]]),
    )),
    tint(LILAC, [
      ...both(slab([[0.2, -0.54, 0.27], [0.37, -0.5, 0.13], [0.38, -0.2, 0.12], [0.27, 0.08, 0.1], [0.15, -0.06, 0.22], [0.14, -0.36, 0.28]], -0.05, 0.05)),
    ]),
    tint(VIOLET, both(blade([[0.32, 0.12, -0.42, 0.05, 0.04], [0.5, 0.11, -0.56, 0.035, 0.03], [0.65, 0.08, -0.84, 0.005, 0.01]]))),
  ]);
/** Both rails in one mesh: opening them is an x-scale. */
const lancerProngs = () =>
  join([
    tint(GUN, both(spindle([[-0.2, 0.05, 0.08], [0.1, 0.075, 0.1], [0.95, 0.05, 0.08], [1.1, 0.03, 0.05]], 0.24))),
    tint(PEARL, both(
      slab([[0.21, -0.14, 0.16], [0.35, -0.12, 0.08], [0.44, 0.3, 0.05], [0.33, 0.36, 0.1], [0.21, 0.28, 0.17]], -0.05, 0.05),
      slab([[0.2, 0.74, 0.14], [0.3, 0.84, 0.07], [0.27, 1.06, 0.05], [0.1, 1.28, 0.03], [0.17, 1.02, 0.1]], -0.05, 0.05),
    )),
    tint(LILAC, both(slab([[0.21, 0.36, 0.16], [0.32, 0.42, 0.09], [0.37, 0.76, 0.05], [0.3, 0.78, 0.08], [0.21, 0.68, 0.15]], -0.05, 0.05))),
  ]);

type Build = (body: THREE.Group, metal: THREE.Material, lamp: THREE.MeshBasicMaterial) => ShipModel["update"];
const TAU = Math.PI * 2;
const mirrored = (key: string, make: () => Geo) => once(key + "-l", () => { const g = mirrorX(once(key, make)); g.computeBoundingSphere(); return g; });

const BUILD: Record<Kind, Build> = {
  drone(body, metal, lamp) {
    mount(body, once("drone", droneBody), metal);
    mount(body, once("drone-glow", () => join([...eye(0.13, 0, 0.2, -0.06), tint(ULTRA, both(box(0.05, 0.03, 0.1, 0.04, 0.06, -0.62)), 2.4)])), lamp);
    const r = mount(body, once("drone-wing", droneWing), metal);
    const l = mount(body, mirrored("drone-wing", droneWing), metal);
    r.position.x = 0.2;
    l.position.x = -0.2;
    return (_, t, s) => {
      const flap = Math.sin(t * 21);
      r.rotation.set(0, 0.1 * flap, 0.2 + 0.3 * flap);
      l.rotation.set(0, -0.1 * flap, -0.2 - 0.3 * flap);
      body.rotation.z = -(s.bank ?? 0) * 0.5;
      lamp.color.setScalar(0.92 + 0.12 * Math.sin(t * 5));
    };
  },
  mite(body, metal, lamp) {
    body.scale.setScalar(1.12);
    mount(body, once("mite", miteBody), metal);
    mount(body, once("mite-glow", () => join([...eye(0.105, 0, 0.15, -0.05, 2.8)])), lamp);
    const fire = haze();
    const jet = mount(body, once("mite-jet", () => join([plume(0, 0.02, 0, 0.15, 0.6, ULTRA, 2, -1), plume(0, 0.03, 0, 0.06, 0.35, "#e6d4ff", 2, -1)])), fire);
    jet.position.z = -0.33;
    return (_, t, s) => {
      body.rotation.z = -(s.bank ?? 0) * 0.7 + 0.16 * Math.sin(t * 13);
      jet.scale.z = 0.85 + 0.25 * Math.sin(t * 47);
      lamp.color.setScalar(0.9 + 0.35 * Math.max(0, Math.sin(t * 16)));
    };
  },
  swooper(body, metal, lamp) {
    mount(body, once("swooper", swooperBody), metal);
    mount(body, once("swooper-glow", () => join([...eye(0.13, 0, 0.19, -0.06), tint(ULTRA, both(crescent(-0.03, -0.06, 0.835, -0.55, 0.35, 0.018, 0.03, 0.03, 8)), 2.2)])), lamp);
    const r = mount(body, once("swooper-wing", swooperWing), metal);
    const l = mount(body, mirrored("swooper-wing", swooperWing), metal);
    let roll = 0;
    return (dt, t, s) => {
      roll += ((s.bank ?? 0) - roll) * Math.min(1, dt * 8);
      body.rotation.z = -roll * 0.75;
      body.rotation.y = roll * 0.28;
      const flex = 0.05 * Math.sin(t * 3.4);
      r.rotation.set(0, flex - roll * 0.08, 0.1 + flex);
      l.rotation.set(0, -flex - roll * 0.08, -0.1 - flex);
    };
  },
  turret(body, metal, lamp) {
    mount(body, once("turret", turretBody), metal);
    mount(body, once("turret-glow", () => join([
      ...eye(0.17, 0, 0.38, -0.66, 2.6),
      tint(CYAN, [box(0.035, 0.03, 0.36, 0, 0.44, -0.06), at(puck(0.07, 0.07, 0.02, 10), [0, 0.12, 1.47], [Math.PI / 2, 0, 0])], 1.8),
      tint(ULTRA, both(box(0.09, 0.03, 0.03, 0.4, 0.3, -0.58), box(0.03, 0.03, 0.2, 0.24, 0.31, -0.2)), 2),
    ])), lamp);
    const r = mount(body, once("turret-legs", turretLegs), metal);
    const l = mount(body, mirrored("turret-legs", turretLegs), metal);
    return (_, t, s) => {
      r.rotation.y = 0.075 * Math.sin(t * 2.6);
      l.rotation.y = 0.075 * Math.sin(t * 2.6 + 0.9);
      r.rotation.z = 0.06 * Math.sin(t * 2.6 + 1.6);
      l.rotation.z = 0.06 * Math.sin(t * 2.6 + 2.5);
      body.rotation.z = -(s.bank ?? 0) * 0.3;
      lamp.color.setScalar(0.95 + 0.12 * Math.sin(t * 3) + (s.charge ?? 0) * 0.8);
    };
  },
  mine(body, metal, lamp) {
    const spin = new THREE.Group();
    body.add(spin);
    mount(spin, once("mine", mineShellGeo), metal);
    mount(spin, once("mine-core", () => tint(MAGENTA, [new THREE.IcosahedronGeometry(0.4, 1)], 2.4)), lamp);
    const fog = haze();
    const aura = mount(body, once("mine-halo", () => halo(1.05, MAGENTA, 0.5, 0.3, -0.2)), fog);
    const seed = Math.random() * TAU;
    return (_, t) => {
      spin.rotation.set(seed + t * 0.5, t * 0.37, seed * 0.5 + t * 0.21);
      const beat = Math.pow(0.5 + 0.5 * Math.sin(t * 5.5 + seed), 3);
      lamp.color.setScalar(0.55 + 0.9 * beat);
      fog.opacity = 0.35 + 0.65 * beat;
      aura.scale.setScalar(0.92 + 0.14 * beat);
    };
  },
  lancer(body, metal, lamp) {
    mount(body, once("lancer", lancerBody), metal);
    const rails = mount(body, once("lancer-prongs", lancerProngs), metal);
    mount(body, once("lancer-glow", () => join([
      ...eye(0.13, 0, 0.22, -0.62, 2),
      tint(CYAN, [slab([[0, -0.38, 0.27], [0.07, -0.26, 0.27], [0.05, 0.02, 0.2], [0, 0.18, 0.12], [-0.05, 0.02, 0.2], [-0.07, -0.26, 0.27]], 0, 0.2)], 1.7),
    ])), lamp);
    const arc = haze();
    const bolt = mount(body, once("lancer-bolt", () => join([
      plume(0, 0.06, 0, 0.26, 1.35, CYAN, 1.5), plume(0, 0.08, 0, 0.1, 1.2, ICE, 2.4),
      halo(0.5, CYAN, 1.2, 0, 0.1).translate(0, 0, 0.1),
    ])), arc);
    bolt.visible = false;
    return (_, t, s) => {
      const c = s.charge ?? 0;
      rails.scale.x = 1 + c * 0.55 + 0.02 * Math.sin(t * 2) + c * 0.03 * Math.sin(t * 70);
      lamp.color.setScalar(0.85 + c * 1.6 + 0.08 * Math.sin(t * 4));
      bolt.visible = c > 0.02;
      bolt.scale.set(0.35 + c * 0.75, 1, 0.2 + c * 0.8);
      arc.opacity = c * (0.85 + 0.15 * Math.sin(t * 55));
      body.rotation.z = -(s.bank ?? 0) * 0.45;
    };
  },
};

export function createEnemy(kind: Kind): ShipModel {
  const { group, body, flash } = shell();
  return { group, flash, update: BUILD[kind](body, enemyHull(flash), light()) };
}

// ---------------------------------------------------------------- pickups
const GOLD = "#ffb81f";
const MINT = "#2dff86";
const chevron = (z: number, s: number, y: number) =>
  slab([[0, z - 0.3 * s, y], [0.36 * s, z + 0.06 * s, y - 0.06], [0.36 * s, z + 0.24 * s, y - 0.06], [0, z - 0.1 * s, y], [-0.36 * s, z + 0.24 * s, y - 0.06], [-0.36 * s, z + 0.06 * s, y - 0.06]], -0.08, 0.1);

const PICK: Record<PickKind, { ring: string; self: number; geo: () => Geo }> = {
  power: { ring: CYAN, self: 0.25, geo: () => tint("#c8f6ff", [chevron(-0.13, 0.9, 0.2), chevron(0.2, 0.9, 0.2)]) },
  bomb: {
    ring: GOLD, self: 0.12,
    geo: () => join([
      tint(GOLD, [at(turned([[-0.42, 0.004], [-0.36, 0.1], [-0.22, 0.18], [0.06, 0.19], [0.2, 0.12], [0.22, 0.004]], 14))], 1, 0.8),
      tint(SOOT, [at(turned([[-0.16, 0.18], [-0.15, 0.205], [-0.07, 0.205], [-0.06, 0.18]], 14)), at(turned([[0.18, 0.02], [0.18, 0.1], [0.36, 0.07], [0.36, 0.02]], 10))]),
      tint(GOLD, both(slab([[0.05, 0.14, 0.06], [0.25, 0.27, 0.03], [0.25, 0.43, 0.03], [0.05, 0.34, 0.06]], -0.03, 0.05))),
    ]),
  },
  life: {
    ring: MINT, self: 0.12,
    geo: () => join([
      tint(IVORY, both(
        slab([[0.0, -0.4, 0.08], [0.08, -0.16, 0.1], [0.13, 0.12, 0.1], [0.06, 0.34, 0.06], [0.0, 0.2, 0.16]], -0.05, 0.04),
        slab([[0.12, -0.02, 0.08], [0.24, 0.1, 0.05], [0.37, 0.29, 0.02], [0.13, 0.2, 0.08]], -0.05, 0.05),
      )),
      tint(CYAN, both(box(0.05, 0.05, 0.08, 0.09, 0.04, 0.3))),
    ]),
  },
};

export function createPick(kind: PickKind): ShipModel {
  const { group, body, flash } = shell();
  const def = PICK[kind];
  const metal = hull({ color: "#ffffff", vertexColors: true, metalness: 0.25, roughness: 0.25, rim: def.ring, rimStrength: 1.1, rimPower: 1.8, flash });
  // self-lit in its own vertex colours: pickups must never sink into shadow
  metal.emissive.set(def.ring).multiplyScalar(def.self * 0.6);
  const lamp = light();
  const icon = mount(body, once("pick-" + kind, def.geo), metal);
  // broken ring = "collect me"; nothing hostile wears one
  const hoop = mount(body, once("pick-ring-" + kind, () => join([
    tint(def.ring, [0, 1, 2].map((i) => {
      const g = new THREE.TorusGeometry(0.52, 0.03, 6, 14, TAU / 3 - 0.35);
      return g.rotateX(Math.PI / 2).rotateY((i * TAU) / 3);
    }), 2),
    // dark coin behind the icon: keeps it legible over bright scenery
    tint("#0a1220", [at(puck(0.49, 0.49, 0.02, 28), [0, -0.28, 0])]),
  ])), lamp);
  const fog = haze();
  const aura = mount(body, once("pick-halo-" + kind, () => halo(0.8, def.ring, 0.3, 0.1, -0.24)), fog);
  return {
    group,
    flash,
    update(_, t) {
      icon.rotation.z = 0.38 * Math.sin(t * 2.6);
      icon.position.y = 0.06 * Math.sin(t * 3.1);
      hoop.rotation.y = t * 1.3;
      const beat = 0.5 + 0.5 * Math.sin(t * 6);
      lamp.color.setScalar(0.85 + 0.4 * beat);
      fog.opacity = 0.6 + 0.4 * beat;
      aura.scale.setScalar(0.95 + 0.1 * beat);
    },
  };
}
