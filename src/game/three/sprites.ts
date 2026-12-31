import * as THREE from "three";

/**
 * Quads in one draw call; the shape is evaluated in the fragment shader.
 * Most face the camera. field / warn / beam / curtain lie flat on the gameplay plane, because they mark
 * real hit areas and must line up with it under the tilted perspective.
 */
export const Shape = {
  glow: 0,
  orb: 1,
  bolt: 2,
  ring: 3,
  spark: 4,
  shell: 5,
  shard: 6,
  smoke: 7,
  field: 8,
  warn: 9,
  beam: 10,
  cross: 11,
  curtain: 12,
  slug: 13,
} as const;

const VERT = /* glsl */ `
attribute vec4 aPos;   // xyz, rotation
attribute vec4 aSize;  // w, h, shape, additive 0..1
attribute vec4 aColor; // rgb (HDR), alpha
attribute float aSeed;
varying vec2 vUv; varying vec4 vColor; varying float vShape; varying float vAdd; varying float vSeed; varying float vAspect;
void main() {
  vUv = position.xy * 2.0;
  vColor = aColor; vShape = aSize.z; vAdd = aSize.w; vSeed = aSeed;
  vAspect = aSize.y / max(aSize.x, 0.001);
  float c = cos(aPos.w), s = sin(aPos.w);
  vec2 q = position.xy * aSize.xy;
  bool flat_ = aSize.z > 7.5 && aSize.z < 12.5 && abs(aSize.z - 11.0) > 0.5;
  vec4 mv = modelViewMatrix * vec4(aPos.xyz + (flat_ ? vec3(q.x, 0.0, -q.y) : vec3(0.0)), 1.0);
  if (!flat_) mv.xy += vec2(q.x * c - q.y * s, q.x * s + q.y * c);
  gl_Position = projectionMatrix * mv;
}`;

const FRAG = /* glsl */ `
uniform float uTime;
varying vec2 vUv; varying vec4 vColor; varying float vShape; varying float vAdd; varying float vSeed; varying float vAspect;
float h2(vec2 p){ return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
float n2(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
  return mix(mix(h2(i),h2(i+vec2(1,0)),f.x), mix(h2(i+vec2(0,1)),h2(i+vec2(1,1)),f.x), f.y); }
void main() {
  int k = int(vShape + 0.5);
  float d = length(vUv);
  vec3 col = vColor.rgb; float a = 0.0; float add = vAdd;
  if (k == 0) { a = pow(max(0.0, 1.0 - d), 2.2); }
  else if (k == 1) { // enemy orb: white heart, hot shell, dark outline so it reads on ANY ground
    float core = smoothstep(0.3, 0.14, d), shell = smoothstep(0.62, 0.52, d), edge = smoothstep(0.78, 0.66, d);
    float halo = pow(max(0.0, 1.0 - d), 1.6) * 0.4;
    col = mix(mix(vec3(0.05, 0.0, 0.01), vColor.rgb, shell), vec3(1.9, 1.75, 1.5), core);
    col = mix(vColor.rgb * halo, col, edge); a = max(edge, halo); add = 1.0 - edge; }
  else if (k == 2) { // capsule bolt
    vec2 p = vec2(vUv.x, vUv.y * vAspect); p.y -= clamp(p.y, -vAspect + 1.0, vAspect - 1.0);
    float r = length(p); a = smoothstep(1.0, 0.1, r); col = mix(col, vec3(2.0), smoothstep(0.5, 0.15, r)); }
  else if (k == 3) { float w = 0.09 + 0.1 * vSeed; a = smoothstep(w, 0.0, abs(d - 0.88 + w)) ; }
  else if (k == 4) { a = pow(max(0.0, 1.0 - abs(vUv.x)), 2.0) * pow(max(0.0, 1.0 - abs(vUv.y)), 0.7); }
  else if (k == 5) {
    float ang = atan(vUv.y, vUv.x) + uTime * 5.0;
    float notch = step(0.0, sin(ang * 6.0));
    float body = smoothstep(0.66, 0.6, d), edge = smoothstep(0.96, 0.9, d);
    float core = smoothstep(0.42, 0.25, d + 0.08 * sin(uTime * 22.0));
    col = mix(vec3(0.06, 0.0, 0.01), vColor.rgb * mix(0.35, 1.0, notch), smoothstep(0.7, 0.74, d) * edge + body * 0.6);
    col = mix(col, vec3(2.0, 1.7, 1.3), core); a = edge; add = 0.0; }
  else if (k == 6) { // shard
    float r = abs(vUv.x) * 1.9 + abs(vUv.y);
    float body = smoothstep(0.86, 0.78, r), edge = smoothstep(1.0, 0.92, r);
    col = mix(vec3(0.05, 0.0, 0.02), vColor.rgb, body); col = mix(col, vec3(2.0, 1.8, 1.6), smoothstep(0.45, 0.2, r)); a = edge; add = 0.0; }
  else if (k == 7) { float n = n2(vUv * 2.2 + vSeed * 40.0) * 0.6 + n2(vUv * 5.0 - vSeed * 17.0) * 0.4;
    a = smoothstep(1.0, 0.15, d + (n - 0.5) * 0.9); col *= 0.6 + 0.8 * n; }
  else if (k == 8) { // hack field: scan rings + hex-ish teeth, hollow middle
    float ang = atan(vUv.y, vUv.x);
    float rim = smoothstep(0.05, 0.0, abs(d - 0.93));
    float teeth = step(0.55, fract(ang * 5.73 + uTime * 0.8)) * smoothstep(0.03, 0.0, abs(d - 0.84));
    float wave = smoothstep(0.10, 0.0, abs(d - fract(uTime * 0.9))) * 0.35;
    float grid = step(0.93, fract(vUv.y * 14.0 + uTime * 3.0)) * 0.18;
    a = (rim + teeth * 0.8 + wave + grid + 0.05) * step(d, 0.98); }
  else if (k == 9) { // telegraph: thin line + closing brackets; vSeed = progress
    float x = abs(vUv.x);
    float line = smoothstep(0.06, 0.0, x);
    float wall = smoothstep(0.05, 0.0, abs(x - mix(1.0, 0.08, vSeed)));
    float dash = step(0.35, fract(vUv.y * vAspect * 0.25 - uTime * 2.0));
    a = max(line * dash, wall * 0.8) * (0.55 + 0.45 * sin(uTime * 30.0)) + 0.10 * vSeed; }
  else if (k == 10) { // live beam
    float x = abs(vUv.x); float wob = 0.06 * sin(vUv.y * vAspect * 3.0 + uTime * 60.0);
    float core = smoothstep(0.42 + wob, 0.32, x); a = max(core, pow(max(0.0, 1.0 - x), 2.0) * 0.7);
    col = mix(col, vec3(1.25, 1.0, 0.8), smoothstep(0.24, 0.1, x)); }
  else if (k == 12) { // out-of-bounds shade; inner edge is at vUv.x = -1
    float e = (vUv.x + 1.0) * 0.5; a = 0.34 + 0.5 * smoothstep(0.004, 0.0, e); col = mix(vec3(0.0), col, smoothstep(0.004, 0.002, e)); }
  else if (k == 13) { // player round: solid, hard-edged, dark rim, never bright enough to bloom
    vec2 p = vec2(vUv.x, vUv.y * vAspect); p.y -= clamp(p.y, -vAspect + 1.0, vAspect - 1.0);
    float r = length(p); a = smoothstep(1.0, 0.86, r); add = 0.0;
    col = mix(col, vec3(0.02, 0.05, 0.1), smoothstep(0.6, 0.74, r)); col = mix(col, vec3(0.92), smoothstep(0.42, 0.3, r)); }
  else { a = max(smoothstep(0.12, 0.0, abs(vUv.x)) , smoothstep(0.12, 0.0, abs(vUv.y))) * pow(max(0.0, 1.0 - d), 1.4); }
  a *= vColor.a;
  if (a < 0.004) discard;
  gl_FragColor = vec4(col * a, a * (1.0 - add));
}`;

export class SpriteBatch {
  mesh: THREE.Mesh;
  private geo: THREE.InstancedBufferGeometry;
  private pos: THREE.InstancedBufferAttribute;
  private size: THREE.InstancedBufferAttribute;
  private color: THREE.InstancedBufferAttribute;
  private seed: THREE.InstancedBufferAttribute;
  private mat: THREE.ShaderMaterial;
  private n = 0;

  constructor(private max: number, renderOrder: number) {
    const quad = new THREE.PlaneGeometry(1, 1);
    this.geo = new THREE.InstancedBufferGeometry();
    this.geo.index = quad.index;
    this.geo.setAttribute("position", quad.attributes.position);
    const attr = (k: number) => new THREE.InstancedBufferAttribute(new Float32Array(max * k), k).setUsage(THREE.DynamicDrawUsage) as THREE.InstancedBufferAttribute;
    this.pos = attr(4);
    this.size = attr(4);
    this.color = attr(4);
    this.seed = attr(1);
    this.geo.setAttribute("aPos", this.pos);
    this.geo.setAttribute("aSize", this.size);
    this.geo.setAttribute("aColor", this.color);
    this.geo.setAttribute("aSeed", this.seed);
    this.mat = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: { uTime: { value: 0 } },
      transparent: true,
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      toneMapped: false,
    });
    this.mesh = new THREE.Mesh(this.geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = renderOrder;
  }

  begin(time: number) {
    this.n = 0;
    this.mat.uniforms.uTime.value = time;
  }

  add(x: number, y: number, z: number, rot: number, w: number, h: number, shape: number, r: number, g: number, b: number, a: number, additive = 1, seed = 0) {
    if (this.n >= this.max) return;
    const i = this.n++;
    const o = i * 4;
    const p = this.pos.array;
    p[o] = x; p[o + 1] = y; p[o + 2] = z; p[o + 3] = rot;
    const s = this.size.array;
    s[o] = w; s[o + 1] = h; s[o + 2] = shape; s[o + 3] = additive;
    const c = this.color.array;
    c[o] = r; c[o + 1] = g; c[o + 2] = b; c[o + 3] = a;
    this.seed.array[i] = seed;
  }

  end() {
    this.geo.instanceCount = this.n;
    this.mesh.visible = this.n > 0;
    for (const a of [this.pos, this.size, this.color, this.seed]) {
      a.clearUpdateRanges();
      a.addUpdateRange(0, this.n * a.itemSize);
      a.needsUpdate = true;
    }
  }

  dispose() {
    this.geo.dispose();
    this.mat.dispose();
  }
}
