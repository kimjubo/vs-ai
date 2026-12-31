import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

/**
 * Shared machinery for the scrolling worlds.
 *
 * Nothing scrolls on the CPU. Terrain is a fixed grid whose shader evaluates a height
 * function at (x, z - scroll); props wrap themselves in the vertex shader. Every pattern
 * along Z repeats every LOOP units, so scroll can be reduced mod LOOP without a seam:
 * noise scales are k / LOOP for whole k, prop periods divide LOOP.
 */
export const LOOP = 480;
/** Everything here draws before gameplay, so haze sheets never paint over bullets or effects. */
const BEHIND = -100;

export type V3 = [number, number, number];
export type World = {
  group: THREE.Group;
  light: { sun: string; sunI: number; dir: V3; sky: string; ground: string; hemiI: number };
  /** THREE.Fog applied by the view; also the clear colour. */
  fog: { color: string; near: number; far: number };
  /** scroll = world units travelled. Things move toward +Z and wrap seamlessly. */
  update(dt: number, t: number, scroll: number): void;
  dispose(): void;
};
export type WorldOpts = { low: boolean; plate: THREE.Texture | null };

export type Look = Pick<World, "light" | "fog"> & {
  /** Scenery's own shading (linear multipliers, independent of the light on the ships). */
  shade: { sun: string; sunI: number; dir: V3; sky: string; skyI: number; ground: string; groundI: number };
  /** Highlight compression inside the play column. Higher = calmer. */
  calm: number;
};

type Uniforms = Record<string, THREE.IUniform>;

export function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------- baked noise

const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);

/** Tileable Perlin fbm. base = lattice cells across the tile. */
function perlin(size: number, base: number, octaves: number, seed: number) {
  const out = new Float32Array(size * size);
  const r = rng(seed);
  let amp = 1;
  for (let o = 0; o < octaves; o++, amp *= 0.5) {
    const n = base << o;
    const gx = new Float32Array(n * n);
    const gy = new Float32Array(n * n);
    for (let i = 0; i < n * n; i++) {
      const a = r() * Math.PI * 2;
      gx[i] = Math.cos(a);
      gy[i] = Math.sin(a);
    }
    for (let y = 0; y < size; y++) {
      const fy = (y * n) / size;
      const y0 = Math.floor(fy);
      const ty = fy - y0;
      const r0 = y0 * n;
      const r1 = ((y0 + 1) % n) * n;
      const v = fade(ty);
      for (let x = 0; x < size; x++) {
        const fx = (x * n) / size;
        const x0 = Math.floor(fx);
        const x1 = (x0 + 1) % n;
        const tx = fx - x0;
        const u = fade(tx);
        const a = gx[r0 + x0] * tx + gy[r0 + x0] * ty;
        const b = gx[r0 + x1] * (tx - 1) + gy[r0 + x1] * ty;
        const c = gx[r1 + x0] * tx + gy[r1 + x0] * (ty - 1);
        const d = gx[r1 + x1] * (tx - 1) + gy[r1 + x1] * (ty - 1);
        out[y * size + x] += amp * (a + (b - a) * u + (c + (d - c) * u - a - (b - a) * u) * v);
      }
    }
  }
  let sq = 0;
  for (let i = 0; i < out.length; i++) sq += out[i] * out[i];
  const k = 0.45 / Math.sqrt(sq / out.length); // roughly -1..1
  for (let i = 0; i < out.length; i++) out[i] *= k;
  return out;
}

/** Tileable inverted Worley fbm, 0..1: cauliflower puffs. */
function puffs(size: number, base: number, octaves: number, seed: number) {
  const out = new Float32Array(size * size);
  const r = rng(seed);
  let amp = 0.62;
  for (let o = 0; o < octaves; o++, amp *= 0.45) {
    const n = base << o;
    const px = Float32Array.from({ length: n * n }, r);
    const py = Float32Array.from({ length: n * n }, r);
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const fx = (x * n) / size;
        const fy = (y * n) / size;
        const cx = Math.floor(fx);
        const cy = Math.floor(fy);
        let m = 9;
        for (let j = -1; j <= 1; j++)
          for (let i = -1; i <= 1; i++) {
            const c = ((cy + j + n) % n) * n + ((cx + i + n) % n);
            const dx = cx + i + px[c] - fx;
            const dy = cy + j + py[c] - fy;
            const d = dx * dx + dy * dy;
            if (d < m) m = d;
          }
        out[y * size + x] += amp * Math.max(0, 1 - m);
      }
  }
  return out;
}

/** Tileable Voronoi: distance to the nearest cell border (cell units) and a random id per cell. */
export function voronoi(size: number, n: number, seed: number, warp: number) {
  const edge = new Float32Array(size * size);
  const id = new Float32Array(size * size);
  const r = rng(seed);
  const px = Float32Array.from({ length: n * n }, () => 0.08 + r() * 0.84);
  const py = Float32Array.from({ length: n * n }, () => 0.08 + r() * 0.84);
  const ids = Float32Array.from({ length: n * n }, r);
  const wx = perlin(size, 6, 4, seed + 5);
  const wy = perlin(size, 6, 4, seed + 6);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const q = y * size + x;
      const fx = (x * n) / size + wx[q] * warp + n;
      const fy = (y * n) / size + wy[q] * warp + n;
      const cx = Math.floor(fx);
      const cy = Math.floor(fy);
      let m = 9, mx = 0, my = 0, mc = 0;
      for (let j = -1; j <= 1; j++)
        for (let i = -1; i <= 1; i++) {
          const c = ((cy + j) % n) * n + ((cx + i) % n);
          const dx = cx + i + px[c] - fx;
          const dy = cy + j + py[c] - fy;
          const d = dx * dx + dy * dy;
          if (d < m) { m = d; mx = dx; my = dy; mc = c; }
        }
      let e = 9;
      for (let j = -2; j <= 2; j++)
        for (let i = -2; i <= 2; i++) {
          const c = ((cy + j + n) % n) * n + ((cx + i + n) % n);
          if (c === mc) continue;
          const dx = cx + i + px[c] - fx;
          const dy = cy + j + py[c] - fy;
          const ex = dx - mx, ey = dy - my;
          const l = Math.sqrt(ex * ex + ey * ey);
          const d = ((mx + dx) * 0.5 * ex + (my + dy) * 0.5 * ey) / l;
          if (d < e) e = d;
        }
      edge[q] = e;
      id[q] = ids[mc];
    }
  return { edge, id };
}

/** Pack four float fields into a repeating half-float texture (linear filtering is core in WebGL2). */
export function fieldTexture(size: number, ch: Float32Array[]) {
  const data = new Uint16Array(size * size * 4);
  for (let i = 0; i < size * size; i++) for (let c = 0; c < 4; c++) data[i * 4 + c] = THREE.DataUtils.toHalfFloat(ch[c][i]);
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.HalfFloatType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = t.minFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}

let noiseData: Float32Array[] | null = null;
const NOISE = 256;
/** r, g: broad fbm. b: puffs 0..1. a: finer fbm. Baked once per page, uploaded per world. */
function noiseTexture() {
  noiseData ??= [perlin(NOISE, 4, 5, 11), perlin(NOISE, 4, 5, 29), puffs(NOISE, 6, 3, 47), perlin(NOISE, 8, 4, 71)];
  return fieldTexture(NOISE, noiseData);
}

// ---------------------------------------------------------------- shaders

const HEAD = /* glsl */ `
uniform float uT, uScroll, uCalm;
uniform sampler2D uN;
uniform vec3 uSun, uSunC, uSky, uGnd;
const float TAU = 6.2831853;
vec4 N(vec2 p, float k){ return texture2D(uN, p * (k / ${LOOP}.0)); }
float h11(float n){ return fract(sin(mod(n, 6283.0) * 12.9898) * 43758.5453); }
float h12(vec2 p){ vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float sat(float x){ return clamp(x, 0., 1.); }
float tri(float x){ return abs(fract(x) - .5) * 4. - 1.; }
mat2 rot(float a){ float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }
`;

const FHEAD = /* glsl */ `
#include <common>
#include <fog_pars_fragment>
${HEAD}
varying vec3 vW;
/** x where this point's sight line crosses the gameplay plane. */
float playX(){ return cameraPosition.x + (vW.x - cameraPosition.x) * cameraPosition.y / (cameraPosition.y - vW.y); }
/** 1 over the play column, 0 out at the sides. */
float column(){ return 1. - smoothstep(6., 13., abs(playX())); }
vec3 calm(vec3 c){
  float m = column(), l = luminance(c);
  c = mix(c, vec3(l), .12 * m);
  return c / (1. + l * mix(.35, uCalm, m));
}
uniform sampler2D uPlate; uniform float uPlateOn;
/** Painted ground, mirrored outward past its 60-unit width. */
vec3 plate(vec2 p, vec3 base, float k){
  if (uPlateOn < .5) return base;
  float x = p.x / 60. + .5;
  vec2 uv = vec2(1. - abs(mod(x, 2.) - 1.), -p.y / 120.);
  vec3 c = textureGrad(uPlate, uv, dFdx(p) / vec2(60., 120.), dFdy(p) / vec2(60., 120.)).rgb;
  // Keep the stage's own value structure: take the plate's hue and detail, not its exposure.
  return mix(base, c * (.35 + 1.3 * luminance(base) / (luminance(base) + .12)), k);
}
vec3 lit(vec3 alb, vec3 n, float sh, float ao){
  return alb * (uSunC * max(dot(n, uSun), 0.) * sh + mix(uGnd, uSky, n.y * .5 + .5) * ao);
}
`;

const FTAIL = /* glsl */ `
#include <tonemapping_fragment>
#include <colorspace_fragment>
#include <fog_fragment>
`;

export class Stage {
  group = new THREE.Group();
  low: boolean;
  private look: Look;
  private shared: Uniforms;
  private trash: { dispose(): void }[] = [];

  constructor(look: Look, o: WorldOpts) {
    this.look = look;
    this.low = o.low;
    const s = look.shade;
    const c = (h: string, k: number) => ({ value: new THREE.Color(h).multiplyScalar(k) });
    const plate = o.plate;
    if (plate) {
      plate.wrapS = plate.wrapT = THREE.RepeatWrapping;
      plate.needsUpdate = true;
    }
    this.shared = {
      uT: { value: 0 },
      uScroll: { value: 0 },
      uCalm: { value: look.calm },
      uN: { value: this.own(noiseTexture()) },
      uSun: { value: new THREE.Vector3(...s.dir).normalize() },
      uSunC: c(s.sun, s.sunI),
      uSky: c(s.sky, s.skyI),
      uGnd: c(s.ground, s.groundI),
      uPlate: { value: plate },
      uPlateOn: { value: plate ? 1 : 0 },
    };
  }

  own<T extends { dispose(): void }>(x: T) {
    this.trash.push(x);
    return x;
  }

  private material(vertexShader: string, fragmentShader: string, u: Uniforms, p: THREE.ShaderMaterialParameters) {
    return this.own(
      new THREE.ShaderMaterial({
        ...p,
        vertexShader,
        fragmentShader,
        fog: true,
        uniforms: { ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog), ...this.shared, ...u },
      }),
    );
  }

  add(geo: THREE.BufferGeometry, mat: THREE.Material, order = 0) {
    const m = new THREE.Mesh(geo, mat);
    m.frustumCulled = false;
    m.renderOrder = order + BEHIND;
    m.matrixAutoUpdate = false;
    this.group.add(m);
    return m;
  }

  /**
   * Terrain. `h` defines `float H(vec2 p)` (world x, unscrolled z) relative to `y`.
   * `f` fills `col`; it gets p, n (per-pixel normal), hgt, V (camera -> point).
   */
  terrain(o: { y: number; h: string; f: string; pars?: string; cell?: number; u?: Uniforms; eps?: number; nrm?: string; x?: number; z0?: number; z1?: number }) {
    const cell = o.cell ?? (this.low ? 2 : 1.6);
    const hx = o.x ?? 84;
    const z1 = o.z1 ?? 20;
    // Whole rows only: the grid slides by exactly one cell, so vertices stay glued to the ground.
    const z0 = z1 - Math.ceil((z1 - (o.z0 ?? -74)) / cell) * cell;
    const geo = this.own(new THREE.PlaneGeometry(hx * 2, z1 - z0, Math.round((hx * 2) / cell), Math.round((z1 - z0) / cell)));
    geo.rotateX(-Math.PI / 2);
    geo.translate(0, 0, (z0 + z1) / 2);
    const mat = this.material(
      `#include <common>
#include <fog_pars_vertex>
${HEAD}
varying vec3 vW;
${o.h}
void main(){
  vec4 w = vec4(position, 1.);
  w.z += mod(uScroll, ${cell.toFixed(3)});
  w.y = ${o.y.toFixed(3)} + H(vec2(w.x, w.z - uScroll));
  vW = w.xyz;
  vec4 mvPosition = viewMatrix * w;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`,
      `${FHEAD}
${o.h}
${o.pars ?? ""}
void main(){
  vec2 p = vec2(vW.x, vW.z - uScroll);
  vec3 V = normalize(vW - cameraPosition);
  const float E = ${(o.eps ?? 0.12).toFixed(3)};
  float hgt = H(p);
  vec3 n = ${o.nrm ?? "normalize(vec3(hgt - H(p + vec2(E, 0.)), E, hgt - H(p + vec2(0., E))))"};
  vec3 col = vec3(0.);
  ${o.f}
  gl_FragColor = vec4(calm(max(col, 0.)), 1.);
  ${FTAIL}
}`,
      o.u ?? {},
      {},
    );
    return this.add(geo, mat, -10);
  }

  /** Flat full-view sheet at height y. `f` fills col and a from p (unscrolled) and V. */
  sheet(o: { y: number; f: string; pars?: string; order?: number; add?: boolean; opaque?: boolean; u?: Uniforms; x?: number; z0?: number; z1?: number }) {
    const hx = o.x ?? 90;
    const z0 = o.z0 ?? -100;
    const z1 = o.z1 ?? 24;
    const geo = this.own(new THREE.PlaneGeometry(hx * 2, z1 - z0));
    geo.rotateX(-Math.PI / 2);
    geo.translate(0, o.y, (z0 + z1) / 2);
    const mat = this.material(
      `#include <common>
#include <fog_pars_vertex>
varying vec3 vW;
void main(){
  vW = position;
  vec4 mvPosition = viewMatrix * vec4(position, 1.);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`,
      `${FHEAD}
${o.pars ?? ""}
void main(){
  vec2 p = vec2(vW.x, vW.z - uScroll);
  vec3 V = normalize(vW - cameraPosition);
  vec3 col = vec3(0.); float a = 1.;
  ${o.f}
  if (a < .003) discard;
  gl_FragColor = vec4(calm(max(col, 0.)), sat(a));
  ${FTAIL}
}`,
      o.u ?? {},
      o.opaque ? {} : { transparent: true, depthWrite: false, blending: o.add ? THREE.AdditiveBlending : THREE.NormalBlending },
    );
    return this.add(geo, mat, o.order ?? 0);
  }

  /**
   * Instanced scenery that wraps every `period` units.
   * Geometry carries aC (rgb + emissive). Instances carry aI (four free params).
   * `v` may edit wp (world position, wrapped), nn (normal); has org (instance origin), I.
   * `f` may edit alb, emi, e, ao, sh, a; has n, V, L (local, instance-scaled), I, org.
   * `post` edits col after lighting.
   */
  props(
    geo: THREE.BufferGeometry,
    list: Inst[],
    o: {
      period: number; v?: string; f?: string; post?: string; pars?: string; vpars?: string; u?: Uniforms; order?: number;
      add?: boolean; alpha?: boolean; decal?: boolean; double?: boolean;
    },
  ) {
    this.own(geo);
    if (LOOP % o.period) throw new Error("props: period must divide LOOP");
    const vary = "varying vec3 vN, vL, vLN; varying vec4 vC; flat varying vec3 vO; flat varying vec4 vI;";
    const mat = this.material(
      `#include <common>
#include <fog_pars_vertex>
${HEAD}
varying vec3 vW; ${vary}
attribute vec4 aC, aI;
${o.vpars ?? ""}
void main(){
  mat3 m = mat3(instanceMatrix);
  vec3 s2 = vec3(dot(m[0], m[0]), dot(m[1], m[1]), dot(m[2], m[2]));
  vec3 org = instanceMatrix[3].xyz;
  vec4 I = aI;
  vec3 pos = position;
  vec3 nn = m * (normal / s2);
  org.z = mod(org.z + uScroll, ${o.period}.0) - ${o.period - 24}.0;
  vec3 wp = m * pos + org;
  ${o.v ?? ""}
  vW = wp; vN = nn; vLN = normal; vL = position * sqrt(s2); vO = org; vC = aC; vI = I;
  vec4 mvPosition = viewMatrix * vec4(wp, 1.);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`,
      `${FHEAD}
${vary}
${o.pars ?? ""}
void main(){
  vec3 n = normalize(vN);
  if (!gl_FrontFacing) n = -n;
  vec3 V = normalize(vW - cameraPosition);
  vec3 L = vL, LN = vLN, org = vO; vec4 I = vI;
  vec3 alb = vC.rgb; float e = vC.a; vec3 emi = vec3(0.); float ao = 1., sh = 1., a = 1.;
  ${o.f ?? ""}
  vec3 col = lit(alb * (1. - e), n, sh, ao) + alb * e * 2. + emi;
  ${o.post ?? ""}
  gl_FragColor = vec4(calm(max(col, 0.)), sat(a));
  ${FTAIL}
}`,
      o.u ?? {},
      {
        ...(o.add || o.alpha ? { transparent: true, depthWrite: false } : {}),
        ...(o.add ? { blending: THREE.AdditiveBlending } : {}),
        // Blended but kept in the opaque pass: lands on the terrain, under whatever stands on it.
        ...(o.decal ? { depthTest: false, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor } : {}),
        side: o.double ? THREE.DoubleSide : THREE.FrontSide,
      },
    );
    if (!geo.attributes.aC) paint(geo, "#ffffff", 0);
    const mesh = new THREE.InstancedMesh(geo, mat, list.length);
    const ai = new Float32Array(list.length * 4);
    const mtx = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), p = new THREE.Vector3(), s = new THREE.Vector3();
    list.forEach((it, i) => {
      const sc = it.s ?? 1;
      p.set(...it.p);
      q.setFromEuler(e.set(...(it.r ?? [0, 0, 0])));
      if (typeof sc === "number") s.setScalar(sc);
      else s.set(...sc);
      mesh.setMatrixAt(i, mtx.compose(p, q, s));
      ai.set(it.i ?? [0, 0, 0, 0], i * 4);
    });
    geo.setAttribute("aI", new THREE.InstancedBufferAttribute(ai, 4));
    mesh.frustumCulled = false;
    mesh.renderOrder = (o.order ?? 0) + BEHIND;
    this.own(mesh);
    this.group.add(mesh);
    return mesh;
  }

  world(): World {
    const { shared, group, trash } = this;
    return {
      group,
      light: this.look.light,
      fog: this.look.fog,
      update(_dt, t, scroll) {
        shared.uT.value = t;
        shared.uScroll.value = ((scroll % LOOP) + LOOP) % LOOP;
      },
      dispose() {
        group.removeFromParent();
        for (const x of trash) x.dispose();
        trash.length = 0;
      },
    };
  }
}

export type Inst = { p: V3; r?: V3; s?: V3 | number; i?: [number, number, number, number] };

// ---------------------------------------------------------------- modelling

/** Give every vertex a colour and an emissive amount. */
export function paint(g: THREE.BufferGeometry, color: THREE.ColorRepresentation, e = 0) {
  const c = new THREE.Color(color);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b, e], i * 4);
  g.setAttribute("aC", new THREE.BufferAttribute(a, 4));
  return g;
}

/** Placed, painted primitive. */
export function part(g: THREE.BufferGeometry, color: THREE.ColorRepresentation, pos: V3 = [0, 0, 0], rot: V3 = [0, 0, 0], scale: V3 | number = 1, e = 0) {
  const s: V3 = typeof scale === "number" ? [scale, scale, scale] : scale;
  g.applyMatrix4(
    new THREE.Matrix4().compose(new THREE.Vector3(...pos), new THREE.Quaternion().setFromEuler(new THREE.Euler(...rot)), new THREE.Vector3(...s)),
  );
  return paint(g, color, e);
}

export const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);
export const cyl = (r0: number, r1: number, h: number, n = 8, open = false) => new THREE.CylinderGeometry(r0, r1, h, n, 1, open);

export function merge(parts: THREE.BufferGeometry[]) {
  const flat = parts.map((p) => {
    const g = p.index ? p.toNonIndexed() : p;
    for (const k of Object.keys(g.attributes)) if (k !== "position" && k !== "normal" && k !== "aC") g.deleteAttribute(k);
    return g;
  });
  const m = mergeGeometries(flat, false);
  if (!m) throw new Error("merge failed");
  return m;
}

/** Lid of a cylinder: a flat disc facing up. */
export const lid = (r: number, n = 8) => new THREE.CircleGeometry(r, n).rotateX(-Math.PI / 2);

/** Drop faces pointing straight down. The camera always looks from above; only for props that stay upright. */
export function shed(g: THREE.BufferGeometry) {
  const src = g.index ? g.toNonIndexed() : g;
  const p = src.attributes.position;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  const keep: number[] = [];
  for (let i = 0; i < p.count; i += 3) {
    a.fromBufferAttribute(p, i);
    b.fromBufferAttribute(p, i + 1).sub(a);
    c.fromBufferAttribute(p, i + 2).sub(a);
    b.cross(c);
    if (b.y > -0.8 * b.length()) keep.push(i, i + 1, i + 2);
  }
  const out = new THREE.BufferGeometry();
  for (const [name, at] of Object.entries(src.attributes)) {
    const n = at.itemSize;
    const arr = new Float32Array(keep.length * n);
    keep.forEach((v, i) => { for (let k = 0; k < n; k++) arr[i * n + k] = at.array[v * n + k]; });
    out.setAttribute(name, new THREE.BufferAttribute(arr, n));
  }
  src.dispose();
  return out;
}

/** Faceted normals (rock, ice). */
export function facet(g: THREE.BufferGeometry) {
  const f = g.index ? g.toNonIndexed() : g;
  f.computeVertexNormals();
  return f;
}

/** Push vertices around by position hash: same corner, same offset, so no cracks open. */
export function rough(g: THREE.BufferGeometry, amt: number, seed = 1) {
  const p = g.attributes.position;
  const h = (x: number, y: number, z: number, k: number) => {
    const s = Math.sin(Math.round(x * 50) * 12.9 + Math.round(y * 50) * 78.2 + Math.round(z * 50) * 37.7 + k * 91.3 + seed) * 43758.5;
    return s - Math.floor(s) - 0.5;
  };
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    p.setXYZ(i, x + h(x, y, z, 1) * amt, y + h(x, y, z, 2) * amt, z + h(x, y, z, 3) * amt);
  }
  return g;
}

/** Scatter along both sides. Dense where phones can see (|x| 7..14), then out to `far` for desktop. */
export function flank(r: () => number, n: number, period: number, near: number, mid: number, far: number, share = 0.45): { x: number; z: number; side: number }[] {
  return Array.from({ length: n }, (_, i) => {
    const side = i % 2 ? 1 : -1;
    const x = r() < share ? near + r() * (mid - near) : mid + r() * (far - mid);
    return { x: x * side, z: ((i + r() * 0.8) / n) * period, side };
  });
}
