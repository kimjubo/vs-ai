import { H, W, type Fx, type Kind, type PickKind } from "./contract";
import { DIFFS, INTRO, STAGES, type Difficulty, type Path, type Spawn } from "./stages";

/**
 * VS.AI simulation. No DOM, no rendering, no audio: it can be driven headless.
 * Screen-space movement: A/← moves left, D/→ right, W/↑ up the playfield, S/↓ down.
 */

export type Phase = "title" | "play" | "pause" | "over" | "win";
export type Difficult = Difficulty;

/** 0 player shot · 1 small · 2 orb · 3 shell (bursts into a ring) · 4 shard (stops, then re-aims) */
export type BulletKind = 0 | 1 | 2 | 3 | 4;

export type Bullet = {
  alive: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  kind: BulletKind;
  grazed: boolean;
  homing: boolean;
  hacked: boolean;
  dmg: number;
  age: number;
  turn: number;
  fuse: number;
};

export type Enemy = {
  alive: boolean;
  id: number;
  kind: Kind;
  path: Path;
  dir: number;
  x: number;
  y: number;
  originX: number;
  vx: number;
  vy: number;
  hp: number;
  max: number;
  r: number;
  t: number;
  fire: number;
  charge: number;
  shots: number;
  phase: number;
  hit: number;
  score: number;
  drop: PickKind | "none";
};

/** Pieces every boss loses on the way down, evenly spaced over its hp. */
export const BREAKS = 3;
const BREAK_SCORE = 3000;

export type Boss = {
  alive: boolean;
  form: number;
  x: number;
  y: number;
  vx: number;
  hp: number;
  max: number;
  t: number;
  phase: number;
  /** Pieces shot off so far, one per quarter of hp. */
  broken: number;
  hit: number;
  /** 1 on the frame it shoots, decays. */
  fire: number;
  /** 0..1 wind-up of the next attack. */
  charge: number;
  guard: number;
  /** 0 solid .. 1 gone (Mirage blink). */
  fade: number;
  hitR: number;
  bodyR: number;
  attack: number;
  attackT: number;
  shots: number;
  homeX: number;
  homeY: number;
  aim: number;
  moveT: number;
};

export type Laser = { alive: boolean; x: number; y: number; w: number; warn: number; warnMax: number; live: number; owner: number };
export type Pick = { alive: boolean; x: number; y: number; kind: PickKind; life: number };
export type Tally = { kills: number; total: number; graze: number; noMiss: number; bonus: number };

export type Input = { x: number; y: number; focus: boolean };

export const SHIP_R = 6;
export const HACK_R = 150;
export const HACK_TIME = 5;
export const MAX_POWER = 4;
export const CLEAR_TIME = 4.2;
export const FINALE_TIME = 4;
const BOSS_WARN = 3.2;
const GRAZE_R = 34;
const EXTENDS = [150_000, 450_000, 900_000];

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

export function rankOf(score: number) {
  if (score >= 900_000) return "S";
  if (score >= 600_000) return "A";
  if (score >= 350_000) return "B";
  if (score >= 150_000) return "C";
  return "D";
}

type Attack = { wind: number; dur: number; every: number; rest: number; fire: (s: Sim, b: Boss, i: number) => void };

export class Sim {
  phase: Phase = "title";
  diff: Difficulty = 1;
  time = 0;
  score = 0;
  lives = 4;
  bombs = 3;
  power = 0;
  stage = 0;
  clearing = 0;
  finale = 0;
  chain = 0;
  chainTimer = 0;
  maxChain = 0;
  inv = 0;
  focus = false;
  gauge = 0;
  hack = 0;
  banner = "";
  bannerT = 0;
  bannerId = 0;
  tally: Tally | null = null;
  retried = false;

  player = { x: W / 2, y: H - 170, bank: 0, speed: 0 };
  pBullets: Bullet[] = [];
  eBullets: Bullet[] = [];
  enemies: Enemy[] = [];
  picks: Pick[] = [];
  lasers: Laser[] = [];
  boss: Boss | null = null;

  private fireCd = 0;
  private missileCd = 0;
  private bombLock = 0;
  private spawnCursor = 0;
  private gifted = false;
  private warned = false;
  private stagePower = false;
  private extended = 0;
  private bombSlots = new Set<number>();
  private kills = 0;
  private spawned = 0;
  private graze = 0;
  private missed = false;
  private checkpoint = { stage: 0, score: 0, extended: 0 };

  constructor(
    private emit: (fx: Fx) => void,
    private rng: () => number = Math.random,
  ) {
    const bullet = (): Bullet => ({
      alive: false, x: 0, y: 0, vx: 0, vy: 0, r: 4, kind: 1, grazed: false, homing: false, hacked: false, dmg: 1, age: 0, turn: 0, fuse: 0,
    });
    this.pBullets = Array.from({ length: 160 }, bullet);
    this.eBullets = Array.from({ length: 640 }, bullet);
    this.enemies = Array.from({ length: 56 }, (_, id) => ({
      alive: false, id, kind: "drone" as Kind, path: "weave" as Path, dir: 0, x: 0, y: 0, originX: 0, vx: 0, vy: 0, hp: 1, max: 1, r: 16,
      t: 0, fire: 0, charge: 0, shots: 0, phase: 0, hit: 0, score: 100, drop: "none" as const,
    }));
    this.picks = Array.from({ length: 12 }, () => ({ alive: false, x: 0, y: 0, kind: "power" as const, life: 0 }));
    this.lasers = Array.from({ length: 10 }, () => ({ alive: false, x: 0, y: 0, w: 26, warn: 0, warnMax: 1, live: 0, owner: -1 }));
  }

  get tune() {
    return DIFFS[this.diff];
  }

  start(diff: Difficulty = this.diff) {
    this.diff = diff;
    this.score = 0;
    this.power = 0;
    this.extended = 0;
    this.maxChain = 0;
    this.retried = false;
    this.begin(0);
    this.emit({ type: "start" });
  }

  /** Continue from the stage you fell on, at half of the score you entered it with. */
  retry() {
    this.score = Math.floor(this.checkpoint.score / 2);
    this.extended = this.checkpoint.extended;
    this.power = Math.min(MAX_POWER, Math.max(1, this.checkpoint.stage));
    this.retried = true;
    const entry = this.checkpoint.score;
    this.begin(this.checkpoint.stage);
    // Half of the entry score every time, not half of a half.
    this.checkpoint.score = entry;
    this.emit({ type: "start" });
  }

  private begin(stage: number) {
    this.phase = "play";
    this.lives = this.tune.lives;
    this.bombs = 3;
    this.gauge = 0;
    this.hack = 0;
    this.finale = 0;
    this.clearing = 0;
    this.chain = 0;
    this.chainTimer = 0;
    this.inv = 1.4;
    this.bannerT = 0;
    this.player.x = W / 2;
    this.player.y = H - 170;
    this.player.bank = 0;
    this.wipe();
    for (const p of this.picks) p.alive = false;
    this.enterStage(stage);
  }

  private wipe() {
    for (const b of this.pBullets) b.alive = false;
    for (const b of this.eBullets) b.alive = false;
    for (const e of this.enemies) e.alive = false;
    for (const l of this.lasers) l.alive = false;
  }

  private enterStage(stage: number) {
    this.stage = stage;
    this.time = 0;
    this.spawnCursor = 0;
    this.gifted = false;
    this.stagePower = false;
    this.warned = false;
    this.boss = null;
    this.tally = null;
    this.kills = this.spawned = this.graze = 0;
    this.missed = false;
    this.checkpoint = { stage, score: this.score, extended: this.extended };
    const n = STAGES[stage].waves.length;
    this.bombSlots.clear();
    while (this.bombSlots.size < 2) this.bombSlots.add(Math.floor(this.rng() * n));
    this.emit({ type: "stage", stage });
  }

  toTitle() {
    this.phase = "title";
    this.wipe();
    this.boss = null;
    this.stage = 0;
  }

  togglePause() {
    if (this.phase === "play") this.phase = "pause";
    else if (this.phase === "pause") this.phase = "play";
  }

  /** Absolute steering for touch / mouse drag. */
  place(x: number, y: number) {
    this.player.x = clamp(x, 28, W - 28);
    this.player.y = clamp(y, 60, H - 40);
  }

  tryBomb() {
    if (this.phase !== "play" || this.bombLock > 0 || this.bombs <= 0 || this.finale > 0 || this.clearing > 0) return false;
    this.bombs -= 1;
    this.bombLock = 0.9;
    this.inv = Math.max(this.inv, 1.2);
    this.clearShots(30);
    for (const e of this.enemies) if (e.alive && e.y > -30) this.damage(e, 14);
    if (this.boss?.alive) this.hitBoss(70);
    this.emit({ type: "bomb", x: this.player.x, y: this.player.y });
    return true;
  }

  tryHack() {
    if (this.phase !== "play" || this.gauge < 100 || this.hack > 0 || this.finale > 0 || this.clearing > 0) return false;
    this.gauge = 0;
    this.hack = HACK_TIME;
    this.emit({ type: "hack", x: this.player.x, y: this.player.y });
    return true;
  }

  private clearShots(points: number) {
    for (const b of this.eBullets) {
      if (!b.alive) continue;
      b.alive = false;
      this.add(points);
    }
    for (const l of this.lasers) l.alive = false;
  }

  private add(points: number) {
    this.score += Math.round(points * this.tune.score);
    while (this.extended < EXTENDS.length && this.score >= EXTENDS[this.extended]) {
      this.extended += 1;
      this.lives = Math.min(6, this.lives + 1);
      this.say("기체 추가");
      this.emit({ type: "extend" });
    }
  }

  private charge(v: number) {
    if (this.hack > 0 || this.gauge >= 100) return;
    this.gauge = Math.min(100, this.gauge + v);
    if (this.gauge >= 100) this.emit({ type: "hackReady" });
  }

  private say(text: string) {
    this.banner = text;
    this.bannerT = 1.25;
    this.bannerId += 1;
  }

  update(dt: number, input: Input) {
    if (this.phase !== "play") return;
    this.bombLock = Math.max(0, this.bombLock - dt);
    this.bannerT = Math.max(0, this.bannerT - dt);
    this.focus = input.focus;

    const p = this.player;
    let mx = input.x;
    let my = input.y;
    const mag = Math.hypot(mx, my);
    if (mag > 1) {
      mx /= mag;
      my /= mag;
    }
    const speed = this.focus ? 210 : 440;
    this.place(p.x + mx * speed * dt, p.y + my * speed * dt);

    if (this.inv > 0) this.inv -= dt;
    if (this.hack > 0) {
      this.hack -= dt;
      if (this.hack <= 0) this.emit({ type: "hackEnd" });
    }

    if (this.finale > 0) {
      this.finale -= dt;
      if (this.finale <= 0) {
        this.phase = "win";
        this.emit({ type: "win" });
        return;
      }
    } else if (this.clearing > 0) {
      this.clearing -= dt;
      if (this.clearing <= 0) {
        this.inv = Math.max(this.inv, 1.1);
        this.enterStage(this.stage + 1);
      }
    } else {
      this.time += dt;
      this.direct();
    }

    this.shoot(dt);
    this.moveEnemies(dt);
    this.moveBoss(dt);
    this.moveBullets(dt);
    this.moveLasers(dt);
    this.movePicks(dt);
    this.collide();

    if (this.chainTimer > 0) {
      this.chainTimer -= dt;
      if (this.chainTimer <= 0) this.chain = 0;
    }
  }

  /* ------------------------------------------------------------------ spawning */

  private direct() {
    const st = STAGES[this.stage];
    while (!this.boss && this.spawnCursor < st.waves.length && st.waves[this.spawnCursor].t <= this.time) {
      this.spawn(st.waves[this.spawnCursor], this.spawnCursor);
      this.spawnCursor += 1;
    }
    if (!this.gifted && this.time >= 1.6) {
      this.gifted = true;
      this.drop(W / 2, -20, "power");
    }
    if (!this.warned && this.time >= st.bossAt - BOSS_WARN) {
      this.warned = true;
      this.emit({ type: "bossWarn", form: this.stage });
    }
    if (!this.boss && this.time >= st.bossAt) this.spawnBoss();
  }

  get bossWarning() {
    return this.warned && !this.boss && this.clearing <= 0;
  }

  private spawn(s: Spawn, index: number) {
    const e = this.makeEnemy(s.kind, s.x, s.path === "cross" ? 130 + ((s.t * 53) % 150) : -130, s.path, s.dir);
    if (!e) return;
    this.spawned += 1;
    e.phase = s.t;
    if (this.bombSlots.has(index)) e.drop = "bomb";
    // One module per stage on top of the gift: full armament lands around stage 3, not minute one.
    else if (!this.stagePower && this.power < MAX_POWER && s.kind === "turret" && this.time > INTRO + 10) {
      this.stagePower = true;
      e.drop = "power";
    }
  }

  private makeEnemy(kind: Kind, x: number, y: number, path: Path, dir = 0) {
    const e = this.enemies.find((q) => !q.alive);
    if (!e) return null;
    const spec = {
      drone: { hp: 2, r: 20, score: 200 },
      mite: { hp: 1, r: 14, score: 120 },
      swooper: { hp: 4, r: 24, score: 450 },
      turret: { hp: 20, r: 34, score: 1200 },
      mine: { hp: 4, r: 20, score: 300 },
      lancer: { hp: 14, r: 28, score: 1000 },
    }[kind];
    e.alive = true;
    e.kind = kind;
    e.path = path;
    e.dir = dir;
    e.x = e.originX = x;
    e.y = y;
    e.t = 0;
    e.phase = 0;
    e.charge = 0;
    e.shots = 0;
    e.hit = 0;
    e.fire = 0.9;
    e.hp = e.max = Math.max(1, Math.round(spec.hp * (1 + this.stage * 0.2) * this.tune.hp));
    e.r = spec.r;
    e.score = spec.score;
    e.drop = "none";
    e.vx = path === "cross" ? dir * 215 : 0;
    e.vy = kind === "mite" ? 330 : kind === "drone" ? 160 : kind === "mine" ? 88 : 0;
    return e;
  }

  private spawnBoss() {
    const st = STAGES[this.stage];
    const queen = this.stage === 5;
    const hp = Math.round(st.hp * this.tune.hp);
    this.boss = {
      alive: true, form: this.stage, x: W / 2, y: -240, vx: 0, hp, max: hp, t: 0, phase: 0, broken: 0, hit: 0, fire: 0, charge: 0, guard: 0, fade: 0,
      hitR: queen ? 128 : 92, bodyR: queen ? 84 : 58, attack: 0, attackT: 0, shots: 0, homeX: W / 2, homeY: queen ? 215 : 190, aim: 0, moveT: 0,
    };
    this.emit({ type: "bossEnter", form: this.stage });
  }

  /* -------------------------------------------------------------------- firing */

  private shoot(dt: number) {
    if (this.finale > 0 || this.clearing > 0) return;
    this.missileCd = Math.max(0, this.missileCd - dt);
    this.fireCd -= dt;
    const p = this.player;
    const rate = this.hack > 0 ? 0.65 : 1;
    if (this.fireCd <= 0) {
      this.fireCd = [0.12, 0.115, 0.11, 0.105, 0.1][this.power] * rate;
      const n = [1, 2, 3, 4, 5][this.power];
      // Focus pulls the fan into a tight, boss-melting column.
      const fan = this.focus ? 0.12 : 1;
      const gap = this.focus ? 11 : 17;
      for (let i = 0; i < n; i++) {
        const k = i - (n - 1) / 2;
        const spread = n < 3 ? 0 : k * 62 * fan;
        this.launch(this.pBullets, p.x + k * gap, p.y - 34 + Math.abs(k) * 7, spread, -1020, 6, 0);
      }
      this.emit({ type: "shot", x: p.x, y: p.y - 34, power: this.power });
    }
    if (this.power >= 3 && this.missileCd <= 0) {
      this.missileCd = (this.power >= 4 ? 0.42 : 0.6) * rate;
      for (const s of [-1, 1]) {
        const m = this.launch(this.pBullets, p.x + s * 26, p.y + 4, s * 160, -420, 7, 0);
        if (m) {
          m.homing = true;
          m.dmg = 2;
        }
      }
      this.emit({ type: "missile", x: p.x, y: p.y });
    }
  }

  private launch(pool: Bullet[], x: number, y: number, vx: number, vy: number, r: number, kind: BulletKind) {
    const b = pool.find((item) => !item.alive);
    if (!b) return null;
    b.alive = true;
    b.x = x;
    b.y = y;
    b.vx = vx;
    b.vy = vy;
    b.r = r;
    b.kind = kind;
    b.grazed = b.homing = b.hacked = false;
    b.dmg = 1;
    b.age = b.turn = b.fuse = 0;
    return b;
  }

  /** Enemy shot by angle. Speed is scaled by difficulty here and nowhere else. */
  shot(x: number, y: number, angle: number, speed: number, kind: BulletKind = 1) {
    const v = speed * this.tune.speed;
    const r = kind === 3 ? 13 : kind === 2 ? 7 : 5;
    return this.launch(this.eBullets, x, y, Math.cos(angle) * v, Math.sin(angle) * v, r, kind);
  }

  aimAt(x: number, y: number) {
    return Math.atan2(this.player.y - y, this.player.x - x);
  }

  fan(x: number, y: number, n: number, spread: number, speed: number, kind: BulletKind = 1, base = this.aimAt(x, y)) {
    for (let i = 0; i < n; i++) this.shot(x, y, base + (i - (n - 1) / 2) * spread, speed, kind);
  }

  ring(x: number, y: number, n: number, speed: number, offset: number, kind: BulletKind = 2, turn = 0) {
    for (let i = 0; i < n; i++) {
      const b = this.shot(x, y, offset + (i / n) * Math.PI * 2, speed, kind);
      if (b) b.turn = turn;
    }
  }

  beam(x: number, y: number, warn: number, live: number, w = 26, owner = -1) {
    const l = this.lasers.find((q) => !q.alive);
    if (!l) return;
    l.alive = true;
    l.x = clamp(x, 16, W - 16);
    l.y = y;
    l.w = w;
    l.warn = l.warnMax = warn;
    l.live = live;
    l.owner = owner;
    this.emit({ type: "laserWarn", x: l.x });
  }

  summon(kind: Kind, x: number, y: number) {
    this.makeEnemy(kind, x, y, kind === "mite" ? "dive" : "drift");
  }

  /* ------------------------------------------------------------------- movement */

  private moveEnemies(dt: number) {
    const rate = this.tune.rate;
    const p = this.player;
    for (const e of this.enemies) {
      if (!e.alive) continue;
      e.t += dt;
      e.hit = Math.max(0, e.hit - dt);
      const px = e.x;
      if (e.kind === "mine") {
        e.y += e.vy * dt;
        e.x = e.originX + Math.sin(e.t * 0.8 + e.originX) * 22;
        const near = Math.hypot(p.x - e.x, p.y - e.y) < 105;
        e.charge = clamp(e.charge + (near ? dt / 0.55 : -dt), 0, 1);
        if (e.charge >= 1) {
          e.alive = false;
          this.ring(e.x, e.y, 10, 170, this.rng() * 6, 1);
          this.emit({ type: "burstShell", x: e.x, y: e.y });
        }
      } else if (e.kind === "turret") {
        if (e.t < 13) {
          if (e.y < 190) e.y += 150 * dt;
          else {
            e.x = e.originX + Math.sin(e.t * 0.9) * 40;
            e.fire -= dt;
            if (e.fire <= 0) {
              e.fire = (e.shots % 3 === 2 ? 1.5 : 0.5) * rate;
              e.shots += 1;
              this.fan(e.x, e.y + 34, 3, 0.2, 215);
            }
          }
        } else e.y -= 160 * dt;
      } else if (e.kind === "lancer") {
        const rest = 105;
        if (e.shots >= 3) e.y -= 190 * dt;
        else if (e.y < rest) e.y += 210 * dt;
        else {
          e.fire -= dt;
          if (e.charge > 0) {
            e.charge = Math.min(1, e.charge + dt / 1.05);
            if (e.charge >= 1) {
              e.charge = 0;
              e.shots += 1;
              e.fire = 1.25 * rate;
            }
          } else if (e.fire <= 0) {
            e.charge = 0.01;
            this.beam(e.x, e.y + 30, 1.05, 0.5, 24, e.id);
          } else if (e.fire < 0.95 * rate) e.x += clamp(p.x - e.x, -150 * dt, 150 * dt);
        }
      } else if (e.kind === "swooper") {
        e.x += e.vx * dt;
        e.y += (30 + Math.sin(e.t * 2.6) * 60) * dt;
        e.fire -= dt;
        if (e.fire <= 0 && e.shots < 2 && e.x > 30 && e.x < W - 30) {
          e.fire = 0.8 * rate;
          e.shots += 1;
          this.fan(e.x, e.y, 3, 0.22, 225);
        }
      } else {
        const lead = e.kind === "mite" ? 1.6 : 1;
        if (e.path === "arc") {
          e.y += e.vy * (e.kind === "mite" ? 0.75 : 1.1) * dt;
          e.x = e.originX + e.dir * (W - 120) * (0.5 - 0.5 * Math.cos(Math.min(Math.PI, Math.max(0, e.t - 0.5) * 0.75)));
        } else if (e.path === "dive") {
          e.y += e.vy * (e.y < 170 ? 0.55 : 1.15) * dt;
          if (e.y < p.y - 120) e.vx += clamp((p.x - e.x) * 2.2 - e.vx, -260 * dt, 260 * dt);
          e.x = clamp(e.x + e.vx * dt, 14, W - 14);
        } else {
          e.y += e.vy * dt;
          e.x = e.originX + Math.sin(e.t * 2.2 * lead + e.phase) * (e.kind === "mite" ? 12 : 34);
        }
        if (e.kind === "drone" && e.y > 20 && e.y < p.y - 160) {
          e.fire -= dt;
          if (e.fire <= 0) {
            e.fire = 1.9 * rate;
            this.fan(e.x, e.y + 14, this.stage >= 4 ? 2 : 1, 0.16, 205);
          }
        }
      }
      e.vx = e.kind === "swooper" || e.path === "dive" ? e.vx : (e.x - px) / dt;
      const gone =
        e.y > H + 70 || (e.y < -150 && e.t > 3) || (e.kind === "swooper" && e.t > 1.2 && (e.x < -130 || e.x > W + 130));
      if (gone) e.alive = false;
    }
  }

  private moveBoss(dt: number) {
    const b = this.boss;
    if (!b) return;
    b.hit = Math.max(0, b.hit - dt);
    b.fire = Math.max(0, b.fire - dt * 4);
    b.guard = Math.max(0, b.guard - dt);
    if (!b.alive) return;
    b.t += dt;
    const px = b.x;
    const enter = clamp(b.t / 2, 0, 1);
    if (enter < 1) {
      const ease = 1 - (1 - enter) ** 3;
      b.y = -240 + (b.homeY + 240) * ease;
      b.x = W / 2;
      return;
    }
    this.steerBoss(b, dt);
    b.vx = (b.x - px) / dt;

    const list = ATTACKS[b.form][Math.min(b.phase, ATTACKS[b.form].length - 1)];
    const a = list[b.attack % list.length];
    if (b.guard > 0) {
      b.charge = 0;
      return;
    }
    b.attackT += dt;
    const windup = a.wind * (this.diff === 2 ? 0.8 : 1);
    if (b.attackT < windup) {
      b.charge = b.attackT / windup;
      b.aim = this.aimAt(b.x, b.y);
      return;
    }
    b.charge = 0;
    const tt = b.attackT - windup;
    const every = a.every * this.tune.rate;
    while (b.shots * every <= tt && b.shots * every < a.dur) {
      a.fire(this, b, b.shots);
      b.shots += 1;
      b.fire = 1;
    }
    if (tt > a.dur + a.rest * this.tune.rate) {
      b.attack += 1;
      b.attackT = 0;
      b.shots = 0;
    }
  }

  private steerBoss(b: Boss, dt: number) {
    const t = b.t - 2;
    const glide = (x: number, y: number, k: number) => {
      b.x += (x - b.x) * Math.min(1, dt * k);
      b.y += (y - b.y) * Math.min(1, dt * k);
    };
    b.fade = Math.max(0, b.fade - dt * 2.4);
    if (b.form === 0) glide(W / 2 + Math.sin(t * 0.7) * 105, b.homeY + Math.sin(t * 1.3) * 14, 4);
    else if (b.form === 1) glide(W / 2 + Math.sin(t * 0.8) * 130, b.homeY + Math.sin(t * 1.6) * 46, 4);
    else if (b.form === 2) {
      b.moveT -= dt;
      if (b.moveT <= 0) {
        b.moveT = 2.6;
        b.homeX = clamp(b.homeX + (this.player.x > b.homeX ? 90 : -90), 150, W - 150);
      }
      glide(b.homeX, b.homeY, 3);
    } else if (b.form === 3) {
      b.moveT -= dt;
      const lunge = b.phase > 0 && b.charge > 0.2 && b.attack % 3 === 0;
      if (b.moveT <= 0) {
        b.moveT = 1.9;
        b.homeX = 130 + this.rng() * (W - 260);
      }
      glide(b.homeX, b.homeY + (lunge ? 130 : 0), lunge ? 5 : 2.6);
    } else if (b.form === 4) {
      b.moveT -= dt;
      if (b.moveT <= 0) {
        b.moveT = b.phase === 2 ? 2.6 : 3.8;
        b.x = 130 + this.rng() * (W - 260);
        b.y = b.homeY - 30 + this.rng() * 90;
        b.fade = 1;
      }
      b.y += Math.sin(t * 2) * 8 * dt;
    } else glide(W / 2 + Math.sin(t * 0.5) * (b.phase === 2 ? 45 : 75), b.homeY + Math.sin(t * 1.1) * 18, 3);
  }

  private target(x: number, y: number) {
    let best = 1e12;
    let tx = 0;
    let ty = 0;
    const consider = (ex: number, ey: number) => {
      if (ey < -20 || ey > y + 60) return;
      const d = (ex - x) ** 2 + (ey - y) ** 2;
      if (d < best) {
        best = d;
        tx = ex;
        ty = ey;
      }
    };
    for (const e of this.enemies) if (e.alive) consider(e.x, e.y);
    if (this.boss?.alive) consider(this.boss.x, this.boss.y);
    return best < 1e12 ? { x: tx, y: ty } : null;
  }

  private moveBullets(dt: number) {
    for (const b of this.pBullets) {
      if (!b.alive) continue;
      b.age += dt;
      if (b.homing && b.age > 0.12) {
        const goal = this.target(b.x, b.y);
        const cur = Math.atan2(b.vy, b.vx);
        let next = cur;
        if (goal) {
          const want = Math.atan2(goal.y - b.y, goal.x - b.x);
          next = cur + clamp(Math.atan2(Math.sin(want - cur), Math.cos(want - cur)), -7 * dt, 7 * dt);
        }
        const v = Math.min(820, Math.hypot(b.vx, b.vy) + 900 * dt);
        b.vx = Math.cos(next) * v;
        b.vy = Math.sin(next) * v;
        if (b.age > 2.6) b.alive = false;
      }
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      if (b.y < -70 || b.y > H + 60 || b.x < -60 || b.x > W + 60) b.alive = false;
    }
    for (const b of this.eBullets) {
      if (!b.alive) continue;
      b.age += dt;
      if (b.turn) {
        const c = Math.cos(b.turn * dt);
        const s = Math.sin(b.turn * dt);
        const vx = b.vx * c - b.vy * s;
        b.vy = b.vx * s + b.vy * c;
        b.vx = vx;
        b.turn *= 1 - dt * 0.5;
      }
      if (b.kind === 3) {
        b.fuse -= dt;
        if (b.fuse <= 0) {
          b.alive = false;
          this.ring(b.x, b.y, 12, 165, this.rng() * 6, 1);
          this.emit({ type: "burstShell", x: b.x, y: b.y });
          continue;
        }
      } else if (b.kind === 4 && b.fuse > 0) {
        // Shards coast to a stop, hang for a beat, then lock on.
        b.fuse -= dt;
        const k = Math.max(0, 1 - dt * 3.2);
        b.vx *= k;
        b.vy *= k;
        if (b.fuse <= 0) {
          const a = this.aimAt(b.x, b.y);
          const v = 300 * this.tune.speed;
          b.vx = Math.cos(a) * v;
          b.vy = Math.sin(a) * v;
        }
      }
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      if (b.y > H + 50 || b.y < -90 || b.x < -60 || b.x > W + 60) b.alive = false;
    }
  }

  private moveLasers(dt: number) {
    for (const l of this.lasers) {
      if (!l.alive) continue;
      if (l.owner >= 0) {
        const e = this.enemies[l.owner];
        if (!e.alive || e.kind !== "lancer") {
          l.alive = false;
          continue;
        }
        l.y = e.y + 30;
      }
      if (l.warn > 0) {
        l.warn -= dt;
        if (l.warn <= 0) this.emit({ type: "laserFire", x: l.x });
      } else {
        l.live -= dt;
        if (l.live <= 0) l.alive = false;
      }
    }
  }

  private movePicks(dt: number) {
    const pl = this.player;
    const reach = this.clearing > 0 || this.finale > 0 ? 2000 : 130;
    for (const p of this.picks) {
      if (!p.alive) continue;
      p.life -= dt;
      const dx = pl.x - p.x;
      const dy = pl.y - p.y;
      const d = Math.hypot(dx, dy) || 1;
      if (d < reach) {
        const v = reach > 1000 ? 900 : 380;
        p.x += (dx / d) * v * dt;
        p.y += (dy / d) * v * dt;
      } else p.y += 105 * dt;
      if (d < 34) {
        p.alive = false;
        if (p.kind === "power") {
          if (this.power < MAX_POWER) {
            this.power += 1;
            this.say(["", "2연장", "3연장", "4연장 + 유도탄", "5연장 + 유도탄"][this.power]);
          } else {
            this.add(2000);
            this.say(`무장 최대 +${Math.round(2000 * this.tune.score)}`);
          }
        } else if (p.kind === "bomb") {
          if (this.bombs < 6) {
            this.bombs += 1;
            this.say("폭탄 +1");
          } else {
            this.add(2000);
            this.say(`폭탄 최대 +${Math.round(2000 * this.tune.score)}`);
          }
        } else this.lives = Math.min(6, this.lives + 1);
        this.emit({ type: "pick", x: p.x, y: p.y, kind: p.kind });
      } else if (p.life <= 0 || p.y > H + 30) p.alive = false;
    }
  }

  private drop(x: number, y: number, kind: PickKind) {
    const p = this.picks.find((q) => !q.alive);
    if (!p) return;
    p.alive = true;
    p.x = clamp(x, 40, W - 40);
    p.y = y;
    p.kind = kind;
    p.life = 12;
  }

  /* ------------------------------------------------------------------ collision */

  private collide() {
    const boss = this.boss;
    for (const b of this.pBullets) {
      if (!b.alive || b.y < -40) continue;
      for (const e of this.enemies) {
        if (!e.alive || e.y < -40) continue;
        const rr = b.r + e.r;
        if ((b.x - e.x) ** 2 + (b.y - e.y) ** 2 < rr * rr) {
          b.alive = false;
          this.emit({ type: "hit", x: b.x, y: b.y, boss: false });
          this.damage(e, b.dmg);
          break;
        }
      }
      if (b.alive && boss?.alive && boss.fade < 0.5 && ((b.x - boss.x) * 0.74) ** 2 + (b.y - boss.y) ** 2 < boss.hitR ** 2) {
        b.alive = false;
        this.emit({ type: "hit", x: b.x, y: b.y, boss: true });
        this.hitBoss(b.dmg);
      }
    }

    if (this.finale > 0 || this.clearing > 0 || this.phase !== "play") return;
    const p = this.player;

    if (this.hack > 0) {
      for (const b of this.eBullets) {
        if (!b.alive || (b.x - p.x) ** 2 + (b.y - p.y) ** 2 > HACK_R * HACK_R) continue;
        b.alive = false;
        this.add(80);
        this.emit({ type: "convert", x: b.x, y: b.y });
        const a = Math.atan2(b.y - p.y, b.x - p.x);
        const m = this.launch(this.pBullets, b.x, b.y, Math.cos(a) * 260, Math.sin(a) * 260, 7, 0);
        if (m) {
          m.homing = m.hacked = true;
          m.dmg = 2;
        }
      }
    }

    if (this.inv > 0) return;
    for (const e of this.enemies) {
      if (e.alive && (p.x - e.x) ** 2 + (p.y - e.y) ** 2 < (SHIP_R + e.r * 0.6) ** 2) {
        this.damage(e, 10);
        return this.hurt();
      }
    }
    if (boss?.alive && boss.fade < 0.5 && (p.x - boss.x) ** 2 + (p.y - boss.y) ** 2 < boss.bodyR ** 2) return this.hurt();
    for (const l of this.lasers) {
      if (l.alive && l.warn <= 0 && p.y > l.y && Math.abs(p.x - l.x) < l.w / 2 + SHIP_R) return this.hurt();
    }
    for (const b of this.eBullets) {
      if (!b.alive) continue;
      const d = Math.hypot(p.x - b.x, p.y - b.y);
      if (d < SHIP_R + b.r * 0.8) {
        b.alive = false;
        return this.hurt();
      }
      if (!b.grazed && d < GRAZE_R + b.r) {
        b.grazed = true;
        this.graze += 1;
        this.add(60);
        this.charge(3.4);
        this.emit({ type: "graze", x: b.x, y: b.y });
      }
    }
  }

  private damage(e: Enemy, dmg: number) {
    e.hp -= dmg;
    e.hit = 0.08;
    if (e.hp > 0 || !e.alive) return;
    e.alive = false;
    this.kills += 1;
    this.chain = this.chainTimer > 0 ? this.chain + 1 : 1;
    this.chainTimer = 2;
    this.maxChain = Math.max(this.maxChain, this.chain);
    this.add(e.score * Math.min(8, 1 + Math.floor(this.chain / 4)));
    this.charge(e.kind === "turret" || e.kind === "lancer" ? 4 : 1.2);
    this.emit({ type: "kill", x: e.x, y: e.y, kind: e.kind, chain: this.chain });
    if (e.drop !== "none") this.drop(e.x, e.y, e.drop);
    if (e.kind === "mine") {
      for (const o of this.enemies) if (o.alive && (o.x - e.x) ** 2 + (o.y - e.y) ** 2 < 130 * 130) this.damage(o, 10);
      for (const b of this.eBullets) if (b.alive && (b.x - e.x) ** 2 + (b.y - e.y) ** 2 < 130 * 130) b.alive = false;
    }
  }

  private hitBoss(dmg: number) {
    const b = this.boss;
    if (!b?.alive) return;
    b.hit = 0.07;
    if (b.guard > 0 || b.t < 2) return;
    b.hp -= dmg;
    this.add(10 * dmg);
    this.charge(0.035 * dmg);
    const phases = ATTACKS[b.form].length;
    const next = Math.min(phases - 1, Math.floor((1 - Math.max(0, b.hp) / b.max) * phases));
    if (b.hp <= 0) return this.defeatBoss(b);
    while (b.broken < BREAKS && b.hp <= b.max * (1 - (b.broken + 1) / (BREAKS + 1))) {
      b.broken += 1;
      this.add(BREAK_SCORE);
      this.say(`부위 파괴 +${Math.round(BREAK_SCORE * this.tune.score).toLocaleString("ko-KR")}`);
      this.emit({ type: "bossBreak", x: b.x, y: b.y, form: b.form, n: b.broken });
    }
    if (next > b.phase) {
      b.phase = next;
      b.guard = 1.3;
      b.attack = b.attackT = b.shots = 0;
      this.clearShots(50);
      this.drop(b.x, b.y, this.power < MAX_POWER ? "power" : "bomb");
      this.emit({ type: "bossPhase", x: b.x, y: b.y, form: b.form });
    }
  }

  private defeatBoss(b: Boss) {
    b.alive = false;
    b.hp = 0;
    b.charge = 0;
    const last = this.stage >= STAGES.length - 1;
    this.add(last ? 60_000 : 12_000 + this.stage * 4000);
    this.clearShots(50);
    for (const e of this.enemies) e.alive = false;
    const bonus = this.graze * 100 + Math.round((this.kills / Math.max(1, this.spawned)) * 5000) + (this.missed ? 0 : 15_000) + this.bombs * 1000;
    this.tally = {
      kills: this.kills,
      total: Math.max(this.kills, this.spawned),
      graze: this.graze,
      // Shown as awarded, i.e. after the difficulty factor.
      noMiss: this.missed ? 0 : Math.round(15_000 * this.tune.score),
      bonus: Math.round(bonus * this.tune.score),
    };
    this.add(bonus);
    this.emit({ type: "bossBoom", x: b.x, y: b.y, form: b.form });
    if (last) {
      this.finale = FINALE_TIME;
      this.inv = FINALE_TIME + 1;
    } else {
      this.clearing = CLEAR_TIME;
      this.inv = CLEAR_TIME + 0.2;
      this.emit({ type: "clear" });
    }
  }

  private hurt() {
    if (this.tune.autoBomb && this.bombs > 0 && this.bombLock <= 0) {
      this.say("자동 폭탄");
      this.tryBomb();
      return;
    }
    const p = this.player;
    this.missed = true;
    this.lives -= 1;
    this.inv = 2.4;
    this.chain = 0;
    this.chainTimer = 0;
    this.bombs = Math.max(2, this.bombs);
    for (const b of this.eBullets) if ((b.x - p.x) ** 2 + (b.y - p.y) ** 2 < 230 * 230) b.alive = false;
    if (this.lives <= 0) {
      this.phase = "over";
      this.emit({ type: "over", x: p.x, y: p.y });
      return;
    }
    if (this.power > 0) {
      this.power -= 1;
      // The lost module floats back in from above, so a hit costs tempo rather than the run.
      if (this.power > 0) this.drop(W - p.x, 60, "power");
    }
    this.emit({ type: "hurt", x: p.x, y: p.y });
  }
}

/* -------------------------------------------------------------------- boss scripts */

const DOWN = Math.PI / 2;
const wall = (gap: number, speed: number) => (s: Sim, b: Boss, i: number) => {
  const hole = W / 2 + Math.sin(i * 1.25 + b.attack) * 150;
  for (let x = 24; x <= W - 24; x += 36) if (Math.abs(x - hole) > gap) s.shot(x, b.y + 20, DOWN, speed, 1);
};
const shell = (s: Sim, x: number, y: number, a: number, speed: number, fuse: number) => {
  const q = s.shot(x, y, a, speed, 3);
  if (q) q.fuse = fuse;
};
const shard = (s: Sim, x: number, y: number, a: number, speed: number, fuse: number) => {
  const q = s.shot(x, y, a, speed, 4);
  if (q) q.fuse = fuse;
};

/** ATTACKS[form][phase] = list cycled in order. Every boss reads differently and winds up before it hits hard. */
const ATTACKS: Attack[][][] = [
  // 0 Sand Crawler: drill bursts and sand spray. Teaches streaming.
  [
    [
      { wind: 0.6, dur: 2.2, every: 0.55, rest: 0.7, fire: (s, b) => s.fan(b.x, b.y + 60, 5, 0.22, 185) },
      { wind: 0.7, dur: 1.2, every: 0.6, rest: 0.9, fire: (s, b, i) => s.ring(b.x, b.y, 16, 130, i * 0.2) },
    ],
    [
      { wind: 0.7, dur: 3.4, every: 0.13, rest: 0.8, fire: (s, b, i) => { for (const k of [0, Math.PI]) s.shot(b.x, b.y, i * 0.27 + k, 165, 2); } },
      { wind: 0.5, dur: 1.8, every: 0.45, rest: 0.6, fire: (s, b, i) => s.fan(b.x, b.y + 60, i % 2 ? 6 : 7, 0.2, 205) },
      { wind: 0.7, dur: 0.6, every: 0.6, rest: 1, fire: (s, b) => s.ring(b.x, b.y, 22, 140, s.aimAt(b.x, b.y) + 0.14) },
    ],
  ],
  // 1 Cable Leviathan: whipping streams, cables dropping as beams.
  [
    [
      { wind: 0.6, dur: 3, every: 0.1, rest: 0.7, fire: (s, b, i) => { for (const k of [-1, 1]) s.shot(b.x + k * 70, b.y + 30, DOWN + Math.sin(i * 0.22) * 0.75 * k, 200, 1); } },
      { wind: 0.8, dur: 0.4, every: 0.5, rest: 1.8, fire: (s, b) => { for (const x of [60, 200, 340, 480]) s.beam(x + (b.attack % 4 === 1 ? 0 : 35), -40, 1.1, 0.5, 26); } },
      { wind: 0.4, dur: 1.4, every: 0.45, rest: 0.6, fire: (s, b) => s.fan(b.x, b.y + 40, 3, 0.16, 230, 2) },
    ],
    [
      { wind: 0.7, dur: 2.8, every: 0.7, rest: 1, fire: (s, b, i) => { s.beam(70 + i * 133, -40, 0.95, 0.4, 28); s.fan(b.x, b.y + 40, 3, 0.3, 190, 2); } },
      { wind: 0.6, dur: 3.2, every: 0.09, rest: 0.7, fire: (s, b, i) => { for (const k of [-1, 1]) s.shot(b.x + k * 80, b.y + 20, DOWN + Math.sin(i * 0.19) * 1.05 * k, 215, 1); } },
      { wind: 0.7, dur: 1.4, every: 0.7, rest: 0.8, fire: (s, b, i) => s.ring(b.x, b.y, 18, 150, i * 0.17, 2, i % 2 ? 0.5 : -0.5) },
    ],
  ],
  // 2 Siege Spider: shells that burst, then walls with one door.
  [
    [
      { wind: 0.9, dur: 1.8, every: 0.6, rest: 1.3, fire: (s, b, i) => shell(s, b.x + (i % 2 ? 60 : -60), b.y + 70, s.aimAt(b.x, b.y), 190, 1.5) },
      { wind: 0.5, dur: 1.6, every: 0.2, rest: 0.8, fire: (s, b, i) => s.fan(b.x + (i % 2 ? 50 : -50), b.y + 60, 2, 0.5, 235) },
    ],
    [
      { wind: 0.8, dur: 2.7, every: 0.9, rest: 1.1, fire: wall(74, 175) },
      { wind: 0.7, dur: 1.2, every: 0.6, rest: 1.2, fire: (s, b) => { for (const k of [-0.5, 0, 0.5]) shell(s, b.x, b.y + 70, DOWN + k, 210, 1.3); } },
    ],
    [
      { wind: 0.7, dur: 2.8, every: 0.7, rest: 0.8, fire: wall(68, 200) },
      { wind: 0.6, dur: 2.4, every: 0.8, rest: 1, fire: (s, b, i) => { shell(s, b.x + 70, b.y + 60, DOWN - 0.45, 220, 1.2); shell(s, b.x - 70, b.y + 60, DOWN + 0.45, 220, 1.2); s.fan(b.x, b.y + 60, 3 + (i % 2), 0.22, 230); } },
      { wind: 0.7, dur: 0.3, every: 0.5, rest: 1.6, fire: (s, b) => { s.beam(b.x - 130, b.y, 0.9, 0.6, 34); s.beam(b.x + 130, b.y, 0.9, 0.6, 34); s.beam(b.x, b.y, 0.9, 0.6, 34); } },
    ],
  ],
  // 3 Glacier Mantis: scythe arcs left then right, ice that hangs and locks on.
  [
    [
      { wind: 0.7, dur: 0.55, every: 0.035, rest: 0.5, fire: (s, b, i) => s.shot(b.x - 100, b.y + 20, 0.25 + i * 0.13, 240, 1) },
      { wind: 0.5, dur: 0.55, every: 0.035, rest: 0.9, fire: (s, b, i) => s.shot(b.x + 100, b.y + 20, Math.PI - 0.25 - i * 0.13, 240, 1) },
      { wind: 0.6, dur: 0.5, every: 0.5, rest: 1.7, fire: (s, b) => { for (let k = 0; k < 9; k++) shard(s, b.x, b.y, (k / 9) * Math.PI * 2, 420, 1.25 + k * 0.05); } },
    ],
    [
      { wind: 0.8, dur: 0.7, every: 0.03, rest: 0.6, fire: (s, b, i) => { s.shot(b.x - 100, b.y + 20, 0.2 + i * 0.12, 250, 1); s.shot(b.x + 100, b.y + 20, Math.PI - 0.2 - i * 0.12, 190, 1); } },
      { wind: 0.6, dur: 1.2, every: 0.6, rest: 1.7, fire: (s, b, i) => { for (let k = 0; k < 8; k++) shard(s, b.x, b.y, (k / 8) * Math.PI * 2 + i * 0.4, 460, 1.1 + k * 0.06); } },
      { wind: 0.5, dur: 1.5, every: 0.3, rest: 0.7, fire: (s, b, i) => s.fan(b.x, b.y + 50, 2 + (i % 3), 0.18, 260, 2) },
    ],
    [
      { wind: 0.7, dur: 1.5, every: 0.5, rest: 0.6, fire: (s, b, i) => { for (let k = 0; k < 13; k++) s.shot(b.x + (i % 2 ? 100 : -100), b.y, (i % 2 ? Math.PI - 0.2 - k * 0.2 : 0.2 + k * 0.2), 235, 1); } },
      { wind: 0.6, dur: 1.6, every: 0.4, rest: 1.5, fire: (s, b, i) => { for (let k = 0; k < 6; k++) shard(s, b.x, b.y, (k / 6) * Math.PI * 2 + i * 0.3, 500, 1 + k * 0.08); } },
      { wind: 0.7, dur: 1.4, every: 0.7, rest: 0.7, fire: (s, b, i) => s.ring(b.x, b.y, 24, 165, i * 0.13) },
    ],
  ],
  // 4 Canopy Mirage: blinks around, everything it throws curves.
  [
    [
      { wind: 0.5, dur: 2.1, every: 0.7, rest: 0.8, fire: (s, b, i) => s.ring(b.x, b.y, 16, 165, i * 0.2, 2, i % 2 ? 0.7 : -0.7) },
      { wind: 0.5, dur: 1.6, every: 0.16, rest: 0.7, fire: (s, b, i) => s.shot(b.x, b.y, b.aim + Math.sin(i * 0.9) * 0.5, 255, 1) },
    ],
    [
      { wind: 0.5, dur: 2.6, every: 0.12, rest: 0.7, fire: (s, b, i) => { for (let k = 0; k < 3; k++) { const q = s.shot(b.x, b.y, i * 0.21 + (k * Math.PI * 2) / 3, 185, 2); if (q) q.turn = 0.55; } } },
      { wind: 0.5, dur: 1.5, every: 0.5, rest: 0.8, fire: (s, b) => { for (const x of [b.x, W - b.x]) s.fan(x, b.y, 5, 0.2, 215); } },
    ],
    [
      { wind: 0.5, dur: 2.8, every: 0.7, rest: 0.6, fire: (s, b, i) => { s.ring(b.x, b.y, 14, 180, i * 0.3, 2, 0.75); s.ring(b.x, b.y, 14, 150, i * 0.3, 2, -0.75); } },
      { wind: 0.5, dur: 1.8, every: 0.45, rest: 0.8, fire: (s, b) => { for (const x of [b.x, W - b.x]) s.fan(x, b.y, 4, 0.24, 235); } },
      { wind: 0.4, dur: 1.2, every: 0.3, rest: 0.8, fire: (s, b, i) => { for (let k = 0; k < 4; k++) shard(s, b.x, b.y, i + (k / 4) * Math.PI * 2, 480, 0.9); } },
    ],
  ],
  // 5 Chaos Queen: quotes every boss before her, then stops being polite.
  [
    [
      { wind: 0.8, dur: 3, every: 0.12, rest: 0.8, fire: (s, b, i) => { for (let k = 0; k < 3; k++) s.shot(b.x, b.y, i * 0.17 + (k * Math.PI * 2) / 3, 175, 2); } },
      { wind: 0.7, dur: 1.8, every: 0.6, rest: 0.8, fire: (s, b) => s.fan(b.x, b.y + 70, 9, 0.15, 210) },
      { wind: 0.8, dur: 2.4, every: 0.8, rest: 1, fire: wall(72, 190) },
    ],
    [
      { wind: 0.8, dur: 2.4, every: 0.6, rest: 1, fire: (s, b, i) => { s.beam(80 + ((i * 211) % 380), -40, 0.95, 0.45, 30); s.fan(b.x, b.y + 70, 5, 0.22, 200, 2); } },
      { wind: 0.7, dur: 1.4, every: 0.7, rest: 1.2, fire: (s, b, i) => { for (let k = 0; k < 9; k++) shard(s, b.x, b.y, (k / 9) * Math.PI * 2 + i * 0.35, 480, 1.1 + k * 0.05); } },
      { wind: 0.7, dur: 2.1, every: 0.7, rest: 0.9, fire: (s, b, i) => s.ring(b.x, b.y, 22, 165, i * 0.14, 2, i % 2 ? 0.5 : -0.5) },
      { wind: 0.8, dur: 0.8, every: 0.8, rest: 1.2, fire: (s, b) => { for (const k of [-0.6, 0, 0.6]) shell(s, b.x, b.y + 70, DOWN + k, 225, 1.25); } },
    ],
    [
      { wind: 0.9, dur: 4.2, every: 0.1, rest: 0.8, fire: (s, b, i) => { for (let k = 0; k < 4; k++) s.shot(b.x, b.y, Math.sin(i * 0.045) * 3.4 + (k * Math.PI) / 2, 190, 2); if (i % 9 === 0) s.fan(b.x, b.y + 70, 3, 0.2, 250); } },
      { wind: 0.7, dur: 2.4, every: 0.8, rest: 0.8, fire: (s, b, i) => { wall(66, 215)(s, b, i); if (i === 1) s.beam(s.player.x, -40, 0.95, 0.5, 34); } },
      { wind: 0.7, dur: 2, every: 0.5, rest: 1.1, fire: (s, b, i) => { s.ring(b.x, b.y, 18, 190, i * 0.2, 2, i % 2 ? 0.8 : -0.8); if (i % 2 === 0) shell(s, b.x, b.y + 60, s.aimAt(b.x, b.y), 230, 1.1); } },
    ],
  ],
];
