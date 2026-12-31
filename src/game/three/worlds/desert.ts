import * as THREE from "three";
import { box, cyl, flank, merge, part, rng, Stage, type Inst, type Look, type WorldOpts } from "./common";

const look: Look = {
  light: { sun: "#ffd9a8", sunI: 2.6, dir: [-9, 12, -8], sky: "#b9a6c8", ground: "#3a2620", hemiI: 0.75 },
  fog: { color: "#2a1c20", near: 84, far: 170 },
  shade: { sun: "#ffc98a", sunI: 1.9, dir: [-0.62, 0.42, -0.66], sky: "#8d7fb0", skyI: 0.5, ground: "#5a3a3a", groundI: 0.25 },
  calm: 4,
};

// Transverse dunes: a slow windward ramp up to a knife-edge crest, then a slip face toward the player.
// The noise is bilinear, so slopes are differenced over a whole texel of the smooth phase and pushed
// through the profile's exact derivative. That keeps the sand smooth and the crest razor sharp.
const H = /* glsl */ `
const float CREST = .7;
float phase(vec2 p){ return p.y / 24. + p.x * .03 + N(p, 2.).r * .62 + N(p, 5.).g * .13; }
float amp(vec2 p){ return smoothstep(-.75, .6, N(p, 2.).g + N(p, 3.).a * .3); }
float prof(float f){ return f < CREST ? pow(f / CREST, 1.7) : 1. - smoothstep(0., 1., (f - CREST) / (1. - CREST)) * .55 - .45 * (f - CREST) / (1. - CREST); }
float base(vec2 p){ return N(p, 2.).b * 3. - 1.5; }
float H(vec2 p){ return prof(fract(phase(p))) * amp(p) * 4.6 + base(p) - 2.; }
`;

export function desert(o: WorldOpts) {
  const S = new Stage(look, o);
  const r = rng(7);

  S.terrain({
    y: -21, h: H, nrm: "duneN(p)",
    pars: /* glsl */ `
vec3 duneN(vec2 p){
  const float E = 1.;
  vec2 ex = vec2(E, 0.), ey = vec2(0., E);
  float ph = phase(p), f = fract(ph), k = amp(p) * 4.6;
  vec2 g = vec2(phase(p + ex) - phase(p - ex), phase(p + ey) - phase(p - ey)) / (2. * E);
  float q = (f - CREST) / (1. - CREST);
  float d = f < CREST ? 1.7 / CREST * pow(f / CREST, .7) : -(.55 * 6. * q * (1. - q) + .45) / (1. - CREST);
  // second, smaller dune field riding on the first
  float r1 = N(p, 13.).g, r2 = N(p + ex * .5, 13.).g, r3 = N(p + ey * .5, 13.).g;
  vec2 s = vec2(base(p + ex) - base(p), base(p + ey) - base(p)) + vec2(r2 - r1, r3 - r1) * .22;
  return normalize(vec3(-(g * d * k + s), 1.)).xzy;
}
// Half-buried circuit traces: straight runs with 45-degree jogs.
float trace(vec2 p, float x0, float amp, float per, float ph){
  float x = x0 + amp * clamp(tri(p.y / per + ph) * 2.2, -1., 1.);
  return abs(p.x - x);
}`,
    f: /* glsl */ `
float f = fract(phase(p)), k = amp(p), w = prof(f);
float broad = N(p, 9.).r;
// wind ripples, combed along the crest line
float rip = sin((p.y + p.x * .4) * 5.196735 + N(p, 16.).g * 9.);
n = normalize(n + vec3(.03, 0., .07) * rip * smoothstep(.0, .4, w) * smoothstep(CREST + .02, CREST - .05, f));
vec3 alb = mix(vec3(.27, .165, .15), vec3(.66, .43, .23), sat(w * k * .95 + broad * .22));
alb = mix(alb, vec3(.225, .165, .175), column() * .68);
alb *= .95 + .1 * N(p, 60.).a;
alb = plate(p, alb, .4);
// the slip face throws its shadow over the foot of the next dune
float foot = 1. - smoothstep(0., .03 + .16 * k, f);
float sh = 1. - .85 * foot * smoothstep(.05, .4, k);
col = lit(alb, n, sh, .6 + .4 * w);
// low sun grazing the crest lip
float lip = smoothstep(CREST - .07, CREST, f) * (1. - smoothstep(CREST, CREST + .012, f)) * k;
col += alb * uSunC * lip * .75;
// combed sand streams down the slip face
col *= 1. - .25 * smoothstep(CREST, CREST + .05, f) * smoothstep(-.2, .6, N(vec2(p.x * 2., p.y * .5), 40.).g);
// traces
float t1 = min(trace(p, 12.5, 2.5, 60., .1), trace(p, -13.5, 3., 80., .4));
t1 = min(t1, trace(p, -30., 5., 96., .7));
t1 = min(t1, trace(p, 33., 6., 120., .2));
float bare = smoothstep(.62, .25, w) * smoothstep(-.55, .1, N(p, 7.).g + .35);
float groove = smoothstep(1.2, .7, t1) * bare;
col = mix(col, vec3(.035, .022, .03), groove * .85);
float pulse = .45 + .55 * pow(.5 + .5 * sin(p.y * .1308997 - uT * 1.6 + floor(p.x * .1)), 6.);
col += vec3(1., .66, .27) * (smoothstep(.2, .08, t1) * 1.5 + exp(-t1 * 1.6) * .16) * bare * pulse;
`,
  });

  // Server monoliths: cabinet, recessed bays, plinth, shoulder conduits.
  const dark = "#4a3a3c", mid = "#6d5650";
  const bays = (z: number, w: number) => [0, 1, 2, 3, 4].map((i) => part(new THREE.PlaneGeometry(w, 1.35), "#1a1418", [0, 1.4 + i * 1.75, z + 0.08]));
  const rack = merge([
    part(box(3, 13, 1.7), dark, [0, 4, 0]),
    part(box(3.35, 0.5, 2.1), mid, [0, 10.55, 0]),
    part(box(3.35, 0.35, 2.05), mid, [0, 0.35, 0]),
    part(box(0.3, 13, 1.95), mid, [-1.45, 4, 0]),
    part(box(0.3, 13, 1.95), mid, [1.45, 4, 0]),
    ...bays(0.84, 2.4),
    part(box(0.9, 0.5, 0.9), dark, [-0.7, 10.9, 0]),
    part(cyl(0.12, 0.12, 2.6, 5), mid, [0.9, 11.6, 0]),
  ]);
  const count = o.low ? 22 : 40;
  const racks: Inst[] = flank(r, count, 120, 8.5, 14.5, 58, 0.4).map(({ x, z, side }, i) => {
    const k = 0.55 + r() * 0.55 + Math.min(1, Math.abs(x) / 60) * 0.5;
    const fallen = i % 7 === 3;
    return {
      p: [x, -23.5 - r() * 2, z],
      r: fallen ? [-1.15 - r() * 0.2, 0.5 * side, 0.2] : [(r() - 0.5) * 0.3, (r() - 0.5) * 0.9, (r() - 0.5) * 0.36],
      s: [k, Math.min(1.4, k * (0.75 + r() * 0.45)), k],
      i: [r(), k, fallen ? 0.3 : 1, 0],
    };
  });

  // Long evening shadows, painted straight on the sand before anything stands on it.
  const sh = new THREE.PlaneGeometry(1, 1, 1, 1);
  sh.rotateX(-Math.PI / 2);
  sh.translate(0, 0, 0.5);
  const ang = Math.atan2(0.62, 0.66);
  S.props(sh, racks.map((k) => {
    const s = k.s as number[];
    return { p: [k.p[0], -21.2, k.p[2]], r: [0, ang, 0], s: [3.6 * s[0], 1, (k.i![2] < 1 ? 9 : 19) * s[1]], i: k.i };
  }), {
    period: 120, order: -8, decal: true,
    f: `vec2 q = vec2(abs(L.x), L.z); a = .62 * smoothstep(1.9 * I.y, 1.25 * I.y, q.x) * (1. - smoothstep(6., 19. * I.y, q.y)); alb = vec3(.02); e = 0.; `,
    post: `col = vec3(.035, .018, .03);`,
  });

  S.props(rack, racks, {
    period: 120,
    f: /* glsl */ `
float up = L.y / I.y;
ao = smoothstep(-1., 7., up) * .75 + .25;
alb *= .75 + .5 * N(vec2(L.x + L.z, L.y) * 3. + I.x * 90., 20.).a * .5 + .1;
// sand drifted against the base
alb = mix(alb, vec3(.42, .26, .16), smoothstep(4.5, 1., up + N(L.xz * 4. + I.x * 50., 20.).r * 2.));
if (LN.z > .5 && alb.r < .06) {
  vec2 c = vec2(L.x / I.y * .85, up * 1.72);
  vec2 g = floor(c), q = abs(fract(c) - .5);
  float on = step(.42, h12(g + floor(I.x * 91.))) * (.35 + .65 * step(.3, fract(uT * (.12 + .3 * h12(g + 7.)) + h12(g + 3.))));
  float bar = smoothstep(.42, .36, q.x) * smoothstep(.2, .14, q.y);
  vec3 lc = mix(vec3(.95, .72, .36), vec3(.35, .8, .62), step(.72, h12(g * 1.7 + I.x)));
  emi += lc * bar * on * 1.5 * smoothstep(2., 4., up);
}`,
    post: `col = mix(col, vec3(.12, .07, .075), smoothstep(-14., -24., vW.y) * .35);`,
  });

  // One landmark per loop: a colossal ring, mostly swallowed.
  const seg = (a: number): THREE.BufferGeometry[] => {
    const R = 15, k = 1.5;
    return [
      part(box(3.3 * k, 2.6, 2.6), "#54423f", [Math.cos(a) * R, Math.sin(a) * R, 0], [0, 0, a + Math.PI / 2]),
      part(box(2.6 * k, 0.5, 3), "#7a6156", [Math.cos(a) * (R + 1.35), Math.sin(a) * (R + 1.35), 0], [0, 0, a + Math.PI / 2]),
      part(box(1.7 * k, 0.12, 0.5), "#e8b468", [Math.cos(a) * (R - 1.36), Math.sin(a) * (R - 1.36), 0], [0, 0, a + Math.PI / 2], 1, 0.5),
    ];
  };
  const ring = merge(Array.from({ length: 20 }, (_, i) => seg((i / 20) * Math.PI * 2)).flat());
  S.props(ring, [
    { p: [-15, -30, 40], r: [-0.95, 0.5, 0.1], s: 1, i: [0.3, 1, 1, 0] },
    { p: [19, -29, 165], r: [-1.05, -0.6, 0], s: 1.15, i: [0.7, 1, 1, 0] },
    { p: [-44, -28, 130], r: [-0.8, 0.5, 0.1], s: 1.5, i: [0.3, 1, 1, 0] },
    { p: [48, -28, 50], r: [-0.8, -0.4, 0.1], s: 1.4, i: [0.3, 1, 1, 0] },
  ], {
    period: 240,
    f: `alb *= .8 + .35 * N(L.xy * 2., 20.).r; alb = mix(alb, vec3(.42, .26, .16), smoothstep(-19., -23., vW.y)); e *= step(.45, h11(floor(atan(L.y, L.x) * 4.77) + I.x * 9.));`,
  });

  // Drifting dust.
  S.sheet({
    y: -6, order: 20,
    f: /* glsl */ `
vec2 q = p + vec2(uT * 2.2, -uT * .8);
float w = N(q, 5.).r * .6 + N(q * vec2(1., 1.) + N(p, 3.).rg * 9., 11.).g * .4;
a = smoothstep(.12, .95, w) * mix(.34, .13, column());
col = vec3(.52, .33, .23);`,
  });
  return S.world();
}
