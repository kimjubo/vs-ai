import type { Fx } from "./contract";
import { GameAudio } from "./audio";
import { rankOf, Sim, type Phase, type Tally } from "./sim";
import { INTRO, STAGES, type Difficulty } from "./stages";
import { View } from "./three/view";

/**
 * VS.AI. Glue between the simulation (sim.ts), the 3D view (three/view.ts), audio and input.
 * Rules live in sim.ts, stage scripts in stages.ts.
 */

export type { Phase, Tally };

export type Hud = {
  phase: Phase;
  score: number;
  best: number;
  lives: number;
  bombs: number;
  bossHp: number;
  bossPhase: number;
  bossName: string;
  sector: string;
  /** Pick-up / system toast. */
  toast: string;
  toastId: number;
  /** Stage title card during the opening calm. */
  card: boolean;
  brief: string;
  /** Boss alarm splash. */
  alarm: string;
  taunt: string;
  focus: boolean;
  chain: number;
  power: number;
  gauge: number;
  hack: boolean;
  stage: number;
  diff: Difficulty;
  tally: Tally | null;
  maxChain: number;
  rank: string;
  record: boolean;
};

const BEST_KEY = "vsai.best.v2";
const MUTE_KEY = "vsai.mute.v1";
const DIFF_KEY = "vsai.diff.v1";

export const INITIAL_HUD: Hud = {
  phase: "title", score: 0, best: 0, lives: 4, bombs: 3, bossHp: -1, bossPhase: 0, bossName: "", sector: STAGES[0].name, toast: "", toastId: 0,
  card: false, brief: "", alarm: "", taunt: "", focus: false, chain: 0, power: 0, gauge: 0, hack: false, stage: 1, diff: 1, tally: null,
  maxChain: 0, rank: "", record: false,
};

declare global {
  interface Window {
    __controlsTest?: {
      getYaw: () => number;
      getSpeed: () => number;
      getX: () => number;
      getY: () => number;
      setSteer?: (v: number) => void;
      setKeys?: (codes: string[]) => void;
    };
    __vsai?: { sim: Sim; step: (seconds: number) => void };
  }
}

function read(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* private mode */
  }
}

export class Shmup {
  private sim: Sim;
  private view: View;
  private audio: GameAudio;
  private raf = 0;
  private acc = 0;
  private last = 0;
  private running = true;
  private lastPhase: Phase = "title";

  private best = [0, 0, 0];
  private record = false;
  private muted = false;
  private reduceMotion = false;
  private touch = window.matchMedia("(pointer: coarse)").matches;
  /** Slow motion: seconds left (real time) and speed. */
  private slow = 0;
  private slowRate = 1;

  private pointerId: number | null = null;
  /** Second finger on the field: precision mode, the touch version of Shift. */
  private focusId: number | null = null;
  private grabX = 0;
  private grabY = 0;
  private held = new Set<string>();
  private pressed = new Set<string>();
  private steer = 0;
  private lastSpeed = 0;
  private lastSig = "";
  private watcher: ResizeObserver;

  constructor(
    private canvas: HTMLCanvasElement,
    private onHud: (h: Hud) => void,
  ) {
    this.reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.muted = read(MUTE_KEY) === "1";
    this.best = [0, 1, 2].map((d) => Number(read(`${BEST_KEY}.${d}`)) || 0);
    // Records from the 2D game carry over to the normal course.
    this.best[1] = Math.max(this.best[1], Number(read("vsai.best.v1")) || 0);
    this.audio = new GameAudio(this.muted);
    this.sim = new Sim(this.onFx);
    const saved = read(DIFF_KEY);
    if (saved === "0" || saved === "2") this.sim.diff = Number(saved) as Difficulty;
    this.view = new View(canvas, this.reduceMotion);

    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("blur", this.onBlur);
    document.addEventListener("visibilitychange", this.onHide);
    canvas.addEventListener("pointerdown", this.onPointerDown);
    canvas.addEventListener("pointermove", this.onPointerMove);
    canvas.addEventListener("pointerup", this.onPointerUp);
    canvas.addEventListener("pointercancel", this.onPointerUp);
    canvas.addEventListener("webglcontextlost", this.onLost);
    window.addEventListener("pointerup", this.onGesture);
    this.watcher = new ResizeObserver(() => this.view.resize());
    this.watcher.observe(canvas);
    this.attachProbe();
    this.emit(true);
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  destroy() {
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.watcher.disconnect();
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("blur", this.onBlur);
    document.removeEventListener("visibilitychange", this.onHide);
    this.canvas.removeEventListener("pointerdown", this.onPointerDown);
    this.canvas.removeEventListener("pointermove", this.onPointerMove);
    this.canvas.removeEventListener("pointerup", this.onPointerUp);
    this.canvas.removeEventListener("pointercancel", this.onPointerUp);
    this.canvas.removeEventListener("webglcontextlost", this.onLost);
    window.removeEventListener("pointerup", this.onGesture);
    delete window.__controlsTest;
    delete window.__vsai;
    this.audio.destroy();
    this.view.dispose();
  }

  /* ---------------------------------------------------------------- public API */

  isMuted() {
    return this.muted;
  }

  toggleMute() {
    this.muted = !this.muted;
    write(MUTE_KEY, this.muted ? "1" : "0");
    this.audio.setMuted(this.muted);
    return this.muted;
  }

  setDifficulty(d: Difficulty) {
    this.sim.diff = d;
    write(DIFF_KEY, String(d));
    this.audio.unlock();
    this.audio.play({ type: "ui" });
    this.emit(true);
  }

  start() {
    this.audio.unlock();
    this.record = false;
    this.release();
    this.sim.start();
    this.emit(true);
  }

  /** Continue from the stage that shot you down. */
  retry() {
    this.audio.unlock();
    this.record = false;
    this.release();
    this.sim.retry();
    this.emit(true);
  }

  backToTitle() {
    this.release();
    this.sim.toTitle();
    this.emit(true);
  }

  togglePause() {
    this.sim.togglePause();
    this.pointerId = null;
    this.focusId = null;
    this.emit(true);
  }

  tryBomb() {
    this.sim.tryBomb();
    this.emit(true);
  }

  tryHack() {
    this.sim.tryHack();
    this.emit(true);
  }

  /* --------------------------------------------------------------------- input */

  private release() {
    this.held.clear();
    this.pressed.clear();
    this.pointerId = null;
    this.focusId = null;
  }

  /** Any real gesture revives audio, e.g. after a phone call took the output away. */
  private onGesture = () => this.audio.resume();

  private onLost = () => {
    if (this.sim.phase === "play") this.togglePause();
  };

  private onKeyDown = (e: KeyboardEvent) => {
    this.audio.resume();
    const onControl = e.target instanceof HTMLButtonElement || e.target instanceof HTMLAnchorElement;
    if ((e.code === "Enter" || e.code === "NumpadEnter") && onControl) return;
    if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.code)) {
      // Let Space / Enter activate a focused menu button.
      if (onControl && this.sim.phase !== "play") return;
      e.preventDefault();
    }
    if (e.repeat) return;
    this.held.add(e.code);
    this.pressed.add(e.code);
  };

  private onKeyUp = (e: KeyboardEvent) => {
    this.held.delete(e.code);
  };

  private onBlur = () => this.release();

  private onHide = () => {
    if (document.hidden) {
      if (this.sim.phase === "play") this.togglePause();
      this.audio.suspend();
    } else this.audio.resume();
  };

  private local(e: PointerEvent) {
    const r = this.canvas.getBoundingClientRect();
    return this.view.toSim(e.clientX - r.left, e.clientY - r.top);
  }

  private onPointerDown = (e: PointerEvent) => {
    if (this.sim.phase !== "play" || e.button !== 0) return;
    if (this.pointerId !== null) {
      if (e.pointerType === "touch" && this.focusId === null) {
        this.focusId = e.pointerId;
        this.canvas.setPointerCapture(e.pointerId);
      }
      return;
    }
    const p = this.local(e);
    if (!p) return;
    this.pointerId = e.pointerId;
    this.grabX = this.sim.player.x - p.x;
    this.grabY = this.sim.player.y - p.y;
    this.canvas.setPointerCapture(e.pointerId);
  };

  private onPointerMove = (e: PointerEvent) => {
    if (e.pointerId !== this.pointerId || this.sim.phase !== "play") return;
    const p = this.local(e);
    if (!p) return;
    this.sim.place(p.x + this.grabX, p.y + this.grabY);
    // Re-anchor at the walls so reversing direction responds at once.
    this.grabX = this.sim.player.x - p.x;
    this.grabY = this.sim.player.y - p.y;
  };

  private onPointerUp = (e: PointerEvent) => {
    if (e.pointerId === this.pointerId) this.pointerId = null;
    if (e.pointerId === this.focusId) this.focusId = null;
  };

  private keys() {
    const on = (...codes: string[]) => (codes.some((c) => this.held.has(c)) ? 1 : 0);
    return {
      x: on("KeyD", "ArrowRight") - on("KeyA", "ArrowLeft") - this.steer,
      y: on("KeyS", "ArrowDown") - on("KeyW", "ArrowUp"),
      focus: this.focusId !== null || on("ShiftLeft", "ShiftRight") === 1,
    };
  }

  private handlePresses() {
    const hit = (...codes: string[]) => codes.some((c) => this.pressed.has(c));
    const phase = this.sim.phase;
    if (phase === "title" && hit("Enter", "Space")) this.start();
    else if (phase === "over" && hit("Enter")) this.retry();
    else if ((phase === "play" || phase === "pause") && hit("KeyP", "Escape")) this.togglePause();
    else if (phase === "play") {
      if (hit("Space", "KeyX")) this.tryBomb();
      if (hit("KeyE", "KeyC", "KeyZ")) this.tryHack();
    }
    this.pressed.clear();
  }

  private attachProbe() {
    window.__controlsTest = {
      getYaw: () => -Math.PI / 2,
      getSpeed: () => this.lastSpeed,
      getX: () => this.sim.player.x,
      getY: () => this.sim.player.y,
      setSteer: (v) => {
        this.steer = Math.max(-1, Math.min(1, v));
      },
      setKeys: (codes) => {
        this.held = new Set(codes);
      },
    };
    if (new URLSearchParams(location.search).has("debug")) {
      window.__vsai = {
        sim: this.sim,
        step: (s) => {
          for (let i = 0; i < s * 60; i++) this.sim.update(1 / 60, this.keys());
          this.emit(true);
        },
      };
    }
  }

  /* ---------------------------------------------------------------------- loop */

  private onFx = (fx: Fx) => {
    this.view?.onFx(fx);
    this.audio.play(fx);
    const buzz = (p: number | number[]) => {
      if (!this.reduceMotion) navigator.vibrate?.(p);
    };
    if (fx.type === "hurt") {
      this.slow = 0.22;
      this.slowRate = 0.12;
      buzz(60);
    } else if (fx.type === "bossPhase") {
      this.slow = 0.35;
      this.slowRate = 0.25;
      buzz(40);
    } else if (fx.type === "bossBoom") {
      this.slow = 1.1;
      this.slowRate = 0.25;
      buzz([40, 40, 120]);
    } else if (fx.type === "over") {
      this.commit();
      buzz([80, 40, 160]);
    } else if (fx.type === "win") this.commit();
    else if (fx.type === "bomb" || fx.type === "hack") buzz(30);
  };

  private commit() {
    const d = this.sim.diff;
    this.record = this.sim.score > this.best[d];
    if (!this.record) return;
    this.best[d] = this.sim.score;
    write(`${BEST_KEY}.${d}`, String(this.best[d]));
  }

  private frame = (now: number) => {
    if (!this.running) return;
    const real = Math.min(0.25, (now - this.last) / 1000);
    this.last = now;
    this.handlePresses();
    let dt = Math.min(0.05, real);
    if (this.slow > 0 && this.sim.phase === "play") {
      this.slow -= real;
      dt *= this.slowRate;
    }
    this.acc += dt;
    const px = this.sim.player.x;
    const step = 1 / 60;
    for (let guard = 0; this.acc >= step && guard < 5; guard++) {
      this.sim.update(step, this.keys());
      this.acc -= step;
    }
    this.lastSpeed = Math.abs(this.sim.player.x - px) / Math.max(dt, 0.001);
    const s = this.sim;
    this.audio.setScene({ playing: s.phase === "play", boss: !!s.boss?.alive, phase: s.boss?.phase ?? 0, hack: s.hack > 0, stage: s.stage });
    this.view.render(s, s.phase === "pause" ? 0 : dt, real);
    this.emit(false);
    this.raf = requestAnimationFrame(this.frame);
  };

  private emit(force: boolean) {
    const s = this.sim;
    const st = STAGES[s.stage];
    const b = s.boss;
    const done = s.phase === "over" || s.phase === "win";
    const calm = s.phase === "play" && s.clearing <= 0 && !b;
    const hud: Hud = {
      phase: s.phase,
      score: s.score,
      best: Math.max(this.best[s.diff], 0),
      lives: s.lives,
      bombs: s.bombs,
      bossHp: b?.alive ? Math.max(0, b.hp / b.max) : -1,
      bossPhase: b?.phase ?? 0,
      bossName: b ? st.boss : "",
      sector: st.name,
      toast: s.bannerT > 0 ? s.banner : "",
      toastId: s.bannerId,
      card: calm && s.time > 0.4 && s.time < INTRO - 0.6,
      brief: (this.touch && st.briefTouch) || st.brief,
      alarm: s.bossWarning ? st.boss : "",
      taunt: s.bossWarning || (b?.alive && b.t < 2.6) ? st.taunt : "",
      focus: s.focus,
      chain: s.chainTimer > 0 ? s.chain : 0,
      power: s.power,
      gauge: s.hack > 0 ? Math.max(0, s.hack / 5) * 100 : s.gauge,
      hack: s.hack > 0,
      stage: s.stage + 1,
      diff: s.diff,
      tally: s.clearing > 0 ? s.tally : null,
      maxChain: s.maxChain,
      rank: done ? rankOf(s.score) : "",
      record: done && this.record,
    };
    const sig = [
      hud.phase, hud.score, hud.lives, hud.bombs, hud.chain, hud.stage, hud.toast, hud.toastId, hud.card, hud.alarm, hud.taunt, hud.focus,
      Math.round(hud.bossHp * 100), hud.bossPhase, hud.power, Math.round(hud.gauge / 2), hud.hack, hud.diff, hud.tally ? 1 : 0, hud.best,
    ].join("|");
    if (!force && sig === this.lastSig && this.lastPhase === s.phase) return;
    this.lastSig = sig;
    this.lastPhase = s.phase;
    this.onHud(hud);
  }
}

