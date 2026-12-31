import * as THREE from "three";
import { box, cyl, facet, lid, merge, part, rng, rough, shed, Stage, type Inst, type Look, type WorldOpts } from "./common";

const look: Look = {
  light: { sun: "#ffd9b0", sunI: 2.7, dir: [10, 9, -9], sky: "#a8d8c8", ground: "#2a4a48", hemiI: 0.9 },
  fog: { color: "#0f2a2a", near: 88, far: 190 },
  shade: { sun: "#ffc79a", sunI: 1.7, dir: [0.72, 0.4, -0.57], sky: "#5fa596", skyI: 0.42, ground: "#17403f", groundI: 0.4 },
  calm: 5,
};

/**
 * One cloud deck, treated as a relief: broad noise decides where cloud is, puffs give it a
 * cauliflower surface, and the low sun rakes across the resulting slope.
 */
const deck = (k: number, cover: number, drift: number, tall: number, amt: string) => /* glsl */ `
vec2 q = p + vec2(uT * ${drift.toFixed(2)}, uT * ${(drift * 0.3).toFixed(2)});
const float K = ${k.toFixed(1)}, C = ${cover.toFixed(2)};
vec3 d = cloud(q, K, C);
if (d.x <= 0.) discard;
const float E = .5;
float dx = cloud(q + vec2(E, 0.), K, C).z - d.z, dy = cloud(q + vec2(0., E), K, C).z - d.z;
vec3 n = normalize(vec3(-dx * ${tall.toFixed(1)}, E, -dy * ${tall.toFixed(1)}));
// self-shadow: is there taller cloud toward the sun?
float occ = sat((cloud(q + uSun.xz * 4.5, K, C).z - d.z) * .9);
// wrapped light: cloud scatters, so the terminator is soft and never black
float sun = pow(sat((dot(n, uSun) + .28) / 1.1), 1.5) * (1. - .65 * occ);
float crown = smoothstep(.2, 1.5, d.z);
vec3 shadow = mix(vec3(.022, .080, .084), vec3(.13, .235, .205), crown * (n.y * .5 + .5));
vec3 warm = mix(vec3(.85, .30, .22), vec3(1., .70, .43), smoothstep(.05, .6, sun));
shadow *= mix(1., .62, column());
col = shadow + warm * sun * ${amt};
a = smoothstep(0., .22, d.x);`;
const DENS = /* glsl */ `
vec3 cloud(vec2 p, float k, float cover){ // edge density, body, height
  vec4 a = N(p, k);
  float body = a.r * .62 + a.g * .3 - cover;
  vec2 w = p + N(p, 3.).rg * 3.;
  float puff = N(w, k * 3.).b, fine = N(w, k * 8.).b;
  float d = body + (puff - .45) * .55 + (fine - .4) * .14;
  float h = smoothstep(-.2, .9, body) * 1.1 + puff * 1.05 + fine * .22;
  return vec3(d, body, h * smoothstep(0., .5, d + .1));
}`;

export function clouds(o: WorldOpts) {
  const S = new Stage(look, o);
  const r = rng(52);

  // The sea, a long way down: broad swell and one long sun glitter.
  S.sheet({
    y: -62, opaque: true, order: -20, x: 130, z0: -110, z1: 16,
    f: /* glsl */ `
vec2 g = vec2(N(p + uT, 20.).r, N(p.yx * vec2(1., -1.) + uT, 20.).g) + vec2(N(p, 60.).a, N(p.yx, 60.).a) * .5;
vec3 n = normalize(vec3(g.x * .22, 1., g.y * .22));
col = mix(vec3(.006, .034, .042), vec3(.016, .075, .078), sat(.5 + N(p, 4.).r * .6));
float land = N(p, 3.).g + N(p, 9.).r * .3;
vec3 isle = mix(vec3(.03, .07, .045), vec3(.075, .115, .065), sat(.5 + N(p, 24.).r));
col = mix(col, vec3(.04, .16, .14), smoothstep(.42, .62, land) * .6);
col = mix(col, isle, smoothstep(.60, .66, land));
col = plate(p, col, .5);
col += vec3(1., .62, .36) * pow(max(dot(reflect(V, n), normalize(uSun + vec3(0., .55, 0.))), 0.), 26.) * .16 * (1. - column() * .7);
`,
  });
  S.sheet({ y: -42, order: -12, x: 110, z0: -110, pars: DENS, f: deck(4, -0.05, 0.5, 2.2, ".5") + "col = mix(col, vec3(.02, .08, .08), .35);" });
  S.sheet({ y: -27, order: -4, x: 100, z0: -90, pars: DENS, f: deck(5, 0.2, 0.8, 2.4, "mix(1.02, .42, column())") });

  // --- data islands ---------------------------------------------------------------------------
  const ivory = "#cfc6ae", ivoryD = "#8f8a78", green = "#3f7a52", greenD = "#2b5a40", rock = "#4a4d48", rockD = "#2f3634";
  const disc = (R: number, y: number, h: number, c: string, n = 10) => part(shed(cyl(R, R * 0.97, h, n)), c, [0, y, 0]);
  const under = (R: number, h: number, seed: number) => {
    const g = new THREE.CylinderGeometry(R, R * 0.12, h, 9, 3, true);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const t = 0.5 - p.getY(i) / h;
      const k = 1 + Math.sin(t * Math.PI) * 0.12 - t * 0.12;
      p.setX(i, p.getX(i) * k);
      p.setZ(i, p.getZ(i) * k);
    }
    return part(facet(rough(g, R * 0.17, seed)), rock, [0, -h / 2, 0]);
  };
  /** Hyperboloid cooling tower with ribs and a dark throat. */
  const tower = (x: number, y: number, z: number, h: number, w: number) => {
    const pts = Array.from({ length: 6 }, (_, i) => { const t = i / 5; return new THREE.Vector2(w * (0.62 + 0.62 * Math.pow(t - 0.68, 2) * 1.7), t * h); });
    return [part(new THREE.LatheGeometry(pts, 14), ivory, [x, y, z]), part(lid(w * 0.64, 12), "#1c2624", [x, y + h * 0.93, z]), part(new THREE.TorusGeometry(w * 0.735, 0.1, 3, 14), "#f0e6cc", [x, y + h, z], [Math.PI / 2, 0, 0])];
  };
  const mast = (x: number, y: number, z: number, h: number) => [
    part(cyl(0.05, 0.16, h, 4, true), "#d8d2c0", [x, y + h / 2, z]),
    ...[0.45, 0.65, 0.82].map((t, i) => part(box(1.5 - i * 0.4, 0.09, 0.09), "#d8d2c0", [x, y + h * t, z], [0, i * 0.8, 0])),
  ];
  const tree = (n: number, R0: number, R1: number, y: number) => Array.from({ length: n }, () => {
    const a = r() * Math.PI * 2, d = R0 + r() * (R1 - R0), s = 0.35 + r() * 0.4;
    return part(new THREE.OctahedronGeometry(s, 0), r() > 0.5 ? green : "#5f9560", [Math.cos(a) * d, y + s * 0.5, Math.sin(a) * d]);
  });
  const block = (x: number, y: number, z: number, w: number, h: number, d: number, a = 0) => [
    part(shed(box(w, h, d)), ivory, [x, y + h / 2, z], [0, a, 0]), part(shed(box(w * 0.8, 0.08, d * 0.8)), ivoryD, [x, y + h + 0.03, z], [0, a, 0]),
    part(shed(box(w * 1.01, 0.14, d * 1.01)), "#7fe0b4", [x, y + h * 0.6, z], [0, a, 0], 1, 0.22),
  ];
  const nT = o.low ? 14 : 34;
  const isleA = merge([
    under(6.4, 9, 1), disc(6.5, 0.1, 0.5, greenD, 12), disc(5.2, 0.5, 0.45, green, 12), part(new THREE.TorusGeometry(6.4, 0.2, 3, 18), ivory, [0, 0.4, 0], [Math.PI / 2, 0, 0]),
    ...tower(-1.8, 0.6, -1.2, 5.2, 2), ...tower(2, 0.6, -2.3, 4, 1.5), ...block(1.9, 0.6, 1.6, 2.6, 1.1, 1.7, 0.4), ...block(-1.4, 0.6, 3, 1.6, 0.8, 1.2, -0.3), ...mast(4, 0.5, 0.2, 5.5), ...tree(nT, 3.6, 5.9, 0.4),
  ]);
  const isleB = merge([
    under(5, 7.5, 3), disc(5.1, 0.1, 0.5, ivoryD, 12), disc(4.3, 0.42, 0.3, green, 12), disc(2.6, 0.9, 0.9, ivory, 12), disc(2.2, 1.4, 0.14, "#5f9560", 12),
    ...mast(0, 1.4, 0, 8), ...block(-2.9, 0.5, 1.4, 1.3, 1.5, 1.3), ...block(2.7, 0.5, 1.8, 1.1, 2, 1.1, 0.5), ...block(0.4, 0.5, 3.1, 1.5, 0.7, 1),
    // dish
    part(new THREE.SphereGeometry(1.7, 10, 3, 0, Math.PI * 2, 0, 0.95), "#e6dfca", [-1.9, 3.6, -2], [2.5, 0, 0.5]), part(cyl(0.12, 0.2, 2.4, 4, true), ivoryD, [-1.7, 1.6, -1.8]), ...tree(nT, 3, 4.7, 0.4),
  ]);
  const place = (list: [number, number, number, number][], seed: number): Inst[] => list.map(([x, y, z, s], i) => ({ p: [x, y, z], r: [0, seed + i * 1.9, 0], s, i: [(i * 0.37 + seed) % 1, s, 0, 0] }));
  const iso = {
    period: 160, double: true,
    v: "wp.y += sin(uT * .5 + I.x * 20.) * .35;",
    f: /* glsl */ `
float below = smoothstep(.0, -5., L.y / I.y);
alb *= .85 + .3 * N(L.xz * 3. + L.y * 2., 40.).a;
ao = 1. - .55 * below; sh = 1. - .6 * below;
emi += vec3(.10, .17, .13) * pow(1. - abs(dot(n, V)), 3.) * .7;`,
    // aerial perspective: far islands sink into the blue-green
    post: "col = mix(col, vec3(.05, .13, .125), smoothstep(-15., -27., vW.y) * .75);",
  };
  S.props(isleA, place([[10.5, -15.5, 20, 0.72], [-20, -11, 62, 1], [27, -10, 104, 1.15], [-9.5, -17, 118, 0.72], [46, -14, 40, 1.4], [-46, -12, 10, 1.5], [3.5, -23, 84, 0.42], [-58, -18, 110, 1.4]], 0.3), iso);
  S.props(isleB, place([[-10, -15, 42, 0.75], [22, -13, 60, 1], [10.5, -17, 146, 0.8], [11, -19, 82, 0.6], [-27, -16, 138, 1.2], [-34, -20, 84, 1], [40, -17, 146, 1.2], [-5, -23.5, 4, 0.42], [62, -18.5, 90, 1.5]], 1.1), iso);

  // Steam leaning off the cooling towers.
  const puff = new THREE.PlaneGeometry(1, 1);
  puff.rotateX(-Math.PI / 2);
  const steam: Inst[] = [];
  for (const [x, y, z, s] of [[10.5, -15.5, 20, 0.72], [-20, -11, 62, 1], [27, -10, 104, 1.15], [-9.5, -17, 118, 0.72], [46, -14, 40, 1.4], [-46, -12, 10, 1.5]] as const)
    for (let i = 0; i < 5; i++) steam.push({ p: [x, y + 4.5 * s, z], s, i: [i / 5, r(), s, 0] });
  S.props(puff, steam, {
    period: 160, alpha: true, order: 10,
    v: "float u = fract(uT * .06 + I.x); wp = org + position * I.z * (2.5 + u * 6.) + vec3(-u * 6. , u * 2., u * 3.) * I.z;",
    f: /* glsl */ `
vec2 c = L.xz / I.z; float u = fract(uT * .06 + I.x);
float d = 1. - length(c) * 2.; float pf = N(c * 40. + I.y * 400., 12.).b;
a = smoothstep(.0, .7, d * (.6 + pf)) * (1. - u) * smoothstep(0., .1, u) * .5;`,
    post: "col = mix(vec3(.16, .24, .22), vec3(.80, .60, .42), sat(.5 + (L.x - L.z) * .35 / I.z)) * mix(1., .55, column());",
  });

  // Thin veil rushing past just under the fighters.
  S.sheet({
    y: -5, order: 20, pars: DENS,
    f: /* glsl */ `
vec2 q = p + vec2(uT * 1.5, 0.);
float d = N(q, 4.).g * .8 + N(q + N(p, 4.).rg * 8., 9.).b * .5 - .55;
a = smoothstep(0., .8, d) * mix(.5, .12, column()); col = mix(vec3(.20, .30, .27), vec3(.80, .58, .42), sat(d));`,
  });
  return S.world();
}
