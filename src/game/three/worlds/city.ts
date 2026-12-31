import * as THREE from "three";
import { box, cyl, merge, part, rng, Stage, type Inst, type Look, type WorldOpts } from "./common";

const look: Look = {
  light: { sun: "#cdbcff", sunI: 2.1, dir: [-8, 14, 4], sky: "#8a7ae0", ground: "#3a1048", hemiI: 0.9 },
  fog: { color: "#0d0820", near: 86, far: 175 },
  shade: { sun: "#a8a0e0", sunI: 0.8, dir: [-0.6, 0.7, 0.38], sky: "#5a5490", skyI: 0.42, ground: "#5a1f78", groundI: 0.5 },
  calm: 3.2,
};

const ROW = 16; // block pitch along the street
const PERIOD = 96;
const STREET = -36;

/** Neon sign atlas, 4 x 2. Drawn once with the system font. */
function signs() {
  const c = document.createElement("canvas");
  c.width = 1024;
  c.height = 256;
  const g = c.getContext("2d")!;
  g.fillStyle = "#000";
  g.fillRect(0, 0, 1024, 256);
  g.textAlign = "center";
  g.textBaseline = "middle";
  ["연산시장", "VS.AI", "데이터", "잔여전력", "코어", "24H", "신경망", "7F GPU"].forEach((s, i) => {
    const x = (i % 4) * 256, y = i > 3 ? 128 : 0;
    g.save();
    g.beginPath();
    g.rect(x + 4, y + 4, 248, 120);
    g.clip();
    g.strokeStyle = g.fillStyle = "#fff";
    g.lineWidth = 5;
    g.strokeRect(x + 12, y + 12, 232, 104);
    g.font = "900 62px 'Pretendard', 'Noto Sans KR', 'Apple SD Gothic Neo', sans-serif";
    g.fillText(s, x + 128, y + 68, 206);
    g.restore();
  });
  const t = new THREE.CanvasTexture(c);
  t.anisotropy = 4;
  return t;
}

export function city(o: WorldOpts) {
  const S = new Stage(look, o);
  const r = rng(5);

  // Streets: a wide dark avenue under the play column, traffic everywhere else.
  S.sheet({
    y: STREET, opaque: true, order: -10, x: 100, z0: -80,
    pars: /* glsl */ `
// Headlights on one side, tail lights on the other. s along the lane, d across it.
vec3 lanes(float s, float d, float seed){
  float w = 1.05, i = floor(d / w), f = abs(fract(d / w) - .5);
  float dir = d > 0. ? 1. : -1.;
  float q = s * (44. / 480.) + dir * uT * (.10 + .05 * h11(i + seed)) + h11(i * 3.1 + seed);
  float k = mod(floor(q), 44.), on = step(.38, h11(k * 7.3 + i * 1.9 + seed)), u = fract(q);
  float body = smoothstep(.12, .3, u) * smoothstep(.92, .7, u) * smoothstep(.22, .04, f) * smoothstep(.0, .6, u) * on;
  vec3 c = dir > 0. ? vec3(.62, .52, 1.) : vec3(.85, .14, .72);
  return c * body * step(abs(i + .5), 2.6);
}`,
    f: /* glsl */ `
vec3 base = vec3(.026, .020, .055);
base *= .8 + .5 * N(p, 30.).a;
base = plate(p, base, .45);
float cz = mod(p.y + ${ROW / 2}., ${ROW}.) - ${ROW / 2}.;
float ax = abs(p.x);
// avenue centre lines: 0, then every 14
float col14 = ax < 9. ? p.x : mod(ax - 9.5 + 7., 14.) - 7.;
float main = smoothstep(4.4, 4., abs(p.x)), side = ax < 9. ? 0. : smoothstep(3., 2.7, abs(col14)), cross_ = smoothstep(3., 2.7, abs(cz));
float road = max(main, max(side, cross_));
col = mix(base * 1.5, base * .7, road);
// kerb light: neon spill along every street edge
float edge = exp(-abs(abs(col14) - (ax < 9. ? 4.4 : 3.)) * 1.7) + exp(-abs(abs(cz) - 3.) * 1.7) * .7;
vec3 hue = mix(vec3(.30, .10, .85), vec3(.62, .09, .62), sat(.5 + N(p, 5.).r));
col += hue * edge * mix(.26, .15, column());
vec3 tr = lanes(p.y, p.x, 2.) * main * .13;
tr = max(tr, lanes(p.y + ax * 3., col14, floor((ax + 2.) / 14.) + 5.) * side);
tr = max(tr, lanes(p.x, cz, mod(floor((p.y + ${ROW / 2}.) / ${ROW}.), ${480 / ROW}.)) * cross_ * (1. - main) );
col += tr * .8;
// dashes
col += vec3(.22, .18, .42) * smoothstep(.16, .08, abs(abs(p.x) - 4.05)) * .5;
`,
  });

  // --- towers -------------------------------------------------------------------------------
  const roof = "#37334f", wall = "#17122e", trim = "#7a6fb0";
  const ac = (x: number, y: number, z: number, s = 1) => [part(box(1.1 * s, 0.6 * s, 0.8 * s), "#57527a", [x, y + 0.3 * s, z]), part(cyl(0.28 * s, 0.28 * s, 0.12, 8), "#0c0a18", [x, y + 0.64 * s, z])];
  const rim = (w: number, d: number, y: number, c = trim) => [
    part(box(w, 0.34, 0.18), c, [0, y, d / 2 - 0.09]), part(box(w, 0.34, 0.18), c, [0, y, -d / 2 + 0.09]),
    part(box(0.18, 0.34, d), c, [w / 2 - 0.09, y, 0]), part(box(0.18, 0.34, d), c, [-w / 2 + 0.09, y, 0]),
  ];
  const strip = (w: number, d: number, y: number, c: string, e = 0.42) => [
    part(box(w + 0.1, 0.16, 0.08), c, [0, y, d / 2 + 0.02], [0, 0, 0], 1, e), part(box(0.08, 0.16, d + 0.1), c, [w / 2 + 0.02, y, 0], [0, 0, 0], 1, e), part(box(0.08, 0.16, d + 0.1), c, [-w / 2 - 0.02, y, 0], [0, 0, 0], 1, e),
  ];
  // y = 0 is the roof line; the shaft drops away below, so towers of any height share a geometry.
  const D = 30;
  const shaft = (w: number, d: number, top: number, x = 0, z = 0) => [part(box(w, D, d), wall, [x, top - D / 2, z]), part(box(w - 0.3, 0.1, d - 0.3), roof, [x, top, z])];
  const variants: THREE.BufferGeometry[] = [
    // slab with a plant deck
    merge([...shaft(7, 8, 0), ...rim(7, 8, 0.1), ...strip(7, 8, -0.8, "#b060ff"), ...ac(-1.9, 0, -2.2), ...ac(-1.9, 0, -0.8), ...ac(-1.9, 0, 0.6), part(box(2.6, 1.6, 3), wall, [1.4, 0.8, -1.4]), part(box(2.2, 0.1, 2.6), roof, [1.4, 1.62, -1.4]), part(cyl(1.5, 1.5, 0.12, 20), "#4d4774", [1, 0.08, 2.1]), part(new THREE.RingGeometry(1.1, 1.3, 20), "#c9b8ff", [1, 0.17, 2.1], [-Math.PI / 2, 0, 0], 1, 0.12)]),
    // stepped spire
    merge([...shaft(7.4, 8.4, -7), ...rim(7.4, 8.4, -6.9), ...shaft(5.4, 6.2, -2.6), ...rim(5.4, 6.2, -2.5), ...strip(5.4, 6.2, -3.3, "#ff4fb8"), ...shaft(3.4, 3.8, 1), ...rim(3.4, 3.8, 1.1), ...strip(3.4, 3.8, 0.4, "#b060ff"), part(cyl(0.12, 0.3, 3.6, 6), trim, [0, 2.8, 0]), part(box(0.7, 0.4, 0.7), "#6f5cc8", [0, 1.4, 0]), ...ac(-2.6, -7, 3.4, 0.8), ...ac(2.4, -7, 3.4, 0.8)]),
    // round tower with a halo deck
    merge([part(cyl(3.5, 3.5, D, 20), wall, [0, -D / 2, 0]), part(cyl(3.3, 3.3, 0.1, 20), roof, [0, 0, 0]), part(new THREE.TorusGeometry(3.5, 0.16, 5, 28), trim, [0, 0.08, 0], [Math.PI / 2, 0, 0]), part(new THREE.TorusGeometry(4.3, 0.2, 5, 28), "#8a5cff", [0, -2.4, 0], [Math.PI / 2, 0, 0], 1, 0.35), part(cyl(1.5, 1.9, 1.4, 12), wall, [0, 0.7, 0]), part(cyl(1.3, 1.3, 0.1, 12), "#4a4470", [0, 1.42, 0]), part(new THREE.RingGeometry(2.3, 2.5, 24), "#9a86ff", [0, 0.1, 0], [-Math.PI / 2, 0, 0], 1, 0.16)]),
    // twin blades joined by a bridge
    merge([...shaft(2.9, 8, 0.6, -2.1), ...shaft(2.9, 8, -1.8, 2.1), part(box(2, 0.8, 2), trim, [0, -4, 0.8]), ...ac(-2.1, 0.6, -2), ...ac(2.1, -1.8, 1.8), part(box(0.14, 0.2, 7.6), "#ff5cc0", [-0.72, 0.66, 0], [0, 0, 0], 1, 0.4), part(box(0.14, 0.2, 7.6), "#9a6cff", [3.5, -1.74, 0], [0, 0, 0], 1, 0.4), part(cyl(0.08, 0.14, 3.4, 5), trim, [-2.1, 2.2, 2.6])]),
  ];
  const lots: Inst[][] = [[], [], [], []];
  const boards: Inst[] = [];
  for (let row = 0; row < PERIOD / ROW; row++)
    for (let c = 0; c < 6; c++)
      for (const side of [-1, 1]) {
        const x = side * (9.5 + c * 14);
        const v = Math.floor(r() * 4);
        // skyline climbs away from the play column
        const top = c === 0 ? -23 + r() * 5.5 : Math.min(-8, -20 + c * 3 + r() * 9);
        const k = 0.94 + r() * 0.12;
        const z = row * ROW + ROW / 2;
        lots[v].push({ p: [x, top, z], r: [0, (r() > 0.5 ? Math.PI : 0), 0], s: [k * 1.12, 1, k * 1.1], i: [r(), r(), 0, 0] });
        if (v !== 1 && r() < 0.55) boards.push({ p: [x, top + 1.5, z + 3.2], r: [-0.6, 0, 0], s: [5.4, 2.7, 1], i: [Math.floor(r() * 8), r(), 0, 0] });
      }
  const surf = /* glsl */ `
float wallf = step(abs(LN.y), .5) * (1. - step(.001, e)) * step(vC.r, .012) * step(L.y, 1.2);
if (wallf > .5) {
  float u = abs(LN.z) > abs(LN.x) ? L.x : L.z;
  if (abs(abs(LN.x) - abs(LN.z)) < .92) u = atan(L.z, L.x) * 3.5;
  vec2 c = vec2(u / .62, L.y / 1.05);
  vec2 g = floor(c), q = fract(c) - .5;
  float rnd = h12(g + floor(I.xy * 90.));
  float band = step(.62, h12(vec2(g.y, floor(I.x * 77.)))); // whole floors stay lit
  float on = step(mix(.88, .5, band), rnd);
  float win = smoothstep(.40, .33, abs(q.x)) * smoothstep(.30, .23, abs(q.y));
  vec3 wc = mix(vec3(.62, .46, 1.), vec3(1., .62, .86), step(.6, h12(g.yx + I.x * 31.)));
  wc = mix(wc, vec3(1., .80, .55), step(.93, rnd));
  emi += wc * win * on * (.2 + .8 * h12(g + 5.)) * mix(.8, .5, column());
  emi += vec3(.05, .035, .12) * win * (1. - on);
}
if (LN.y > .5 && e < .01) {
  // roof plates, worn tone, a pool of light from the signage below the parapet
  vec2 rp = L.xz * .62 + I.x * 7., rf = abs(fract(rp) - .5);
  alb *= .72 + .42 * h12(floor(rp) + I.x * 40.);
  alb *= 1. - .45 * smoothstep(.45, .49, max(rf.x, rf.y));
  alb *= .8 + .4 * N(L.xz * 3. + I.xy * 90., 20.).r;
  emi += mix(vec3(.05, .02, .12), vec3(.12, .025, .09), I.y) * smoothstep(1.5, 4.5, length(L.xz)) * .8;
}
`;
  const haze = /* glsl */ `
float dpt = smoothstep(-8., -36., vW.y);
vec3 glowc = mix(vec3(.065, .030, .20), vec3(.17, .028, .20), sat(.5 + N(vW.xz - vec2(0., uScroll), 5.).r));
col = mix(col, glowc, dpt * dpt * .8);`;
  variants.forEach((g, i) => S.props(g, lots[i], { period: PERIOD, f: surf, post: haze }));

  // Rooftop signs, tipped up toward the camera.
  const quad = new THREE.PlaneGeometry(1, 1);
  const atlas = S.own(signs());
  S.props(quad, boards, {
    period: PERIOD, double: true, u: { uAtlas: { value: atlas } },
    pars: "uniform sampler2D uAtlas;",
    f: /* glsl */ `
vec2 uv = vec2(L.x / 5.4 + .5, L.y / 2.7 + .5);
vec2 cell = vec2(mod(I.x, 4.), I.x < 4. ? 1. : 0.);
float t = texture2D(uAtlas, (cell + uv) * vec2(.25, .5)).r;
vec3 c = I.y < .4 ? vec3(1., .22, .70) : I.y < .75 ? vec3(.55, .32, 1.) : vec3(.95, .80, 1.);
float fl = .85 + .15 * sin(uT * 1.7 + I.y * 40.);
alb = vec3(.012, .008, .03); emi = c * (t * 1.35 + .05) * fl;`,
  });

  // Elevated ring road sweeping over the blocks.
  const road = new THREE.PlaneGeometry(200, 5, 100, 1);
  road.rotateX(-Math.PI / 2);
  S.props(road, [{ p: [0, -25.5, 24], i: [0, 0, 0, 0] }, { p: [0, -27.5, 76], i: [2.4, 1, 0, 0] }], {
    period: PERIOD, double: true,
    v: `wp.z += sin(wp.x * .055 + I.x) * 5. + sin(wp.x * .021 + I.x) * 4.; `,
    f: /* glsl */ `
float d = L.z; alb = vec3(.05, .046, .09);
float rail = smoothstep(2.05, 2.2, abs(d)) * smoothstep(2.5, 2.35, abs(d));
float lane = floor(d / 1.1), dir = d > 0. ? 1. : -1.;
float q = L.x * .07 - dir * uT * (.16 + .05 * h11(lane + I.x)) + h11(lane * 5. + I.x), u = fract(q);
float car = step(.4, h11(floor(q) * 3.7 + lane)) * smoothstep(.1, .35, u) * smoothstep(.95, .75, u) * smoothstep(.32, .12, abs(fract(d / 1.1) - .5)) * step(abs(d), 2.);
emi = vec3(.45, .22, 1.) * rail * mix(.8, .3, column()) + (dir > 0. ? vec3(.85, .18, .72) : vec3(.8, .72, 1.)) * car * mix(1.2, .3, column());`,
    post: haze,
  });

  // Air lanes: long soft streaks, kept off the play column.
  const cars: Inst[] = [];
  const nc = o.low ? 46 : 110;
  for (let i = 0; i < nc; i++) {
    const lane = [12, 13.4, -12.5, 33, 34.6, -30, -31.6, 52, -54][i % 9];
    cars.push({ p: [lane, -9 - (i % 3) * 1.6 - (Math.abs(lane) < 20 ? 3 : 0), r() * 120], s: [0.2, 0.14, 1.6 + r() * 1.8], i: [i % 9, r(), i % 2 ? 1 : -1, 0] });
  }
  S.props(new THREE.BoxGeometry(1, 1, 1, 1, 1, 4), cars, {
    period: 120,
    v: `float zt = mod(org.z + I.z * uT * (9. + I.x * .4) + 96., 120.) - 96.; wp.z += zt - org.z;`,
    f: /* glsl */ `
float k = L.z / 4. * I.z + .5;
alb = vec3(.03); vec3 cc = I.z > 0. ? vec3(.85, .22, .8) : vec3(.70, .58, 1.);
emi = cc * (.25 + 1.5 * sat(k)) * smoothstep(-96., -80., vW.z);`,
  });

  // Low violet smog between the towers.
  S.sheet({
    y: -28, order: 8,
    f: /* glsl */ `
float w = N(p + vec2(uT * .8, uT * .3), 4.).r * .6 + N(p - vec2(uT * .5, 0.), 11.).g * .4;
a = smoothstep(-.1, .9, w) * .42; col = mix(vec3(.10, .045, .26), vec3(.26, .05, .24), sat(.5 + N(p, 3.).g));`,
  });
  // High cloud wisps sliding past, for speed and depth.
  S.sheet({
    y: -6, order: 20,
    f: /* glsl */ `
vec2 q = p + vec2(uT * 1.2, 0.);
float w = N(q, 4.).g * .65 + N(q, 10.).r * .35;
a = smoothstep(.25, 1., w) * mix(.34, .1, column()); col = vec3(.20, .15, .42);`,
  });
  return S.world();
}
