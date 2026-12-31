import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { H, PX, W, toX, toZ, type Fx, type Kind, type PickKind } from "../contract";
import { CLEAR_TIME, FINALE_TIME, HACK_R, HACK_TIME, type Bullet, type Sim } from "../sim";
import { createBoss, type BossModel, type BossState } from "./bosses";
import { fitCamera } from "./camera";
import { createEnemy, createPick, createPlayer, type ShipModel } from "./ships";
import { Shape, SpriteBatch } from "./sprites";
import { createWorld, type World } from "./worlds";
import { plateUrl } from "./plates";

const SCROLL = 4.2; // world units / s. Deliberately calm: the bullets are the fast thing.
const WARP = 0.75;

type Particle = {
  life: number; max: number; x: number; y: number; z: number; vx: number; vy: number; vz: number;
  size: number; grow: number; shape: number; r: number; g: number; b: number; a: number; add: number; rot: number; spin: number; drag: number; seed: number; stretch: number;
};
type Chunk = { life: number; pos: THREE.Vector3; vel: THREE.Vector3; rot: THREE.Euler; spin: THREE.Vector3; size: number };

const GRADE = {
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uFlash: { value: 0 }, uHurt: { value: 0 }, uHack: { value: 0 }, uWarp: { value: 0 }, uTime: { value: 0 }, uAspect: { value: 1 },
    uTint: { value: new THREE.Color("#ffffff") }, uDim: { value: 0 },
  },
  vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
  fragmentShader: /* glsl */ `
uniform sampler2D tDiffuse; uniform float uFlash, uHurt, uHack, uWarp, uTime, uAspect, uDim; uniform vec3 uTint; varying vec2 vUv;
float h(float n){ return fract(sin(n * 91.345) * 47453.5453); }
void main(){
  vec2 c = (vUv - 0.5) * vec2(uAspect, 1.0); float d = length(c);
  vec2 split = (vUv - 0.5) * (0.004 * uHack + 0.012 * uHurt) * d;
  vec3 col = vec3(texture2D(tDiffuse, vUv + split).r, texture2D(tDiffuse, vUv).g, texture2D(tDiffuse, vUv - split).b);
  col *= 1.0 - smoothstep(0.42, 1.25, d) * 0.45;
  col *= 1.0 - uDim * 0.45;
  // Measured from the frame border, so a wide window gets a rim and not a wash over the whole city.
  float edge = smoothstep(0.32, 0.5, max(abs(vUv.x - 0.5), abs(vUv.y - 0.5)));
  col = mix(col, col * vec3(0.5, 0.95, 1.1) + vec3(0.0, 0.10, 0.13) * edge, uHack * (0.25 + 0.6 * edge));
  col = mix(col, vec3(1.0, 0.05, 0.12), uHurt * edge * 0.75);
  if (uWarp > 0.0) {
    float ang = atan(c.y - 0.1, c.x); float id = floor(ang * 60.0);
    float s = smoothstep(0.55, 1.0, h(id)) * smoothstep(0.0, 0.5, fract(h(id + 7.0) + uTime * (1.2 + h(id + 3.0)) - d * 0.8));
    col = mix(col, uTint * (0.55 + 0.8 * s), smoothstep(0.0, 1.0, uWarp) * clamp(0.65 + s + uWarp * 0.6 - (1.0 - uWarp) * 1.2, 0.0, 1.0));
  }
  col = mix(col, vec3(1.0, 0.97, 0.9), clamp(uFlash, 0.0, 0.85));
  gl_FragColor = vec4(col, 1.0);
}`,
};

/** Sprite rotation that lines a quad's long (Y) axis up with a sim-space velocity on the tilted plane. */
const heading = (vx: number, vy: number) => Math.atan2(-vx, -vy * 0.89);

export class View {
  readonly renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private cam = new THREE.PerspectiveCamera(34, 1, 1, 600);
  private camHome = new THREE.Vector3();
  private composer: EffectComposer;
  private bloom: UnrealBloomPass;
  private grade: ShaderPass;
  private sun = new THREE.DirectionalLight();
  private hemi = new THREE.HemisphereLight();
  private blast = new THREE.PointLight("#ffd9a0", 0, 40, 1.6);

  private world: World | null = null;
  private worldStage = -1;
  private nextWorld: World | null = null;
  private nextStage = -1;
  private warp = 0;
  private swapped = true;
  private tints = ["#f2b98a", "#5fd0e6", "#a98bff", "#dff4ff", "#ffe3cf", "#c79bff"].map((c) => new THREE.Color(c));

  private under = new SpriteBatch(500, 5);
  private over = new SpriteBatch(2600, 20);
  private player: ShipModel;
  private bank = 0;
  private lastX = W / 2;
  private entry = 1;
  private live = new Map<number, { kind: Kind; model: ShipModel }>();
  private spare = new Map<Kind, ShipModel[]>();
  private pickModels: { kind: PickKind; model: ShipModel }[] = [];
  private boss: BossModel | null = null;
  private bossForm = -1;
  private wounds: THREE.Object3D[] = [];
  private bossState: BossState = { ratio: 1, phase: 0, fire: 0, charge: 0, dying: 0, vx: 0 };

  private parts: Particle[] = [];
  private partCursor = 0;
  private chunks: Chunk[] = [];
  private chunkCursor = 0;
  private chunkMesh: THREE.InstancedMesh;
  private dummy = new THREE.Object3D();
  private ray = new THREE.Raycaster();
  private ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private hitPoint = new THREE.Vector3();
  private ndc = new THREE.Vector2();

  private scroll = 0;
  private time = 0;
  private shake = 0;
  private flash = 0;
  private hurt = 0;
  private hack = 0;
  private quality: number;
  private frames = 0;
  private frameSum = 0;
  private slowAt: { avg: number; quality: number } | null = null;
  private settled = false;
  private loader = new THREE.TextureLoader();
  private plates = new Map<number, THREE.Texture>();
  private low: boolean;

  constructor(
    private canvas: HTMLCanvasElement,
    private reduceMotion: boolean,
  ) {
    const forced = new URLSearchParams(location.search).get("q");
    const touch = window.matchMedia("(pointer: coarse)").matches;
    this.quality = forced === "low" ? 0 : forced === "high" ? 3 : touch ? 2 : 3;
    this.low = this.quality === 0;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: "high-performance" });
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.info.autoReset = false;

    const pm = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.55;
    pm.dispose();
    this.scene.add(this.sun, this.sun.target, this.hemi, this.blast, this.under.mesh, this.over.mesh);

    this.player = createPlayer();
    this.scene.add(this.player.group);
    // Build one of everything now: the first spawn of a kind must not hitch mid-fight.
    for (const kind of ["drone", "mite", "swooper", "turret", "mine", "lancer"] as Kind[]) {
      const model = createEnemy(kind);
      model.group.visible = false;
      this.scene.add(model.group);
      this.spare.set(kind, [model]);
    }

    this.chunkMesh = new THREE.InstancedMesh(
      new THREE.TetrahedronGeometry(0.5),
      new THREE.MeshStandardMaterial({ color: "#8d86a8", metalness: 0.7, roughness: 0.4, emissive: "#ff9a4a", emissiveIntensity: 0.25 }),
      160,
    );
    this.chunkMesh.frustumCulled = false;
    this.scene.add(this.chunkMesh);
    this.chunks = Array.from({ length: 160 }, () => ({
      life: 0, pos: new THREE.Vector3(), vel: new THREE.Vector3(), rot: new THREE.Euler(), spin: new THREE.Vector3(), size: 0,
    }));
    this.parts = Array.from({ length: 1300 }, () => ({
      life: 0, max: 1, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, size: 1, grow: 0, shape: 0, r: 1, g: 1, b: 1, a: 1, add: 1, rot: 0, spin: 0, drag: 0, seed: 0, stretch: 1,
    }));

    const target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: this.low ? 0 : 4 });
    this.composer = new EffectComposer(this.renderer, target);
    this.composer.addPass(new RenderPass(this.scene, this.cam));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(4, 4), 0.32, 0.45, 1.05);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
    this.grade = new ShaderPass(GRADE);
    this.composer.addPass(this.grade);

    this.setWorld(0);
    this.resize();
  }

  /* --------------------------------------------------------------------- worlds */

  private plate(stage: number) {
    const url = plateUrl(stage);
    if (!url) return null;
    let tex = this.plates.get(stage);
    if (!tex) {
      tex = this.loader.load(url);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.anisotropy = 4;
      this.plates.set(stage, tex);
    }
    return tex;
  }

  /** Build the next stage ahead of time so the swap itself never hitches. */
  preload(stage: number) {
    if (this.nextStage === stage || this.worldStage === stage || stage > 5) return;
    this.nextWorld?.dispose();
    this.nextWorld = createWorld(stage, { low: this.low, plate: this.plate(stage) });
    this.nextStage = stage;
    void this.renderer.compileAsync(this.nextWorld.group, this.cam, this.scene).catch(() => undefined);
  }

  private setWorld(stage: number) {
    if (this.worldStage === stage) return;
    if (this.world) {
      this.scene.remove(this.world.group);
      this.world.dispose();
    }
    if (this.nextStage === stage && this.nextWorld) this.world = this.nextWorld;
    else {
      this.nextWorld?.dispose();
      this.world = createWorld(stage, { low: this.low, plate: this.plate(stage) });
    }
    this.nextWorld = null;
    this.nextStage = -1;
    this.worldStage = stage;
    const w = this.world;
    this.scene.add(w.group);
    this.scene.fog = new THREE.Fog(w.fog.color, w.fog.near, w.fog.far);
    this.scene.background = new THREE.Color(w.fog.color);
    this.sun.color.set(w.light.sun);
    this.sun.intensity = w.light.sunI;
    this.sun.position.set(...w.light.dir).multiplyScalar(30);
    this.hemi.color.set(w.light.sky);
    this.hemi.groundColor.set(w.light.ground);
    this.hemi.intensity = w.light.hemiI;
  }

  /* ------------------------------------------------------------------ plumbing */

  resize() {
    const w = Math.max(1, this.canvas.clientWidth);
    const h = Math.max(1, this.canvas.clientHeight);
    const cap = [1, 1, 1.5, 2][this.quality];
    const dpr = Math.min(cap, window.devicePixelRatio || 1);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(w, h, false);
    this.composer.setPixelRatio(dpr);
    this.composer.setSize(w, h);
    this.bloom.setSize((w * dpr) / 2, (h * dpr) / 2);
    this.bloom.enabled = this.quality > 0;
    this.grade.uniforms.uAspect.value = w / h;
    fitCamera(this.cam, w / h);
    this.camHome.copy(this.cam.position);
  }

  /** Screen px (relative to the canvas) to sim px, through the tilted camera. */
  toSim(px: number, py: number) {
    this.ndc.set((px / this.canvas.clientWidth) * 2 - 1, 1 - (py / this.canvas.clientHeight) * 2);
    this.ray.setFromCamera(this.ndc, this.cam);
    const p = this.ray.ray.intersectPlane(this.ground, this.hitPoint);
    return p ? { x: p.x * PX + W / 2, y: p.z * PX + H / 2 } : null;
  }

  dispose() {
    this.world?.dispose();
    this.nextWorld?.dispose();
    this.boss?.dispose();
    this.under.dispose();
    this.over.dispose();
    this.composer.dispose();
    for (const t of this.plates.values()) t.dispose();
    this.renderer.dispose();
  }

  /** Step resolution, then bloom, down when the device can't hold ~45 fps. */
  private govern(dt: number) {
    if (this.low || this.settled || dt > 0.2) return;
    this.frames += 1;
    this.frameSum += dt;
    if (this.frames < 100) return;
    const avg = this.frameSum / this.frames;
    this.frames = 0;
    this.frameSum = 0;
    if (avg <= 1 / 45 || this.settled) return;
    if (!this.slowAt) this.slowAt = { avg, quality: this.quality };
    if (this.quality > 0) this.quality -= 1;
    else {
      // Bottomed out. If that bought nothing, the screen is capped (e.g. 30 Hz power saving): give the looks back.
      this.settled = true;
      if (avg > this.slowAt.avg * 0.9) this.quality = this.slowAt.quality;
    }
    this.resize();
  }

  /* ----------------------------------------------------------------- particles */

  private puff(o: Partial<Particle> & { x: number; z: number; life: number }) {
    const p = this.parts[this.partCursor];
    this.partCursor = (this.partCursor + 1) % this.parts.length;
    p.life = p.max = o.life;
    p.x = o.x;
    p.y = o.y ?? 0.4;
    p.z = o.z;
    p.vx = o.vx ?? 0;
    p.vy = o.vy ?? 0;
    p.vz = o.vz ?? 0;
    p.size = o.size ?? 1;
    p.grow = o.grow ?? 0;
    p.shape = o.shape ?? Shape.glow;
    p.r = o.r ?? 1;
    p.g = o.g ?? 1;
    p.b = o.b ?? 1;
    p.a = o.a ?? 1;
    p.add = o.add ?? 1;
    p.rot = o.rot ?? 0;
    p.spin = o.spin ?? 0;
    p.drag = o.drag ?? 0;
    p.seed = o.seed ?? Math.random();
    p.stretch = o.stretch ?? 1;
  }

  private sparks(x: number, z: number, n: number, speed: number, r: number, g: number, b: number, size = 0.16) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const v = speed * (0.3 + Math.random() * 0.9);
      this.puff({
        x, z, vx: Math.cos(a) * v, vz: Math.sin(a) * v, vy: Math.random() * speed * 0.3, life: 0.25 + Math.random() * 0.4,
        size, stretch: 6, shape: Shape.spark, r, g, b, rot: heading(Math.cos(a), Math.sin(a)), drag: 2.6,
      });
    }
  }

  private debris(x: number, z: number, n: number, speed: number, size: number) {
    for (let i = 0; i < n; i++) {
      const c = this.chunks[this.chunkCursor];
      this.chunkCursor = (this.chunkCursor + 1) % this.chunks.length;
      const a = Math.random() * Math.PI * 2;
      const v = speed * (0.3 + Math.random());
      c.life = 1.2 + Math.random() * 0.8;
      c.pos.set(x, 0.3, z);
      c.vel.set(Math.cos(a) * v, 2 + Math.random() * speed * 0.6, Math.sin(a) * v);
      c.spin.set(Math.random() * 12 - 6, Math.random() * 12 - 6, Math.random() * 12 - 6);
      c.size = size * (0.5 + Math.random());
    }
  }

  private explode(x: number, z: number, s: number) {
    this.puff({ x, z, life: 0.16, size: 5.2 * s, r: 1.7, g: 1.1, b: 0.5 });
    this.puff({ x, z, life: 0.42, size: 1.2 * s, grow: 11 * s, shape: Shape.ring, r: 0.95, g: 0.4, b: 0.1, a: 0.55, seed: 0.1 });
    const n = Math.round(4 + s * 3);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * 6.28;
      const v = 2.6 * s * Math.random();
      const hot = i % 2 === 0;
      this.puff({
        x: x + Math.cos(a) * 0.4 * s, z: z + Math.sin(a) * 0.4 * s, vx: Math.cos(a) * v, vz: Math.sin(a) * v + 1.4, vy: 1, life: hot ? 0.35 : 0.8,
        size: (hot ? 1.5 : 1.8) * s, grow: hot ? 2 * s : 2.6 * s, shape: Shape.smoke, spin: Math.random() - 0.5, drag: 1.6,
        r: hot ? 1.5 : 0.05, g: hot ? 0.4 : 0.045, b: hot ? 0.05 : 0.06, a: hot ? 0.9 : 0.42, add: hot ? 0.8 : 0,
      });
    }
    this.sparks(x, z, Math.round(7 * s), 13 * Math.sqrt(s), 1.6, 0.65, 0.15);
    this.debris(x, z, Math.round(4 * s), 6 * Math.sqrt(s), 0.32 * Math.sqrt(s));
    this.blast.position.set(x, 3, z);
    this.blast.intensity = Math.max(this.blast.intensity, 130 * s);
  }

  onFx(fx: Fx) {
    const x = "x" in fx ? toX(fx.x) : 0;
    const z = "y" in fx ? toZ(fx.y) : 0;
    switch (fx.type) {
      case "shot":
        break; // no muzzle glow
      case "hit":
        this.sparks(x, z, 2, 8, 0.1, 0.5, 0.75, 0.12);
        break;
      case "kill":
        this.explode(x, z, { mite: 0.6, drone: 0.85, swooper: 1.05, mine: 1.7, lancer: 1.45, turret: 1.7 }[fx.kind]);
        if (fx.kind === "turret" || fx.kind === "lancer" || fx.kind === "mine") this.shake = Math.max(this.shake, 0.28);
        break;
      case "graze":
        this.puff({ x, z, life: 0.18, size: 1.1, shape: Shape.cross, r: 1.6, g: 1.7, b: 1.5, spin: 6 });
        break;
      case "convert":
        this.puff({ x, z, life: 0.25, size: 0.5, grow: 5, shape: Shape.ring, r: 0.0, g: 0.6, b: 0.9, seed: 0.2 });
        break;
      case "hack":
        this.puff({ x, z, life: 0.6, size: 1, grow: 30, shape: Shape.ring, r: 0.0, g: 0.6, b: 0.9, seed: 0.2 });
        this.flash = Math.max(this.flash, 0.18);
        this.shake = Math.max(this.shake, 0.3);
        break;
      case "hackReady":
        this.puff({ x: toX(this.lastX), z: this.player.group.position.z, life: 0.5, size: 1, grow: 8, shape: Shape.ring, r: 0.0, g: 0.6, b: 0.9, seed: 0.2 });
        break;
      case "pick": {
        const gold = fx.kind === "bomb";
        this.puff({ x, z, life: 0.4, size: 0.6, grow: 8, shape: Shape.ring, r: gold ? 1.8 : 0.4, g: gold ? 1.2 : 1.7, b: gold ? 0.4 : 2, seed: 0.5 });
        this.sparks(x, z, 10, 9, gold ? 2 : 0.5, gold ? 1.4 : 1.8, gold ? 0.5 : 2);
        break;
      }
      case "bomb":
        for (let i = 0; i < 3; i++)
          this.puff({ x, z, life: 0.5 + i * 0.2, size: 1, grow: 58 - i * 14, shape: Shape.ring, r: 1.4, g: 0.7, b: 0.15, seed: 0.6 });
        this.puff({ x, z, life: 0.5, size: 16, grow: 40, r: 1.2, g: 0.6, b: 0.12, a: 0.8 });
        this.sparks(x, z, 60, 30, 2, 1.5, 0.7, 0.22);
        this.flash = 0.6;
        this.shake = 0.8;
        this.blast.position.set(x, 4, z);
        this.blast.intensity = 900;
        break;
      case "hurt":
        this.explode(x, z, 1.3);
        this.hurt = 1;
        this.flash = Math.max(this.flash, 0.2);
        this.shake = 0.75;
        break;
      case "over":
        this.explode(x, z, 2.4);
        this.hurt = 1;
        this.shake = 1;
        break;
      case "burstShell":
        this.puff({ x, z, life: 0.3, size: 0.8, grow: 9, shape: Shape.ring, r: 2, g: 0.6, b: 0.2, seed: 0.5 });
        this.puff({ x, z, life: 0.14, size: 3, r: 2, g: 1, b: 0.5 });
        break;
      case "laserFire":
        this.shake = Math.max(this.shake, 0.3);
        break;
      case "bossEnter":
        this.shake = 0.5;
        break;
      case "bossPhase":
        this.explode(x, z, 3);
        this.flash = Math.max(this.flash, 0.3);
        this.shake = 0.9;
        break;
      case "bossBoom":
        this.explode(x, z, 4.2);
        this.flash = 0.7;
        this.shake = 1.2;
        break;
      case "clear":
        this.preload(this.worldStage + 1);
        break;
      case "stage":
        if (fx.stage !== this.worldStage) {
          this.warp = WARP * 2;
          this.swapped = false;
        }
        break;
      case "start":
        this.entry = 0;
        for (const p of this.parts) p.life = 0;
        for (const c of this.chunks) c.life = 0;
        if (this.boss) this.dropBoss();
        break;
      default:
    }
  }

  private dropBoss() {
    if (!this.boss) return;
    this.scene.remove(this.boss.group);
    this.boss.dispose();
    this.boss = null;
    this.bossForm = -1;
    this.wounds.length = 0;
  }

  /* --------------------------------------------------------------------- frame */

  render(sim: Sim, dt: number, real: number) {
    this.govern(real);
    this.time += dt;
    const t = this.time;
    const active = sim.phase === "play" || sim.phase === "over";
    const rush = sim.clearing > 0 ? 1 + 5 * Math.min(1, (CLEAR_TIME - sim.clearing) / CLEAR_TIME) ** 2 : 1;
    this.scroll += dt * SCROLL * (active ? rush : 0.4);

    // Stage change: warp out, swap at the brightest moment, warp in.
    if (this.warp > 0) {
      this.warp = Math.max(0, this.warp - real);
      if (!this.swapped && (this.warp <= WARP || this.reduceMotion)) {
        this.setWorld(sim.stage);
        this.swapped = true;
      }
    } else if (sim.phase === "title" && this.worldStage !== 0) this.setWorld(0);
    this.world?.update(dt, t, this.scroll);

    this.under.begin(t);
    this.over.begin(t);
    if (this.cam.aspect > 0.62 && sim.phase !== "title") {
      // Wide windows show the world past the walls: shade it so the arena reads.
      this.under.add(9.5 + 30, 0, -4, 0, 60, 90, Shape.curtain, 0.2, 0.7, 0.9, 1, 0);
      this.under.add(-9.5 - 30, 0, -4, 0, -60, 90, Shape.curtain, 0.2, 0.7, 0.9, 1, 0);
    }
    this.drawEnemies(sim, dt, t);
    this.drawBoss(sim, dt, t);
    this.drawPicks(sim, dt, t);
    this.drawPlayer(sim, dt, t);
    this.drawLasers(sim);
    this.drawParticles(dt);
    this.drawShots(sim);
    this.under.end();
    this.over.end();
    this.drawChunks(dt);

    // Decay is per real second so 60 Hz and 120 Hz feel the same.
    this.shake *= Math.exp(-real * 5.5);
    this.flash *= Math.exp(-real * 6);
    this.hurt *= Math.exp(-real * 2.6);
    this.blast.intensity *= Math.exp(-real * 9);
    this.hack += ((sim.hack > 0 ? 1 : 0) - this.hack) * Math.min(1, real * 6);

    const mag = this.reduceMotion ? 0 : this.shake;
    const sway = this.reduceMotion ? 0 : (sim.player.x - W / 2) / PX;
    this.cam.position.set(
      this.camHome.x + sway * 0.05 + Math.sin(t * 71) * mag * 0.5,
      this.camHome.y,
      this.camHome.z + Math.cos(t * 83) * mag * 0.5,
    );
    this.cam.updateMatrixWorld();

    const u = this.grade.uniforms;
    u.uTime.value = t;
    u.uFlash.value = this.reduceMotion ? this.flash * 0.3 : this.flash;
    u.uHurt.value = this.hurt;
    u.uHack.value = this.hack;
    u.uDim.value = sim.bossWarning ? 0.6 : 0;
    const w = this.warp > 0 ? 1 - Math.abs(this.warp - WARP) / WARP : 0;
    u.uWarp.value = this.reduceMotion ? 0 : w;
    u.uTint.value = this.tints[sim.stage];
    this.composer.render(real);
    this.renderer.info.reset();
  }

  private drawPlayer(sim: Sim, dt: number, t: number) {
    const p = sim.player;
    const g = this.player.group;
    const show = sim.phase !== "title" && sim.phase !== "over" && sim.phase !== "win";
    g.visible = show && (sim.inv <= 0 || sim.clearing > 0 || sim.finale > 0 || sim.hack > 0 || Math.floor(t * 14) % 3 !== 0);
    if (dt > 0) {
      const v = (p.x - this.lastX) / (440 * dt);
      this.lastX = p.x;
      this.bank += (Math.max(-1, Math.min(1, v)) - this.bank) * Math.min(1, dt * 11);
    }
    this.entry = Math.min(1, this.entry + dt / 1.3);
    const e = 1 - (1 - this.entry) ** 3;
    let z = toZ(p.y) + (1 - e) * 16;
    let y = 0.4 + (1 - e) * 5;
    if (sim.finale > 0 && sim.finale < 1.6) {
      const k = (1.6 - sim.finale) / 1.6;
      z -= k * k * 44;
      y += k * k * 6;
    }
    const x = toX(p.x);
    g.position.set(x, y, z);
    g.rotation.set(0, -this.bank * 0.12, -this.bank * 0.62);
    (g.userData.setPower as ((n: number) => void) | undefined)?.(sim.power);
    this.player.update(dt, t, { bank: this.bank, thrust: sim.clearing > 0 || this.entry < 1 ? 1.8 : sim.focus ? 0.6 : 1 });
    if (!show || sim.finale > 0) return;
    // The true hitbox. Always visible, bigger emphasis in focus.
    const hb = sim.focus ? 0.62 : 0.4;
    // Drawn at bullet height: under the tilt, any other height would show it off its real spot.
    this.over.add(x, 0.5, z, 0, hb * 0.8, hb * 0.8, Shape.slug, 0.1, 0.7, 0.9, 1, 0);
    if (sim.focus) this.over.add(x, 0.5, z, t * 2, 2.5, 2.5, Shape.ring, 0.3, 1.2, 1.5, 0.7, 1, 0.1);
    if (sim.hack > 0) {
      const grow = Math.min(1, (HACK_TIME - sim.hack) * 6) * Math.min(1, sim.hack * 4);
      const s = ((HACK_R * 2) / PX) * grow;
      this.under.add(x, 0.2, z, 0, s, s, Shape.field, 0.0, 0.42, 0.62, sim.hack < 1.2 ? 0.5 + 0.5 * Math.sin(t * 24) : 1);
    }
  }

  private drawEnemies(sim: Sim, dt: number, t: number) {
    for (const e of sim.enemies) {
      let slot = this.live.get(e.id);
      if (slot && (!e.alive || slot.kind !== e.kind)) {
        slot.model.group.visible = false;
        this.spare.get(slot.kind)!.push(slot.model);
        this.live.delete(e.id);
        slot = undefined;
      }
      if (!e.alive) continue;
      if (!slot) {
        let pool = this.spare.get(e.kind);
        if (!pool) this.spare.set(e.kind, (pool = []));
        let model = pool.pop();
        if (!model) {
          model = createEnemy(e.kind);
          this.scene.add(model.group);
        }
        slot = { kind: e.kind, model };
        this.live.set(e.id, slot);
      }
      const m = slot.model;
      const rise = 1 - (1 - Math.min(1, e.t / 0.9)) ** 3;
      const bank = Math.max(-1, Math.min(1, e.vx / 260));
      m.group.visible = true;
      m.group.position.set(toX(e.x), 0.3 - (1 - rise) * 9, toZ(e.y));
      m.group.rotation.set(0, e.kind === "drone" || e.kind === "mite" ? bank * 0.6 : 0, e.kind === "mine" ? 0 : -bank * 0.5);
      m.group.scale.setScalar(0.55 + rise * 0.45);
      m.flash.value = e.hit > 0 ? 0.6 : 0;
      m.update(dt, t + e.id * 1.7, { bank, charge: e.charge, thrust: 1 });
      if (e.kind === "mine" && e.charge > 0) {
        const s = 7 * (1.3 - e.charge * 0.3);
        this.under.add(toX(e.x), 0, toZ(e.y), t * 3, s, s, Shape.ring, 1.2, 0.06, 0.35, e.charge, 1, 0);
      }
      if (e.kind === "lancer" && e.charge > 0) {
        const s = 0.6 + e.charge * 2.4;
        this.over.add(toX(e.x), 0.8, toZ(e.y + 30), 0, s, s, Shape.glow, 1.3, 0.12, 0.12, e.charge);
      }
    }
  }

  private drawBoss(sim: Sim, dt: number, t: number) {
    const b = sim.boss;
    if (!b) return this.dropBoss();
    if (this.bossForm !== b.form) {
      this.dropBoss();
      this.boss = createBoss(b.form);
      this.bossForm = b.form;
      this.scene.add(this.boss.group);
    }
    const m = this.boss!;
    const s = this.bossState;
    const end = sim.finale > 0 ? FINALE_TIME - 0.8 : 1.9;
    const since = sim.finale > 0 ? FINALE_TIME - sim.finale : CLEAR_TIME - sim.clearing;
    s.dying = b.alive ? 0 : Math.min(1, since / end);
    s.ratio = b.hp / b.max;
    s.phase = b.phase;
    s.fire = b.fire;
    s.charge = b.charge;
    s.vx = b.vx;
    const enter = Math.min(1, b.t / 2);
    const rise = 1 - (1 - enter) ** 2;
    const x = toX(b.x);
    const z = toZ(b.y);
    m.group.position.set(x, -14 * (1 - rise), z);
    m.group.scale.set(Math.max(0.02, 1 - b.fade * 0.96), 1, 1 + b.fade * 0.5);
    m.group.visible = s.dying < 1;
    m.flash.value = b.hit > 0 ? 0.035 : b.guard > 0 ? 0.14 + 0.14 * Math.sin(t * 40) : 0;
    m.update(dt, t, s);
    while (m.broken < b.broken) {
      const wound = m.sever();
      if (!wound) break;
      this.wounds.push(wound);
      const w = wound.getWorldPosition(this.hitPoint);
      this.explode(w.x, w.z, 1.5);
      this.sparks(w.x, w.z, 26, 20, 1.6, 0.8, 0.25, 0.2);
      this.flash = Math.max(this.flash, 0.16);
      this.shake = Math.max(this.shake, 0.7);
    }
    if (dt > 0) this.burn(m, dt);
    if (b.charge > 0) {
      const r = 4.5 * (1.15 - b.charge);
      this.over.add(x, 2, z, t * 4, r * 2, r * 2, Shape.ring, 1.3, 0.25, 0.08, b.charge * 0.9, 1, 0.2);
    }
    if (s.dying > 0 && s.dying < 1 && Math.random() < dt * 14) {
      this.explode(x + (Math.random() - 0.5) * 7, z + (Math.random() - 0.5) * 5, 0.8 + Math.random() * 1.4);
      this.shake = Math.max(this.shake, 0.5);
    }
  }

  /** Stumps keep smoking and spitting sparks; torn pieces trail smoke on the way down. */
  private burn(m: BossModel, dt: number) {
    const smoke = (p: THREE.Vector3, hot: boolean, s: number) =>
      this.puff({
        x: p.x + (Math.random() - 0.5) * s, y: p.y + 0.6, z: p.z + (Math.random() - 0.5) * s, vx: (Math.random() - 0.5) * 1.2, vy: 1.5, vz: 2.5,
        life: hot ? 0.3 : 0.75, size: hot ? 0.8 : 1, grow: 1.8, shape: Shape.smoke, spin: Math.random() - 0.5,
        r: hot ? 1.3 : 0.05, g: hot ? 0.35 : 0.045, b: hot ? 0.05 : 0.06, a: hot ? 0.8 : 0.45, add: hot ? 0.7 : 0,
      });
    for (const w of this.wounds) {
      if (Math.random() < dt * 11) smoke(w.getWorldPosition(this.hitPoint), Math.random() < 0.4, 0.5);
      if (Math.random() < dt * 1.6) {
        const p = w.getWorldPosition(this.hitPoint);
        this.sparks(p.x, p.z, 7, 9, 1.4, 0.9, 0.4, 0.13);
      }
    }
    for (const l of m.loose) if (l.life > 2.2 && Math.random() < dt * 26) smoke(l.obj.position, Math.random() < 0.5, 1.4);
  }

  private drawPicks(sim: Sim, dt: number, t: number) {
    sim.picks.forEach((p, i) => {
      let slot = this.pickModels[i];
      if (p.alive && (!slot || slot.kind !== p.kind)) {
        if (slot) this.scene.remove(slot.model.group);
        slot = this.pickModels[i] = { kind: p.kind, model: createPick(p.kind) };
        this.scene.add(slot.model.group);
      }
      if (!slot) return;
      slot.model.group.visible = p.alive;
      if (!p.alive) return;
      const x = toX(p.x);
      const z = toZ(p.y);
      slot.model.group.position.set(x, 0.6, z);
      slot.model.update(dt, t, {});
      const gold = p.kind === "bomb";
      const s = 3 + Math.sin(t * 6) * 0.35;
      this.under.add(x, 0, z, 0, s, s, Shape.glow, gold ? 0.6 : 0, gold ? 0.35 : 0.4, gold ? 0.04 : 0.6, 0.5);
      this.under.add(x, 0, z, 0, s * 0.72, s * 0.72, Shape.ring, gold ? 1 : 0, gold ? 0.6 : 0.6, gold ? 0.08 : 0.85, 0.8, 1, 0);
    });
  }

  private drawLasers(sim: Sim) {
    for (const l of sim.lasers) {
      if (!l.alive) continue;
      const z0 = Math.max(-19, toZ(l.y));
      const z1 = 19;
      const len = z1 - z0;
      const w = l.w / PX;
      const x = toX(l.x);
      if (l.warn > 0) this.under.add(x, 0.1, (z0 + z1) / 2, 0, w * 1.5, len, Shape.warn, 1.2, 0.04, 0.05, 1, 1, 1 - l.warn / l.warnMax);
      else {
        const k = Math.min(1, l.live * 9);
        this.over.add(x, 0.3, (z0 + z1) / 2, 0, w * 2.6 * k, len, Shape.beam, 1.6, 0.12, 0.04, 1);
        this.over.add(x, 0.3, z0, 0, w * 5 * k, w * 5 * k, Shape.glow, 1.5, 0.25, 0.06, 0.9);
      }
    }
  }

  private drawParticles(dt: number) {
    for (const p of this.parts) {
      if (p.life <= 0) continue;
      p.life -= dt;
      if (p.life <= 0) continue;
      const k = p.life / p.max;
      const drag = Math.exp(-p.drag * dt);
      p.vx *= drag;
      p.vz *= drag;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      p.rot += p.spin * dt;
      p.size += p.grow * dt * (p.shape === Shape.ring ? 0.35 + k : 1);
      this.over.add(p.x, p.y, p.z, p.rot, p.size, p.size * p.stretch, p.shape, p.r, p.g, p.b, p.a * (p.shape === Shape.ring ? k : Math.sqrt(k)), p.add, p.seed);
    }
  }

  private drawShots(sim: Sim) {
    for (const b of sim.pBullets) {
      if (!b.alive) continue;
      const x = toX(b.x);
      const z = toZ(b.y);
      const rot = heading(b.vx, b.vy);
      if (b.homing) {
        const h = b.hacked;
        this.over.add(x, 0.5, z, rot, 0.36, 0.95, Shape.slug, h ? 0.05 : 0.85, h ? 0.6 : 0.5, h ? 0.75 : 0.08, 1, 0);
      } else this.over.add(x, 0.4, z, rot, 0.26, 1.2, Shape.slug, 0.1, 0.5, 0.85, 1, 0);
    }
    for (const b of sim.eBullets) if (b.alive) this.enemyShot(b);
  }

  private enemyShot(b: Bullet) {
    const x = toX(b.x);
    const z = toZ(b.y);
    // Pop in for a couple of frames so muzzle origins read clearly.
    const pop = 1 + Math.max(0, 0.14 - b.age) * 6;
    if (b.kind === 3) {
      const s = 1.55 * pop * (b.fuse < 0.35 ? 1 + 0.18 * Math.sin(b.fuse * 60) : 1);
      this.over.add(x, 0.5, z, 0, s, s, Shape.shell, 1.5, 0.075, 0, 1, 0);
    } else if (b.kind === 4) {
      const rot = b.fuse > 0 ? b.age * 7 : heading(b.vx, b.vy);
      this.over.add(x, 0.5, z, rot, 0.95 * pop, 1.3 * pop, Shape.shard, 1.25, 0.04, 0.24, 1, 0);
    } else {
      const s = (b.kind === 2 ? 1.02 : 0.78) * pop;
      if (b.kind === 2) this.over.add(x, 0.5, z, 0, s, s, Shape.orb, 1.3, 0.01, 0.16, 1, 0);
      else this.over.add(x, 0.5, z, 0, s, s, Shape.orb, 1.5, 0.075, 0, 1, 0);
    }
  }

  private drawChunks(dt: number) {
    let n = 0;
    for (const c of this.chunks) {
      if (c.life <= 0) continue;
      c.life -= dt;
      c.vel.y -= 16 * dt;
      c.pos.addScaledVector(c.vel, dt);
      c.pos.z += SCROLL * dt;
      c.rot.x += c.spin.x * dt;
      c.rot.y += c.spin.y * dt;
      c.rot.z += c.spin.z * dt;
      this.dummy.position.copy(c.pos);
      this.dummy.rotation.copy(c.rot);
      this.dummy.scale.setScalar(c.size * Math.min(1, c.life * 2));
      this.dummy.updateMatrix();
      this.chunkMesh.setMatrixAt(n++, this.dummy.matrix);
    }
    this.chunkMesh.count = n;
    this.chunkMesh.visible = n > 0;
    this.chunkMesh.instanceMatrix.needsUpdate = true;
  }
}
