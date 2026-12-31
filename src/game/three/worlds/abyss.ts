import * as THREE from "three";
import { cyl, facet, flank, lid, merge, part, rng, rough, shed, Stage, type Inst, type Look, type WorldOpts } from "./common";

const look: Look = {
  light: { sun: "#c8f4ff", sunI: 2.3, dir: [-4, 16, -6], sky: "#6fc6d8", ground: "#062030", hemiI: 0.9 },
  fog: { color: "#02161f", near: 80, far: 150 },
  shade: { sun: "#8fe6ee", sunI: 1.0, dir: [-0.62, 0.62, -0.48], sky: "#1d6f8c", skyI: 0.3, ground: "#04202c", groundI: 0.5 },
  calm: 3,
};

// A canyon winds under the play column; its shelves carry the reef and the cables.
const H = /* glsl */ `
float axis(float z){ return sin(z * TAU / 160.) * 3.2 + sin(z * TAU / 96. + 1.7) * 1.8; }
float rift(vec2 p){ return abs(p.x - axis(p.y)) - 5.2 - N(p, 6.).r * 2.6; }
float H(vec2 p){
  float d = rift(p);
  float shelf = smoothstep(-3.5, 1.2, d) * 7.5 + smoothstep(3.5, 6.5, d + N(p, 7.).g * 2.5) * 2.4;
  return shelf + N(p, 4.).g * 1.6 + smoothstep(18., 50., abs(p.x)) * 3.5;
}
`;

// Caustics as the ridges between two drifting noise fields. Cheap, and never repeats visibly.
const CAUSTIC = /* glsl */ `
float caustic(vec2 p){
  float a = N(p + vec2(uT * .9, uT * .5), 14.).r, b = N(p.yx * vec2(1., -1.) + vec2(uT * .7, -uT * .6), 14.).g;
  float c = 1. - abs(a - b) * 2.4;
  c = max(c, 0.);
  return c * c * (.35 + .65 * c * c * c); // soft web, hot filaments
}`;

export function abyss(o: WorldOpts) {
  const S = new Stage(look, o);
  const r = rng(21);

  S.terrain({
    y: -31, h: H, eps: 0.9, pars: CAUSTIC,
    f: /* glsl */ `
float d = rift(p), deep = smoothstep(1., -4., d);
vec4 f1 = N(p, 40.);
float rip = sin((p.y * .8 + p.x * .6) * 3.403392 + N(p, 14.).r * 10.) * smoothstep(.8, .97, n.y);
n = normalize(n + vec3(f1.r, 0., f1.g) * .16 * (1. - .5 * deep) + vec3(.05, 0., .06) * rip);
vec3 sand = mix(vec3(.10, .19, .21), vec3(.27, .38, .34), sat(.5 + N(p, 9.).a * .6));
vec3 rock = mix(vec3(.035, .10, .125), vec3(.10, .19, .20), sat(.5 + f1.b * .5 - .2));
vec3 alb = mix(rock, sand, smoothstep(.82, .95, n.y));
// algae mats hugging the shelf edge
alb = mix(alb, vec3(.16, .13, .25), smoothstep(.2, .7, N(p, 11.).g) * smoothstep(9., 2., abs(d - 3.)) * .7);
alb = plate(p, alb, .4);
col = lit(alb, n, 1., .5 + .5 * smoothstep(-.5, 3., d));
float ca = caustic(p + hgt * .4) * (1. - deep) * smoothstep(.75, .95, n.y);
col += alb * vec3(.55, 1., .95) * ca * mix(.7, .5, column());
// water swallows the canyon floor
col *= mix(vec3(1.), vec3(.32, .62, .8), smoothstep(-20., -27., vW.y));
col = mix(col, vec3(.002, .016, .030), smoothstep(-24.5, -30.5, vW.y) * .93);
// open water between the reefs falls away into the dark
col *= mix(.55, 1.15, smoothstep(-.35, .6, N(p, 3.).r + smoothstep(7., 12., abs(p.x)) * .35));
// faint bioluminescent seams at the bottom
float seam = smoothstep(.10, .0, abs(N(p, 8.).r + N(p, 21.).g * .25)) * deep;
col += vec3(.02, .24, .30) * seam * (.5 + .25 * sin(uT * .5 + p.y * .1047198));
`,
  });

  // Armoured cables. A straight tube, bent along a looping path in the vertex shader.
  const long = 100, segs = 125;
  const cable = new THREE.CylinderGeometry(1, 1, long, 8, segs, true);
  cable.rotateX(Math.PI / 2);
  cable.translate(0, 0, 18 - long / 2);
  const paths: Inst[] = [
    // i: phase, radius, wander, flow direction
    { p: [-9.6, -20.6, 0], i: [0.4, 1.45, 2.2, 1] },
    { p: [-13, -21, 0], i: [2.2, 0.8, 2.4, -1] },
    { p: [11, -20, 0], i: [3.6, 1.8, 2.4, -1] },
    { p: [27, -17, 0], i: [1.1, 1.5, 4, 1] },
    { p: [-30, -17.5, 0], i: [5.2, 2.1, 4, 1] },
    { p: [47, -15, 0], i: [2.9, 2.4, 5, -1] },
    { p: [-52, -15, 0], i: [4.1, 1.6, 5, 1] },
  ];
  S.props(cable, paths, {
    period: 480,
    vpars: `float bend(float z, vec4 I){ return sin(z * TAU / 160. + I.x) * I.z + sin(z * TAU / 60. + I.x * 2.3) * I.z * .28; }`,
    v: /* glsl */ `
float zz = position.z + mod(uScroll, ${(long / segs).toFixed(3)}), u = zz - uScroll;
float rb = I.y * (1. + .16 * smoothstep(.36, .40, abs(fract(u / 15.) - .5)));
// segments ride with the scroll, so clamps don't shimmer on the coarse mesh
vec2 c = vec2(org.x + bend(u, I), org.y + sin(u * TAU / 80. + I.x) * .8);
wp = vec3(c.x + position.x * rb, c.y + position.y * rb, zz);
nn = normalize(vec3(position.x, position.y, -position.x * (bend(u + .5, I) - bend(u - .5, I))));
`,
    pars: CAUSTIC,
    f: /* glsl */ `
float u = vW.z - uScroll, ring = abs(fract(u * .8) - .5);
float ang = atan(LN.y, LN.x);
float clampB = smoothstep(.36, .38, abs(fract(u / 15.) - .5));
// armour lay: helical strands between clamps
float strand = abs(fract(ang * 1.9099 + u * .225) - .5) * 2.;
n = normalize(n + vec3(0., 0., 1.) * (fract(u * .8) - .5) * .7 * (1. - clampB));
alb = mix(vec3(.018, .028, .036), vec3(.075, .105, .115), smoothstep(.05, .5, strand)) * (1. - .75 * smoothstep(.40, .5, ring));
alb = mix(alb, mix(vec3(.36, .30, .13), vec3(.05, .06, .065), step(.5, fract(ang * 1.2732 + u * .25))), clampB);
alb = mix(alb, vec3(.14, .20, .17), smoothstep(.3, .9, N(vec2(vW.x, u) + ang, 24.).a) * .5);
ao = .35 + .65 * smoothstep(-.7, .7, LN.y);
emi += alb * caustic(vec2(vW.x, u)) * vec3(.5, 1., .95) * max(n.y, 0.) * .8;
emi += vec3(.02, .10, .12) * pow(1. - abs(dot(n, V)), 3.) * 1.5;
// light travelling down a slot along the top
float slot = smoothstep(.13, .07, abs(ang - 1.5708)) * (1. - clampB);
float run = fract(u / 48. - I.w * uT * .16 + I.x);
float head = I.w > 0. ? run : 1. - run;
float pulse = pow(head, 9.) ;
emi += vec3(.18, .95, .85) * slot * (.12 + 2.6 * pulse) + vec3(.03, .30, .28) * pulse * max(n.y, 0.) * 2.;
`,
  });

  // Hydrothermal chimneys: knobbly stacks with a pale lip.
  const stack = (x: number, z: number, h: number, w: number) => {
    const g = rough(new THREE.CylinderGeometry(w * 0.55, w, h, 7, 3, true), 0.38 * w, h);
    return [part(facet(g), "#2b4247", [x, h / 2, z], [0.06, h, 0.05]), part(lid(w * 0.42, 7), "#bff5dc", [x, h - 0.25, z], [0, 0, 0], 1, 0.28), part(rough(new THREE.TorusGeometry(w * 0.55, w * 0.16, 4, 7), 0.1), "#6d8f86", [x, h, z], [Math.PI / 2, 0, 0])];
  };
  const vent = merge([...stack(0, 0, 9, 1.4), ...stack(2, 0.8, 6.2, 1.05), ...stack(-1.7, 1.2, 4.6, 0.95), ...stack(0.4, 2, 3, 0.8)]);
  const seat = `wp.y += ${"H(vec2(org.x, org.z - uScroll))"} - 31.;`;
  S.props(vent, flank(r, o.low ? 9 : 16, 120, 9.5, 14, 60, 0.4).map(({ x, z }) => ({ p: [x, -0.5, z], r: [0, r() * 6, 0], s: 0.8 + r() * 0.7, i: [r(), 0, 0, 0] })), {
    period: 120, vpars: H, v: seat,
    f: `ao = smoothstep(-1., 8., L.y) * .8 + .2; alb *= .8 + .5 * N(L.xy * 5. + L.z, 30.).a; e *= .7 + .3 * sin(uT * .8 + I.x * 40.);`,
    post: `col += vec3(.03, .16, .14) * smoothstep(3., 9., L.y) * .5;`,
  });

  // Coral: branching candelabras and table corals, swaying.
  const branch: THREE.BufferGeometry[] = [];
  const grow = (p: THREE.Vector3, d: THREE.Vector3, len: number, w: number, depth: number) => {
    const q = p.clone().addScaledVector(d, len);
    const g = new THREE.CylinderGeometry(w * 0.7, w, len, 5 - (2 - depth), 1, true);
    const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d);
    const e = new THREE.Euler().setFromQuaternion(quat);
    const mid = p.clone().add(q).multiplyScalar(0.5);
    branch.push(part(g, depth === 0 ? "#e6a6c8" : "#7a4f8c", [mid.x, mid.y, mid.z], [e.x, e.y, e.z]));
    if (depth === 0) return;
    const n = depth === 2 ? 4 : 3;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + r();
      grow(q, d.clone().add(new THREE.Vector3(Math.cos(a) * 0.75, 0.15, Math.sin(a) * 0.75)).normalize(), len * 0.8, w * 0.66, depth - 1);
    }
  };
  grow(new THREE.Vector3(), new THREE.Vector3(0, 1, 0), 1.6, 0.34, 2);
  const domes = [0, 1, 2].map((i) => {
    const s = 0.95 - i * 0.24;
    return part(facet(rough(new THREE.IcosahedronGeometry(1, 1), 0.13, i)), ["#5d4478", "#8a5a86", "#4d7a72"][i], [1.9 + (i % 2) * 1.1, 0.25, 0.5 - i * 0.95], [0, i, 0], [s, s * 0.62, s]);
  });
  const coral = shed(merge([...branch, ...domes]));
  S.props(coral, flank(r, o.low ? 26 : 60, 120, 8, 14, 62, 0.42).map(({ x, z }) => ({ p: [x, 0, z], r: [0, r() * 6, 0], s: 0.7 + r() * 0.9, i: [r(), r(), 0, 0] })), {
    period: 120, vpars: H,
    v: `${seat} wp.x += sin(uT * .9 + org.x + org.z * 0. + I.x * 6.) * .06 * position.y;`,
    f: `alb = mix(alb, alb.brg * vec3(.7, 1.05, 1.), step(.7, I.y)); ao = smoothstep(-.3, 3., L.y) * .8 + .2; emi += alb * vec3(.12, .10, .16) * ao;`,
  });

  // Leviathans cruising in mid-water: near-black, just a sheen of light on the back.
  const N1 = 16, N2 = 8;
  const body = new THREE.PlaneGeometry(1, 1, N2, N1);
  const pos = body.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const u = 1 - (pos.getY(i) + 0.5); // 0 nose .. 1 tail
    const a = (pos.getX(i) + 0.5) * Math.PI * 2;
    const girth = Math.pow(Math.sin(Math.PI * Math.pow(Math.min(1, u * 0.96 + 0.02), 0.62)), 0.8);
    pos.setXYZ(i, Math.cos(a) * girth * 1.75, Math.sin(a) * girth * 1.45, -7 + u * 14);
  }
  body.computeVertexNormals();
  const flat = (pts: [number, number][], y: number) => {
    const g = new THREE.ExtrudeGeometry(new THREE.Shape(pts.map(([x, z]) => new THREE.Vector2(x, -z))), { depth: 0.16, bevelEnabled: false });
    g.rotateX(-Math.PI / 2);
    g.translate(0, y, 0);
    return g;
  };
  const whale = merge([
    part(body, "#091920"),
    part(flat([[0, 6], [1.4, 6.6], [3.2, 8.3], [2.5, 8.4], [0, 7.7], [-2.5, 8.4], [-3.2, 8.3], [-1.4, 6.6]], 0), "#0f242d"),
    part(flat([[1.3, -3], [4.6, -0.2], [4.9, 1], [3.6, 0.5], [1.2, -1]], -0.5), "#0f242d"),
    part(flat([[-1.3, -3], [-1.2, -1], [-3.6, 0.5], [-4.9, 1], [-4.6, -0.2]], -0.5), "#0f242d"),
  ]);
  S.props(whale, [
    { p: [3, -19, 30], r: [0, 0.35, 0], s: 1.05, i: [0.1, 1, 0, 0] },
    { p: [-24, -9.5, 90], r: [0, -0.5, 0], s: 1.5, i: [0.5, 1, 0, 0] },
    { p: [-4, -21, 175], r: [0, -0.4, 0], s: 0.85, i: [0.3, 1, 0, 0] },
    { p: [26, -10, 150], r: [0, 0.6, 0], s: 1.7, i: [0.8, 1, 0, 0] },
    { p: [1, -20, 205], r: [0, 0.2, 0], s: 0.6, i: [0.9, 1, 0, 0] },
  ], {
    period: 240, double: true, pars: CAUSTIC,
    v: /* glsl */ `
float ph = uT * .9 + I.x * 20.;
pos.y += sin(ph - position.z * .3) * .055 * (position.z + 7.);
if (abs(position.x) > 1.8 && position.z < 2.) pos.y += sin(ph * .8) * (abs(position.x) - 1.8) * .3;
wp = m * pos + org;
wp.x += sin(uT * .13 + I.x * 9.) * 3.;`,
    f: /* glsl */ `
ao = .6;
alb *= .75 + .5 * smoothstep(.0, .5, N(vec2(L.x, L.z) * 2., 30.).r);
alb = mix(alb, vec3(.30, .44, .44), smoothstep(.1, -.6, LN.y) * .5);
emi += vec3(.10, .26, .28) * caustic(vW.xz) * max(n.y, 0.) * .3 + vec3(.02, .10, .13) * pow(1. - abs(dot(n, V)), 2.);`,
  });

  // Bubble columns off the vents: big, soft, only out at the sides.
  const bub = new THREE.IcosahedronGeometry(1, 0);
  bub.setAttribute("normal", bub.attributes.position.clone()); // smooth, or the fresnel rim breaks up
  const cols = flank(r, 10, 120, 10, 14, 55, 0.4);
  S.props(bub, Array.from({ length: o.low ? 40 : 90 }, (_, i) => {
    const c = cols[i % cols.length];
    return { p: [c.x + (r() - 0.5) * 2, 0, c.z + (r() - 0.5) * 2] as [number, number, number], s: 0.12 + r() * 0.24, i: [r(), r(), 0, 0] as [number, number, number, number] };
  }), {
    period: 120, add: true, order: 12,
    v: `float up = fract(uT * .05 * (1. + I.y) + I.x); wp.y += mix(-22., -5., up); wp.x += sin(up * 30. + I.y * 9.) * .5; `,
    f: `float fr = pow(1. - abs(dot(n, V)), 2.); alb = vec3(0.); emi = vec3(.35, .8, .8) * (fr * .55 + .04) * smoothstep(-22., -17., vW.y) * smoothstep(-5., -9., vW.y) * (1. - column() * .8);`,
  });

  // Slanting shafts of surface light and marine haze.
  S.sheet({
    y: -5, order: 20, add: true,
    f: /* glsl */ `
vec2 q = vec2(p.x + p.y * .5, p.y * .06 - p.x * .02);
float s = N(vec2(vW.x + vW.z * .55 + uT * .5, 40. + uT * .25), 9.).r * .6 + N(vec2(vW.x + vW.z * .55 - uT * .35, 90.), 22.).g * .4;
float m = .55 + .45 * N(p, 3.).a;
col = vec3(.10, .34, .36) * smoothstep(.05, .9, s) * m * smoothstep(24., -36., vW.z) * mix(1., .35, column()) * .8;
a = 1.;`,
  });
  return S.world();
}
