import * as THREE from "three";
import { box, cyl, facet, flank, lid, merge, part, rng, rough, shed, Stage, type Inst, type Look, type WorldOpts } from "./common";

const look: Look = {
  light: { sun: "#f0ccff", sunI: 2.2, dir: [-6, 14, -7], sky: "#b48cf0", ground: "#2a0838", hemiI: 0.85 },
  fog: { color: "#07030f", near: 95, far: 420 },
  shade: { sun: "#d9b0f5", sunI: 1.7, dir: [-0.6, 0.55, -0.58], sky: "#6a48a8", skyI: 0.7, ground: "#5c1470", groundI: 0.4 },
  calm: 3.2,
};

const PIT_Z = -30;

export function core(o: WorldOpts) {
  const S = new Stage(look, o);
  const r = rng(91);

  // The bottom of everything: a slow maelstrom around the core.
  S.sheet({
    y: -120, opaque: true, order: -30, x: 190, z0: -190, z1: 60,
    f: /* glsl */ `
vec2 c = vW.xz - vec2(0., ${PIT_Z}. + 6.);
float R = length(c), A = atan(c.y, c.x);
float sw = A / TAU + log(R + 4.) * .55 - uT * .012;
float arms = N(vec2(sw * 480., R * .5), 4.).r + N(vec2(sw * 480., R * .9 - uT), 9.).g * .4;
float halo = exp(-R * R * .0016);
col = mix(vec3(.010, .003, .028), vec3(.075, .016, .13), smoothstep(-.4, .9, arms)) * (.7 + halo * 1.1);
col = plate(rot(uT * .012) * c * .6, col, .4); // turns with the maelstrom
col += vec3(.42, .10, .62) * exp(-R * .10) * .55;
col += vec3(.09, .02, .16) * smoothstep(.03, .0, abs(fract(R * .055 - uT * .02) - .5)) * halo;`,
  });

  // --- mega rings: a coaxial stack, alternate rings turning against each other ----------------
  const steel = "#4a4160", steelD = "#262036", brass = "#8a7aa0";
  const ringGeo = (R: number, w: number, h: number, teeth: number, gap: number) => {
    const parts: THREE.BufferGeometry[] = [];
    const seg = 48;
    for (let i = 0; i < seg; i++) {
      const a = ((i + 0.5) / seg) * Math.PI * 2;
      if ((i / seg) % (1 / gap) > (1 / gap) * 0.86) continue; // broken arcs, so rotation reads
      const len = ((Math.PI * 2 * R) / seg) * 1.04;
      const put = (g: THREE.BufferGeometry, c: string, rad: number, y: number, e = 0) => part(g, c, [Math.cos(a) * rad, y, Math.sin(a) * rad], [0, -a, 0], 1, e);
      parts.push(put(box(w, h, len), steel, R, 0));
      parts.push(put(box(w * 0.34, h * 0.5, len * 0.94), i % 3 ? steelD : brass, R + w * 0.1, h * 0.55));
      parts.push(put(box(0.16, 0.12, len * 0.96), "#a050ff", R - w * 0.36, h * 0.52, 0.34));
      if (i % Math.round(seg / teeth) === 0) {
        parts.push(put(box(w * 0.62, h * 1.7, len * 0.6), brass, R + w * 0.62, 0));
        parts.push(put(box(w * 0.5, h * 0.7, len * 0.4), steelD, R - w * 0.6, 0.1));
      }
    }
    return shed(merge(parts));
  };
  const rings: [number, number, number, number, number, number, number][] = [
    // y, radius, width, height, teeth, arcs, spin
    [-34, 26, 4.2, 2.2, 12, 3, 0.035],
    [-50, 20.5, 3.4, 2, 18, 4, -0.055],
    [-68, 17, 3.6, 2.4, 12, 2, 0.08],
    [-90, 13, 3, 2.4, 18, 3, -0.12],
  ];
  for (const [y, R, w, h, teeth, gap, spin] of rings) {
    S.props(ringGeo(R, w, h, teeth, gap), [{ p: [0, y, 0], i: [spin, y, 0, 0] }], {
      period: 480,
      v: /* glsl */ `
float an = uT * I.x + I.y; mat2 rr = rot(an);
org = vec3(sin(uScroll * TAU / 480. + I.y) * 1.5, I.y, ${PIT_Z}. + sin(uScroll * TAU / 240. + I.y * .3) * 2.);
vec3 lp = position; lp.xz = rr * lp.xz; nn.xz = rr * nn.xz; wp = lp + org;`,
      f: /* glsl */ `
alb *= .7 + .5 * step(.35, h12(floor(vec2(atan(L.z, L.x) * 40., length(L.xz) * 1.2))));
vec3 toCore = normalize(vec3(-L.x, -14., -L.z));
emi += vec3(.55, .13, .75) * max(dot(n, toCore), 0.) * .22;
e *= .55 + .45 * step(.3, fract(atan(L.z, L.x) * 1.91 + uT * .3 * sign(I.x)));
e *= mix(1., .5, column());`,
      post: "col = mix(col, vec3(.05, .014, .10), smoothstep(-28., -110., vW.y) * .55);",
    });
  }

  // Energy pillar: two nested additive shells, brightest far below.
  const beam = cyl(2.6, 5.5, 70, 18, true);
  S.props(beam, [{ p: [0, -84, 0], i: [0, 0, 0, 0] }, { p: [0, -84, 0], s: [0.42, 1, 0.42], i: [1, 0, 0, 0] }], {
    period: 480, add: true, order: -2,
    v: `org = vec3(0., -84., ${PIT_Z}.); wp = m * position + org;`,
    f: /* glsl */ `
float g = pow(abs(dot(n, V)), 2.2), y = L.y / 70. + .5;
float fl = .6 + .5 * N(vec2(atan(LN.z, LN.x) * 38.2, L.y * .5 - uT * 9.), 8.).r;
alb = vec3(0.); emi = mix(vec3(.34, .08, .60), vec3(.62, .30, .85), I.x) * g * fl * smoothstep(1., .25, y) * (.8 + .5 * I.x);`,
  });

  // --- machine walls: stepped cliffs of modules flying past on both sides ----------------------
  const CIRCUIT = /* glsl */ `
// Orthogonal traces on a unit grid: each cell picks a straight, a corner or a pad.
vec2 circuit(vec2 p, float seed){ // line, live
  vec2 g = floor(p), q = fract(p) - .5;
  float h = h12(g + seed), w = .07, d;
  if (h < .36) d = abs(q.x); else if (h < .6) d = abs(q.y);
  else if (h < .8) { d = min(max(abs(q.x), -q.y), max(abs(q.y), -q.x)); } else { d = min(abs(length(q) - .26), max(abs(q.x), -q.y + .26)); }
  float run = pow(.5 + .5 * sin((p.x + p.y) * .9 - uT * 2. + h12(floor(p / 5.) + seed) * TAU), 8.);
  return vec2(smoothstep(w, w * .5, d) * step(.25, h12(floor(p / 4.) + seed * 3.)), run);
}`;
  const mod = (kind: number) => {
    const p = [part(box(9.4, 16, 9.4), steelD, [0, -8, 0]), part(box(8.6, 0.5, 8.6), steel, [0, 0.2, 0])];
    if (kind === 0) p.push(part(box(3, 1.6, 6.4), steel, [-2, 1.1, 0]), part(box(2.2, 0.2, 5.6), "#120d1f", [-2, 1.95, 0]), ...[-2, 0, 2].map((z) => part(shed(cyl(0.75, 0.75, 1.5, 8)), brass, [2, 1, z])), ...[-2, 0, 2].map((z) => part(lid(0.45, 8), "#c04cff", [2, 1.78, z], [0, 0, 0], 1, 0.3)));
    if (kind === 1) p.push(part(cyl(3.3, 3.6, 1.4, 14), steel, [0, 0.9, 0]), part(lid(2.4, 14), "#100a1c", [0, 1.65, 0]), part(new THREE.TorusGeometry(2.7, 0.12, 3, 16), "#c04cff", [0, 1.62, 0], [Math.PI / 2, 0, 0], 1, 0.4), ...[0, 1, 2, 3, 4, 5].map((i) => part(box(2.1, 0.16, 0.42), brass, [Math.cos(i * 1.047) * 1.2, 1.76, Math.sin(i * 1.047) * 1.2], [0, -i * 1.047, 0.12])));
    if (kind === 2) p.push(...[-3, -1, 1, 3].map((x) => part(box(1, 2.4, 7.4), steel, [x, 1.3, 0])), ...[-3, -1, 1, 3].map((x) => part(box(0.18, 0.1, 6.6), "#8a48ff", [x, 2.52, 0], [0, 0, 0], 1, 0.34)), part(cyl(0.4, 0.4, 8.8, 5, true), brass, [0, 1.4, 3.9], [0, 0, Math.PI / 2]));
    return shed(merge(p));
  };
  const lots: Inst[][] = [[], [], []];
  for (let row = 0; row < 12; row++)
    for (const side of [-1, 1])
      for (let c = 0; c < 6; c++) {
        if (r() < (c === 0 ? 0.3 : 0.08)) continue;
        const x = side * (15.5 + c * 10 + (c === 0 ? r() * 2.5 - 2 : 0));
        const y = c === 0 ? -17 - r() * 6 : Math.min(-6, -18 + c * 3.4 + (r() - 0.5) * 7);
        lots[Math.floor(r() * 3)].push({ p: [x, y, row * 10 + 5], r: [0, side < 0 ? Math.PI : 0, 0], s: c === 0 ? 0.86 : 1, i: [r(), r(), 0, 0] });
      }
  lots.forEach((l, k) => S.props(mod(k), l, {
    period: 120, pars: CIRCUIT,
    f: /* glsl */ `
// module families: gunmetal, violet, bone
alb *= I.y < .55 ? vec3(1.) : I.y < .82 ? vec3(1.25, .85, 1.2) : vec3(1.9, 1.75, 1.45);
vec2 uv = abs(LN.y) > .5 ? L.xz : (abs(LN.x) > .5 ? L.zy : L.xy);
if (e < .01) {
  vec2 cc = circuit(uv * .7 + floor(I.xy * 40.), floor(I.x * 99.));
  vec2 pn = abs(fract(uv * .34 + I.x) - .5);
  alb *= .75 + .5 * h12(floor(uv * .34 + I.x) + I.y * 60.);
  alb *= 1. - .6 * smoothstep(.47, .49, max(pn.x, pn.y));
  float top = abs(LN.y) > .5 ? .6 : 1.;
  emi += (vec3(.07, .025, .15) + vec3(.62, .18, .95) * cc.y * 1.1) * cc.x * top * mix(1., .35, column());
}
ao = .4 + .6 * smoothstep(-12., 0., L.y);
e *= .6 + .4 * sin(uT * 1.1 + I.y * 30.);`,
    post: "col = mix(col, vec3(.025, .006, .05), smoothstep(-14., -32., vW.y) * .8);",
  }));

  // Gantries bridging the abyss: dark trusses that give the centre its sense of speed.
  const truss: THREE.BufferGeometry[] = [part(box(44, 0.7, 0.5), steelD, [0, 0, -1.3]), part(box(44, 0.7, 0.5), steelD, [0, 0, 1.3]), part(cyl(0.34, 0.34, 44, 5, true), "#4a3d68", [0, -0.5, 0], [0, 0, Math.PI / 2])];
  for (let i = -9; i <= 9; i++) truss.push(part(box(0.24, 0.3, 3.4), steel, [i * 2.4, 0.1, 0], [0, i % 2 ? 0.7 : -0.7, 0]));
  S.props(shed(merge(truss)), [{ p: [0, -23, 18], r: [0, 0.09, 0], i: [0, 0, 0, 0] }, { p: [0, -27, 66], r: [0, -0.16, 0], i: [0, 0, 0, 0] }, { p: [0, -21.5, 98], r: [0, 0.03, 0], i: [0, 0, 0, 0] }], {
    period: 120, f: "alb *= .8; emi += vec3(.10, .03, .16) * pow(1. - abs(dot(n, V)), 3.);", post: "col = mix(col, vec3(.02, .006, .04), .25);",
  });

  // Debris: torn plating tumbling slowly.
  const shard = merge([part(facet(rough(new THREE.BoxGeometry(1.7, 0.5, 1.2), 0.35, 4)), "#51456e"), part(box(0.9, 0.12, 0.14), "#a85cff", [0, 0.3, 0.1], [0, 0.3, 0], 1, 0.3), part(box(0.3, 0.3, 1.8), "#2a2440", [0.5, 0, 0.3], [0.2, 0.5, 0])]);
  S.props(shard, flank(r, o.low ? 26 : 60, 120, 6.5, 13, 44, 0.5).map(({ x, z }) => ({ p: [x, -9 - r() * 20, z], s: 0.4 + r() * r() * 1.5, i: [r(), r() - 0.5, r() - 0.5, 0] })), {
    period: 120,
    v: `mat2 ra = rot(uT * I.y * .9 + I.x * 20.), rb = rot(uT * I.z * .9 + I.x * 9.);
vec3 lp = position; lp.xy = ra * lp.xy; lp.yz = rb * lp.yz; nn = normal; nn.xy = ra * nn.xy; nn.yz = rb * nn.yz;
wp = org + lp * length(m[0]); wp.y += sin(uT * .3 + I.x * 30.);`,
    f: "alb *= .8 + .4 * N(L.xz * 8., 60.).a; emi += vec3(.20, .06, .32) * pow(1. - abs(dot(n, V)), 3.);",
  });

  // Charged haze.
  S.sheet({
    y: -8, order: 20,
    f: /* glsl */ `
float w = N(p + vec2(uT * 1.1, 0.), 4.).r * .6 + N(p + N(p, 3.).rg * 9. - vec2(uT, 0.), 10.).g * .45;
a = smoothstep(.1, 1., w) * mix(.30, .10, column()); col = mix(vec3(.10, .03, .20), vec3(.26, .07, .34), sat(w));`,
  });
  return S.world();
}
