import * as THREE from "three";
import { box, cyl, facet, fieldTexture, flank, lid, merge, part, rng, shed, Stage, voronoi, type Inst, type Look, type WorldOpts } from "./common";

const look: Look = {
  light: { sun: "#eaf6ff", sunI: 2.5, dir: [10, 11, -8], sky: "#9ccbe8", ground: "#17324a", hemiI: 0.85 },
  fog: { color: "#0b1a28", near: 84, far: 165 },
  shade: { sun: "#d8ecff", sunI: 1.5, dir: [0.74, 0.36, -0.56], sky: "#3f78a8", skyI: 0.3, ground: "#17324a", groundI: 0.4 },
  calm: 5,
};

// uV: distance to the border of the big plates (r), their ids (g), and the same for small shards (b, a).
const H = /* glsl */ `
uniform sampler2D uV;
vec4 plates(vec2 p){ return texture2D(uV, p / 160.); }
const float CR = 11.;
vec2 crater(vec2 p){ // distance to the nearest crater centre, its radius
  float z = mod(p.y, 240.);
  float a = length(p - vec2(p.x, p.y) + vec2(p.x + 6.5, z - 60.));
  float b = length(vec2(p.x - 25., mod(z - 170. + 120., 240.) - 120.)) * 11. / 16.;
  float c = length(vec2(p.x + 40., mod(z - 190. + 120., 240.) - 120.)) * 11. / 13.;
  return vec2(min(a, min(b, c)), 0.);
}
float bowl(float d){
  float in_ = smoothstep(CR, 3., d), rim = exp(-pow((d - CR) / 1.7, 2.));
  return -in_ * 4.6 + rim * 1.9 + exp(-d * d / 3.) * 1.3;
}
float H(vec2 p){
  vec4 v = plates(p);
  float d = crater(p).x + N(p, 9.).r * .8;
  float k = smoothstep(CR + 1., CR + 5., d);
  float lift = (v.g - .5) * 1.5 * k;
  float gap = smoothstep(.035, .0, v.r) * 1.1 * k;
  float ridge = smoothstep(.15, .035, v.r) * .75 * k;
  return lift + ridge - gap + bowl(d) + N(p, 3.).g * 1.6 + smoothstep(22., 60., abs(p.x)) * 3.;
}
`;

let fractures: Float32Array[] | null = null;
/** Big plates and small shards. Baked once per page: it is the slowest thing any world does. */
function fractureTexture() {
  if (!fractures) {
    const big = voronoi(512, 11, 3, 0.5), small = voronoi(512, 34, 9, 0.8);
    fractures = [big.edge, big.id, small.edge, small.id];
  }
  return fieldTexture(512, fractures);
}

export function ice(o: WorldOpts) {
  const S = new Stage(look, o);
  const r = rng(33);
  const uV = { value: S.own(fractureTexture()) };

  S.terrain({
    y: -22, h: H, eps: 0.32, u: { uV },
    pars: /* glsl */ `
// Long arcing double ridges, the scars of a flexing shell.
float linea(vec2 p, float x0, float a, float per, float ph){ return abs(p.x - x0 - a * sin(p.y * TAU / per + ph) - N(p, 8.).r * .8); }
float dbl(float d, float w){ return smoothstep(w, w * .6, abs(d - w * 1.8)); }`,
    f: /* glsl */ `
vec4 v = plates(p);
float cd = crater(p).x + N(p, 9.).r * .8, open = smoothstep(CR + 1., CR + 5., cd), in_ = smoothstep(CR, CR - 3., cd);
vec4 g1 = N(p, 26.);
n = normalize(n + vec3(g1.r, 0., g1.g) * .12);
float tone = v.g * .5 + v.a * .18 + N(p, 5.).r * .22;
vec3 alb = mix(vec3(.09, .15, .22), vec3(.42, .53, .61), sat(tone));
// wind-packed frost
alb = mix(alb, vec3(.58, .68, .76), smoothstep(.15, .8, N(p * vec2(1., 1.), 7.).g + g1.a * .3) * .5);
float ln = max(dbl(linea(p, -4., 17., 240., .5), .32), max(dbl(linea(p, 12., 26., 160., 2.1), .42), dbl(linea(p, 30., 22., 240., 4.), .5)));
ln = max(ln, dbl(linea(p, -38., 20., 160., 1.), .5));
alb = mix(alb, vec3(.62, .70, .74), ln * .5);
alb = plate(p, alb, .4);
// Refraction: look through the skin at a second, deeper fracture field.
vec2 q = p + V.xz / -V.y * 2.6;
vec4 w = plates(q * 1. + vec2(37., 0.));
float clear = smoothstep(.25, -.5, N(p, 7.).g + g1.a * .25) * (1. - ln);
float under = smoothstep(.06, .0, w.b) * .5 + smoothstep(.04, 0., w.r);
alb = mix(alb, vec3(.035, .10, .17), clear * .72);
col = lit(alb, n, 1., 1.);
col += vec3(.03, .22, .38) * under * clear * .8;
col += uSunC * pow(max(dot(reflect(V, n), uSun), 0.), 40.) * clear * .35 * (1. - column() * .6);
// hairlines, then a finer generation that comes and goes
vec4 f4 = plates(p * 3. + 20.);
float fine = smoothstep(.045, .0, f4.r) * smoothstep(-.1, .5, N(p, 6.).a + .1);
col *= 1. - .5 * fine * open;
col *= .86 + .28 * f4.g * open;
col += vec3(.01, .07, .14) * fine * clear;
col *= 1. - .5 * smoothstep(.05, .0, v.b) * open;
// Live fractures: width breathes with noise, the deep ones glow.
float hot = smoothstep(-.35, .55, N(p, 4.).r + .15), wd = .004 + .016 * hot;
float crack = smoothstep(wd + .012, wd, v.r) * open;
float pul = .75 + .25 * sin(uT * .7 + p.y * .1178097);
col = mix(col, vec3(.004, .02, .04), crack * .9);
col += vec3(.12, .60, 1.) * smoothstep(wd, 0., v.r) * open * hot * mix(2.6, .8, column()) * pul;
col += vec3(.02, .17, .40) * exp(-max(v.r - wd, 0.) * 55.) * open * hot * mix(.9, .5, column()) * pul;
// crater floor: flooded, frozen dark, with a faint light far below
vec3 pool = vec3(.02, .07, .12) + vec3(.02, .17, .28) * exp(-cd * cd * .03) * pul + vec3(.03, .2, .3) * smoothstep(.05, 0., w.b) * .5;
col = mix(col, pool, in_ * .8);
`,
  });

  // Ice spires: clusters of leaning six-sided crystals.
  const crystal = (x: number, z: number, h: number, w: number, tx: number, tz: number) => {
    const s = facet(new THREE.CylinderGeometry(w * 0.72, w, h * 0.72, 6, 1, true));
    const t = facet(new THREE.CylinderGeometry(0, w * 0.72, h * 0.28, 6, 1, true));
    t.translate(0, h * 0.5, 0);
    return [part(merge([part(s, "#fff"), part(t, "#fff")]), "#7fb2d6", [x, h * 0.36 - 1, z], [tx, x, tz])];
  };
  const spire = merge([
    ...crystal(0, 0, 12, 1.5, 0.05, 0.05), ...crystal(1.9, 0.6, 7.5, 1.05, 0.12, -0.38), ...crystal(-1.8, 0.7, 8.5, 1.1, 0.16, 0.36),
    ...crystal(0.5, 2.1, 5.5, 0.85, 0.5, -0.1), ...crystal(-0.7, -1.9, 6, 0.95, -0.42, 0.15), ...crystal(2.9, 2, 3.4, 0.6, 0.5, -0.5), ...crystal(-2.9, 2, 3.8, 0.65, 0.45, 0.6),
  ]);
  const seat = "wp.y += H(vec2(org.x, org.z - uScroll)) - 22.;";
  const list: Inst[] = flank(r, o.low ? 26 : 52, 120, 9, 14.5, 62, 0.36).map(({ x, z, side }) => {
    const k = 0.5 + r() * 0.55 + Math.min(0.55, Math.abs(x) / 90);
    return { p: [x, 0, z], r: [0, r() * 6, -side * r() * 0.12], s: [k, Math.min(1.15, k * (0.8 + r() * 0.45)), k], i: [r(), k, 0, 0] };
  });
  S.props(spire, list, {
    period: 120, vpars: H, v: seat, u: { uV },
    f: /* glsl */ `
float up = sat(L.y / (11. * I.y));
float fr = pow(1. - abs(dot(n, V)), 2.);
alb = mix(vec3(.05, .15, .27), vec3(.66, .80, .88), up * up);
alb *= .85 + .3 * N(vec2(L.x + L.z, L.y * .4) * 4., 30.).a;
ao = .45 + .55 * up;
emi += vec3(.03, .22, .42) * (1. - up) * .5 + vec3(.2, .45, .65) * fr * .3;
emi += uSunC * pow(max(dot(reflect(V, n), uSun), 0.), 18.) * .5;`,
  });

  // Shards torn up along the fractures.
  const slab = shed(merge([0, 1, 2].map((i) => part(facet(cyl(1.5 - i * 0.35, 1.7 - i * 0.35, 0.8, 5)), "#8fb4cc", [i * 1.7 - 1.6, 0.3 + i * 0.2, i % 2], [0.5 - i * 0.3, i * 2, 0.35 + i * 0.2]))));
  S.props(slab, flank(r, o.low ? 24 : 60, 96, 7.5, 14, 60, 0.4).map(({ x, z }) => ({ p: [x, 0, z], r: [0, r() * 6, 0], s: 0.5 + r() * 0.9, i: [r(), 0, 0, 0] })), {
    period: 96, vpars: H, v: seat, u: { uV },
    f: `alb *= .7 + .5 * n.y; emi += vec3(.02, .12, .22) * (1. - sat(L.y));`,
  });

  // Survey stations: the only warm light on the moon.
  const dome = new THREE.SphereGeometry(1.9, 12, 4, 0, Math.PI * 2, 0, Math.PI / 2);
  const legs = [0, 1, 2, 3].map((i) => part(shed(box(0.3, 2.4, 0.3)), "#4a5f70", [Math.cos(i * 1.571 + 0.78) * 2.6, -0.8, Math.sin(i * 1.571 + 0.78) * 2.6]));
  const station = merge([
    part(cyl(3.2, 3.4, 0.6, 8), "#8296a6", [0, 0, 0]), part(lid(2.5, 8), "#3b4f60", [0, 0.42, 0]), part(dome, "#a9bcc9", [0, 0.4, 0]),
    part(new THREE.TorusGeometry(1.95, 0.12, 3, 14), "#ffd79a", [0, 0.6, 0], [Math.PI / 2, 0, 0], 1, 0.5), ...legs,
    part(box(5, 0.5, 1.1), "#6a7f8f", [5, 0, 0]), part(cyl(1.5, 1.6, 1.5, 8), "#8296a6", [7.8, 0.4, 0]), part(lid(1.25, 8), "#ffd79a", [7.8, 1.24, 0], [0, 0, 0], 1, 0.22),
    part(cyl(0.06, 0.12, 5, 4, true), "#b9c8d2", [-3.4, 2.4, 0]), part(new THREE.SphereGeometry(1.5, 10, 3, 0, Math.PI * 2, 0, 0.9), "#c3d0d8", [-3.4, 5.6, 0], [2.6, 0, 0.3]),
  ]);
  S.props(station, [
    { p: [11, 2, 20], r: [0, 2.4, 0], s: 0.8, i: [0, 0, 0, 0] }, { p: [-24, 2, 90], r: [0, 0.4, 0], s: 1.2, i: [0, 0, 0, 0] },
    { p: [-11.5, 2, 150], r: [0, 0.5, 0], s: 0.8, i: [0, 0, 0, 0] }, { p: [40, 2, 100], r: [0, 1, 0], s: 1.3, i: [0, 0, 0, 0] }, { p: [30, 2, 215], r: [0, 2, 0], s: 1.2, i: [0, 0, 0, 0] },
  ], { period: 240, vpars: H, v: seat, u: { uV }, double: true, f: `alb *= .8;` });

  // Blowing snow: long streaks at two heights.
  const snow = (y: number, k: number, sp: number, al: number, order: number) =>
    S.sheet({
      y, order,
      f: /* glsl */ `
vec2 q = vec2(p.x * .9 + p.y * .5, p.y - p.x * .5);
float w = N(vec2(q.x * .2222222 - uT * ${sp.toFixed(1)}, q.y), ${k.toFixed(1)}).a;
float g = N(p + vec2(-uT * 2., 0.), 5.).r;
a = smoothstep(.1, 1.1, w + g * .7) * mix(${al.toFixed(2)}, ${(al * 0.4).toFixed(2)}, column()); col = vec3(.50, .64, .76);`,
    });
  snow(-13, 18, 3, 0.3, 18);
  snow(-5, 9, 5, 0.34, 20);
  return S.world();
}
