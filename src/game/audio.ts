import musicUrl from "../../public/audio/metal.wav?url";
import { W, type Fx, type Kind } from "./contract";

/*
 * metal.wav, as measured: 60.000 s = 42 bars of 4/4 at exactly 168 BPM, first beat on
 * sample 0, no drift, concert pitch, E minor. The riff plays one root per beat and
 * changes every 8 bars. Everything synthesised below is placed on that grid.
 */
const LOOP_STEPS = 42 * 16;
/** Semitones from E1 for each beat of the bar, by 8-bar section (bars 40-41 repeat the first). */
const RIFF = [
  [0, 0, 3, 0], // E E G E
  [0, 3, -2, 1], // E G D F
  [5, 3, 0, -2], // A G E D
  [0, 0, -4, -2], // E E C D
  [3, 0, -2, 0], // G E D E
];
const E1 = 41.203;
const semi = (n: number) => 2 ** (n / 12);
/** E minor pentatonic as semitones, any degree. */
const penta = (d: number) => [0, 3, 5, 7, 10][((d % 5) + 5) % 5] + 12 * Math.floor(d / 5);

const LOOKAHEAD = 0.2;
const MAX_VOICES = 26;
const MUSIC_GAIN = 0.34;

/** Per-stage colour: loop tone plus a quiet motif, so six passes over one loop differ. */
type Tint = {
  lp: number; // loop lowpass
  peak: number; // loop resonance centre
  gain: number; // loop resonance dB
  wave: OscillatorType; // motif / arp voice
  tone: number; // motif / arp filter
  mask: number; // 16 steps, bit n = step n
  motif: number[]; // pentatonic degrees above E4
};
const TINTS: Tint[] = [
  { lp: 11000, peak: 1000, gain: 0, wave: "square", tone: 1500, mask: 0b0000_0000_0000_0000, motif: [0] },
  { lp: 7600, peak: 420, gain: 2.5, wave: "triangle", tone: 2600, mask: 0b0001_0000_0100_0001, motif: [0, 2, 4, 3, 2, 1] },
  { lp: 10500, peak: 2400, gain: 3, wave: "square", tone: 1900, mask: 0b0100_0001_0001_0100, motif: [5, 4, 2, 4, 3] },
  { lp: 6200, peak: 700, gain: 3, wave: "sawtooth", tone: 1300, mask: 0b0001_0001_0001_0001, motif: [0, 1, 0, 3] },
  { lp: 9000, peak: 1500, gain: -4, wave: "triangle", tone: 3200, mask: 0b0100_1001_0010_0100, motif: [5, 7, 4, 6, 3, 5, 2] },
  { lp: 11000, peak: 3000, gain: 2.5, wave: "sawtooth", tone: 2000, mask: 0b0101_0101_0101_0101, motif: [0, 2, 1, 3, 2, 4, 3, 5] },
];

/** Boss layer patterns by density: x = hit, o = accent, . = rest. One bar of 16ths. */
const KICK = ["o...o...o...o...", "o...o..xo...o.x.", "o.xxo.x.o.xxo.xx", "oxx.oxx.oxx.oxxx"];
const BASS = ["o.x.o.x.o.x.o.x.", "o.xxo.xxo.xxo.xx", "o.xxoxxxo.xxoxxx", "oxxxoxxxoxxxoxxx"];
const HATS = ["................", "..x...x...x...x.", "..x...x...x.x.x.", "x.o.x.o.x.o.x.oo"];
const ARP = ["o.......x.......", "o..x..x.o..x..x.", "o.xxo.xxo.xxo.xx", "oxxxoxxxoxxxoxxx"];
/** Semitones above E4. The F (1) is the riff's own flat second. */
const ARP_NOTES = [
  [0, 7],
  [0, 7, 10, 12, 10, 7],
  [0, 7, 12, 10, 7, 13, 12, 7],
  [12, 7, 15, 12, 19, 13, 12, 7],
];

/** Minimum seconds between two sounds of the same type; anything denser is dropped. */
const GAP: Record<Fx["type"], number> = {
  shot: 0.07,
  missile: 0.12,
  hit: 0.055,
  kill: 0.035,
  hurt: 0.1,
  over: 0.5,
  bomb: 0.2,
  pick: 0.04,
  graze: 0.08,
  hackReady: 0.3,
  hack: 0.2,
  convert: 0.045,
  hackEnd: 0.2,
  extend: 0.2,
  laserWarn: 0.15,
  laserFire: 0.12,
  burstShell: 0.07,
  bossWarn: 0.5,
  bossEnter: 0.5,
  bossPhase: 0.3,
  bossBreak: 0.15,
  bossBoom: 0.4,
  stage: 0.3,
  start: 0.2,
  clear: 0.5,
  win: 0.5,
  ui: 0.04,
};
/** Under pressure the lowest number loses its voice first. */
const PRIO: Partial<Record<Fx["type"], number>> = {
  shot: 0,
  hit: 0,
  graze: 1,
  convert: 1,
  missile: 1,
  burstShell: 2,
  kill: 3,
};
const BIG_KILL: Record<Kind, boolean> = {
  drone: false,
  mite: false,
  swooper: false,
  turret: true,
  mine: true,
  lancer: true,
};

type Voice = {
  out: GainNode;
  chain: AudioNode[];
  sources: Set<AudioScheduledSourceNode>;
  prio: number;
  rate: number;
};
type Tone = {
  f: number;
  to?: number;
  dur: number;
  g: number;
  type?: OscillatorType;
  at?: number;
  attack?: number;
  /** Seconds at full level before the decay. */
  hold?: number;
};
type Noise = {
  f: number;
  to?: number;
  dur: number;
  g: number;
  type?: BiquadFilterType;
  q?: number;
  at?: number;
  attack?: number;
};
type Scene = { playing: boolean; boss: boolean; phase: number; hack: boolean; stage: number };

type Graph = {
  ctx: AudioContext;
  mute: GainNode;
  sfx: GainNode;
  drive: GainNode;
  verb: GainNode;
  duck: GainNode;
  loopIn: BiquadFilterNode;
  loopPeak: BiquadFilterNode;
  loopHigh: BiquadFilterNode;
  loopGain: GainNode;
  boss: GainNode;
  bass: BiquadFilterNode;
  arp: BiquadFilterNode;
  motif: BiquadFilterNode;
  motifGain: GainNode;
  shimmer: GainNode;
  noise: AudioBuffer;
};

export class GameAudio {
  private g: Graph | null = null;
  private muted: boolean;
  private dead = false;
  private everRan = false;
  private music: AudioBuffer | null = null;
  private loading = false;
  private loop: { src: AudioBufferSourceNode; gain: GainNode; t0: number; step: number } | null = null;
  private nextStep = 0;
  private motifIndex = 0;
  private scene: Scene = { playing: false, boss: false, phase: 0, hack: false, stage: 0 };
  private voices: Voice[] = [];
  private nextAt: Partial<Record<string, number>> = {};
  private shotFlip = false;
  private heat = 0;
  private heatAt = 0;
  private convertRun = 0;
  private convertAt = 0;

  constructor(muted: boolean) {
    this.muted = muted;
  }

  unlock() {
    if (this.dead) return;
    if (!this.g) {
      try {
        this.g = buildGraph(this.muted);
      } catch {
        this.g = null;
      }
    }
    if (!this.g) return;
    const { ctx } = this.g;
    // "interrupted" exists on iOS but not in the DOM types, so test for not-running.
    if (ctx.state !== "running" && ctx.state !== "closed") {
      try {
        void ctx.resume().catch(() => {});
      } catch {
        /* a later gesture retries */
      }
    }
    this.loadMusic();
  }

  /** Tab or app hidden: stop the clock, or the loop plays on in the background. */
  suspend() {
    const ctx = this.g?.ctx;
    if (ctx?.state === "running") void ctx.suspend().catch(() => {});
  }

  /** Back in view. Browsers that insist on a gesture get one from the next tap or key. */
  resume() {
    if (this.g) this.unlock();
  }

  setMuted(m: boolean) {
    if (m === this.muted) return;
    this.muted = m;
    if (!this.g) return;
    const now = this.g.ctx.currentTime;
    this.g.mute.gain.setTargetAtTime(m ? 0 : 1, now, 0.015);
    if (m) for (const v of [...this.voices]) this.steal(v, now);
  }

  setScene(s: Scene) {
    const old = this.scene;
    if (
      old.playing !== s.playing ||
      old.boss !== s.boss ||
      old.phase !== s.phase ||
      old.hack !== s.hack ||
      old.stage !== s.stage
    ) {
      const hackChanged = old.hack !== s.hack;
      this.scene = { playing: s.playing, boss: s.boss, phase: s.phase, hack: s.hack, stage: s.stage };
      this.applyScene(hackChanged);
    }
    this.pump();
  }

  play(fx: Fx) {
    const g = this.g;
    if (!g || this.muted || this.dead) return;
    if (g.ctx.state === "running") this.everRan = true;
    // The click that unlocks audio also fires "start" while the context is still resuming,
    // so let a few through; once it has run, a stopped clock would only pile sounds up.
    else if (this.everRan || g.ctx.state === "closed" || this.voices.length > 5) return;

    const now = g.ctx.currentTime;
    const key = fx.type === "kill" && BIG_KILL[fx.kind] ? "killBig" : fx.type;
    if (now < (this.nextAt[key] ?? 0)) return;
    this.nextAt[key] = now + GAP[fx.type];

    const x = "x" in fx ? fx.x : W / 2;
    try {
      this.sound(fx, x, now);
    } catch {
      /* never let a sound break the frame */
    }
  }

  destroy() {
    if (this.dead) return;
    this.dead = true;
    const g = this.g;
    if (!g) return;
    const now = g.ctx.currentTime;
    for (const v of [...this.voices]) this.steal(v, now);
    this.stopLoop(now);
    this.g = null;
    this.music = null;
    try {
      void g.ctx.close().catch(() => {});
    } catch {
      /* already closed */
    }
  }

  // ------------------------------------------------------------------ music

  private loadMusic() {
    if (this.loading || this.music || !this.g) return;
    this.loading = true;
    const { ctx } = this.g;
    fetch(musicUrl)
      .then((res) => {
        if (!res.ok) throw new Error(`music ${res.status}`);
        return res.arrayBuffer();
      })
      .then((raw) => ctx.decodeAudioData(raw))
      .then((buf) => {
        if (this.dead) return;
        this.music = buf;
        this.startLoop();
        this.applyScene(false);
      })
      .catch(() => {
        this.loading = false; // the next unlock retries; effects work without music
      });
  }

  private startLoop() {
    const g = this.g;
    if (!g || !this.music) return;
    const now = g.ctx.currentTime;
    this.stopLoop(now);
    const src = g.ctx.createBufferSource();
    const gain = g.ctx.createGain();
    src.buffer = this.music;
    src.loop = true;
    src.connect(gain);
    gain.connect(g.loopIn);
    const t0 = now + 0.03;
    src.start(t0);
    this.loop = { src, gain, t0, step: this.music.duration / LOOP_STEPS };
    this.nextStep = 0;
  }

  private stopLoop(now: number) {
    const old = this.loop;
    if (!old) return;
    this.loop = null;
    old.gain.gain.setTargetAtTime(0, now, 0.008);
    old.src.onended = () => {
      old.src.disconnect();
      old.gain.disconnect();
    };
    old.src.stop(now + 0.05);
  }

  private tint() {
    const n = TINTS.length;
    return TINTS[((Math.floor(this.scene.stage) % n) + n) % n];
  }

  private applyScene(hackChanged: boolean) {
    const g = this.g;
    if (!g) return;
    const { playing, boss, hack } = this.scene;
    const t = g.ctx.currentTime;
    const tint = this.tint();
    const to = (p: AudioParam, v: number, tau: number, at = t) => {
      p.cancelScheduledValues(at);
      p.setTargetAtTime(v, at, tau);
    };

    // Paused or in a menu the loop drops to a muffled murmur, as if through a wall.
    to(g.loopGain.gain, playing ? MUSIC_GAIN * (boss ? 0.9 : 1) : MUSIC_GAIN * 0.42, playing ? 0.09 : 0.18);
    to(g.loopPeak.frequency, tint.peak, 0.3);
    to(g.loopPeak.gain, tint.gain, 0.3);
    if (!playing) {
      to(g.loopIn.frequency, 340, 0.12);
      to(g.loopIn.Q, 0.5, 0.1);
      to(g.loopHigh.frequency, 20, 0.1);
    } else if (hack) {
      // Entering hack slams the filter shut, then lets it crawl open again.
      if (hackChanged) to(g.loopIn.frequency, 480, 0.05);
      const reopen = hackChanged ? t + 0.35 : t;
      g.loopIn.frequency.cancelScheduledValues(reopen);
      g.loopIn.frequency.setTargetAtTime(3000, reopen, 0.9);
      to(g.loopIn.Q, 6, 0.08);
      to(g.loopHigh.frequency, 150, 0.12);
    } else {
      to(g.loopIn.frequency, tint.lp, hackChanged ? 0.25 : 0.12);
      to(g.loopIn.Q, 0.5, 0.15);
      to(g.loopHigh.frequency, 20, 0.12);
    }
    to(g.boss.gain, playing && boss ? 1 : 0, boss ? 0.25 : 0.12);
    to(g.motifGain.gain, playing && !boss ? 1 : 0, 0.2);
    to(g.shimmer.gain, playing && hack ? 1 : 0, hack ? 0.12 : 0.3);
    g.arp.frequency.setTargetAtTime(tint.tone * (1 + 0.35 * this.density()), t, 0.2);
    g.motif.frequency.setTargetAtTime(tint.tone, t, 0.2);
  }

  private density() {
    return Math.max(0, Math.min(3, Math.floor(this.scene.phase) || 0));
  }

  /** Schedule every 16th that falls inside the lookahead, on the loop's own clock. */
  private pump() {
    const { g, loop } = this;
    if (!g || !loop || this.muted || !this.scene.playing || g.ctx.state !== "running") return;
    const now = g.ctx.currentTime;
    // After a pause or a long frame, skip what is already late instead of cramming it in.
    this.nextStep = Math.max(this.nextStep, Math.ceil((now + 0.005 - loop.t0) / loop.step), 0);
    for (;;) {
      const at = loop.t0 + this.nextStep * loop.step;
      if (at > now + LOOKAHEAD) return;
      this.step(g, this.nextStep % LOOP_STEPS, at, loop.step);
      this.nextStep += 1;
    }
  }

  private step(g: Graph, n: number, at: number, len: number) {
    const s = n % 16;
    const bar = Math.floor(n / 16);
    const root = RIFF[Math.floor(bar / 8) % RIFF.length][s >> 2];

    if (this.scene.boss) {
      const d = this.density();
      const hit = (p: string[]) => (p[d][s] === "o" ? 1 : p[d][s] === "x" ? 0.62 : 0);
      const kick = hit(KICK);
      if (kick) {
        this.tone(g.boss, at, { f: 150, to: 46, dur: 0.13, g: 0.2 * kick, type: "sine", attack: 0.002 });
        this.noise(g.boss, at, { f: 3200, dur: 0.012, g: 0.05 * kick, type: "bandpass", q: 0.8 });
      }
      const bass = hit(BASS);
      if (bass) {
        const f = E1 * 2 * semi(root);
        this.tone(g.bass, at, { f, dur: len * 1.05, g: 0.17 * bass, type: "sawtooth", attack: 0.004 });
        if (d >= 2) this.tone(g.bass, at, { f: f * 1.008, dur: len * 1.05, g: 0.11 * bass, type: "square", attack: 0.004 });
      }
      const hat = hit(HATS);
      if (hat) this.noise(g.boss, at, { f: 7600, dur: 0.035, g: 0.05 * hat, type: "highpass" });
      const arp = hit(ARP);
      if (arp) {
        const notes = ARP_NOTES[d];
        const f = E1 * 8 * semi(notes[(bar * 16 + s) % notes.length]);
        this.tone(g.arp, at, { f, dur: len * 1.5, g: 0.075 * arp, type: this.tint().wave, attack: 0.003 });
      }
      // A noise swell into every fourth bar, from the second phase on.
      if (d >= 1 && s === 0 && bar % 4 === 3) {
        this.noise(g.boss, at, { f: 700, to: 6500, dur: len * 16, g: 0.04, type: "bandpass", q: 1.2, attack: len * 15 });
      }
    } else {
      const tint = this.tint();
      if ((tint.mask >> s) & 1) {
        const deg = tint.motif[this.motifIndex++ % tint.motif.length];
        // Two bars on, two off: a colour in the background, not a melody to get sick of.
        if (bar % 4 < 2) {
          this.tone(g.motif, at, { f: E1 * 8 * semi(penta(deg)), dur: len * 2, g: 0.03, type: tint.wave, attack: 0.004 });
        }
      }
    }

    if (this.scene.hack && s % 2 === 0) {
      const deg = [10, 12, 14, 11, 13, 15, 12, 14][(n >> 1) % 8];
      this.tone(g.shimmer, at, { f: E1 * 8 * semi(penta(deg)), dur: len * 2.4, g: 0.026, type: "triangle", attack: 0.006 });
    }
  }

  private duckMusic(depth: number, hold: number, release: number) {
    const g = this.g;
    if (!g) return;
    const t = g.ctx.currentTime;
    const p = g.duck.gain;
    p.cancelScheduledValues(t);
    p.setTargetAtTime(depth, t, 0.015);
    p.setTargetAtTime(1, t + hold, release);
  }

  // ----------------------------------------------------------------- voices

  /** One sound event. Null when the pool is full of more important ones. */
  private voice(prio: number, x: number, opt: { verb?: number; drive?: boolean; vary?: number; gain?: number } = {}) {
    const g = this.g;
    if (!g) return null;
    const { ctx } = g;
    if (this.voices.length >= MAX_VOICES) {
      let victim = this.voices[0];
      for (const v of this.voices) if (v.prio < victim.prio) victim = v;
      if (victim.prio > prio) return null;
      this.steal(victim, ctx.currentTime);
    }
    const out = ctx.createGain();
    out.gain.value = opt.gain ?? 1;
    const chain: AudioNode[] = [out];
    let tail: AudioNode = out;
    if (typeof ctx.createStereoPanner === "function") {
      const pan = ctx.createStereoPanner();
      pan.pan.value = Math.max(-1, Math.min(1, (x - W / 2) / (W / 2))) * 0.6;
      out.connect(pan);
      chain.push(pan);
      tail = pan;
    }
    tail.connect(opt.drive ? g.drive : g.sfx);
    if (opt.verb) {
      const send = ctx.createGain();
      send.gain.value = opt.verb;
      tail.connect(send);
      send.connect(g.verb);
      chain.push(send);
    }
    const vary = opt.vary ?? 0.05;
    const v: Voice = { out, chain, sources: new Set(), prio, rate: 1 + (Math.random() * 2 - 1) * vary };
    this.voices.push(v);
    return v;
  }

  private release(v: Voice) {
    const i = this.voices.indexOf(v);
    if (i >= 0) this.voices.splice(i, 1);
  }

  /** Cut a voice short without a click; its sources clean up when they end. */
  private steal(v: Voice, now: number) {
    this.release(v);
    v.out.gain.setTargetAtTime(0, now, 0.006);
    for (const s of v.sources) s.stop(now + 0.04);
  }

  private track(src: AudioScheduledSourceNode, nodes: AudioNode[], dest: AudioNode | Voice, from: number, to: number) {
    const v = "chain" in dest ? dest : null;
    v?.sources.add(src);
    src.onended = () => {
      src.onended = null;
      src.disconnect();
      for (const n of nodes) n.disconnect();
      if (!v) return;
      v.sources.delete(src);
      if (v.sources.size === 0) {
        for (const n of v.chain) n.disconnect();
        this.release(v);
      }
    };
    src.start(from);
    src.stop(to);
  }

  private envelope(t: number, peak: number, dur: number, attack: number, hold: number) {
    const env = this.g!.ctx.createGain();
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(peak, t + attack);
    if (hold) env.gain.setValueAtTime(peak, t + attack + hold);
    env.gain.exponentialRampToValueAtTime(peak * 0.001, t + Math.max(dur, attack + hold + 0.005));
    return env;
  }

  private tone(dest: AudioNode | Voice, now: number, o: Tone) {
    const g = this.g;
    if (!g) return;
    const t = now + (o.at ?? 0);
    const rate = "chain" in dest ? dest.rate : 1;
    const osc = g.ctx.createOscillator();
    osc.type = o.type ?? "triangle";
    osc.frequency.setValueAtTime(o.f * rate, t);
    if (o.to) osc.frequency.exponentialRampToValueAtTime(o.to * rate, t + o.dur);
    const env = this.envelope(t, o.g, o.dur, o.attack ?? 0.003, o.hold ?? 0);
    osc.connect(env);
    env.connect("chain" in dest ? dest.out : dest);
    this.track(osc, [env], dest, t, t + o.dur + 0.02);
  }

  private noise(dest: AudioNode | Voice, now: number, o: Noise) {
    const g = this.g;
    if (!g) return;
    const t = now + (o.at ?? 0);
    const src = g.ctx.createBufferSource();
    src.buffer = g.noise;
    src.loop = true;
    src.loopStart = Math.random();
    const filter = g.ctx.createBiquadFilter();
    filter.type = o.type ?? "lowpass";
    filter.Q.value = o.q ?? 0.7;
    filter.frequency.setValueAtTime(o.f, t);
    if (o.to) filter.frequency.exponentialRampToValueAtTime(o.to, t + o.dur);
    const env = this.envelope(t, o.g, o.dur, o.attack ?? 0.002, 0);
    src.connect(filter);
    filter.connect(env);
    env.connect("chain" in dest ? dest.out : dest);
    this.track(src, [filter, env], dest, t, t + o.dur + 0.02);
  }

  /** A run of notes: E minor pentatonic degrees above E4, in tune with the music. */
  private notes(v: Voice, now: number, degrees: number[], gap: number, dur: number, g: number, type: OscillatorType = "square") {
    degrees.forEach((d, i) => {
      const f = E1 * 8 * semi(penta(d));
      const last = i === degrees.length - 1;
      this.tone(v, now, { f, dur: last ? dur * 2.6 : dur, g, type, at: i * gap });
      this.tone(v, now, { f: f * 2.003, dur: last ? dur * 2 : dur * 0.7, g: g * 0.35, type: "sine", at: i * gap });
    });
  }

  // ---------------------------------------------------------------- effects

  private sound(fx: Fx, x: number, now: number) {
    const prio = PRIO[fx.type] ?? 5;
    switch (fx.type) {
      case "shot": {
        // Two pitches alternate so a stream has a pulse; holding fire makes it recede.
        this.heat = this.heat * Math.exp(-(now - this.heatAt) / 1.5) + 1;
        this.heatAt = now;
        const v = this.voice(prio, x, { gain: 2 * (1 - 0.4 * Math.min(1, this.heat / 12)), vary: 0.06 });
        if (!v) return;
        this.shotFlip = !this.shotFlip;
        const f = this.shotFlip ? 1080 : 900;
        const p = Math.max(0, Math.min(5, fx.power));
        this.tone(v, now, { f, to: f * 0.42, dur: 0.05, g: 0.05, type: "triangle" });
        this.noise(v, now, { f: f * 2.2, to: f, dur: 0.03, g: 0.05, type: "bandpass", q: 1.6 });
        if (p >= 2) this.tone(v, now, { f: 210, to: 110, dur: 0.045, g: 0.018 + p * 0.004, type: "triangle" });
        return;
      }
      case "missile": {
        const v = this.voice(prio, x, { gain: 1.8 });
        if (!v) return;
        this.noise(v, now, { f: 500, to: 2400, dur: 0.2, g: 0.11, type: "bandpass", q: 1.4, attack: 0.05 });
        this.tone(v, now, { f: 340, to: 120, dur: 0.15, g: 0.05 });
        return;
      }
      case "hit": {
        const v = this.voice(prio, x, { vary: 0.12, gain: fx.boss ? 1.5 : 2 });
        if (!v) return;
        if (fx.boss) {
          // Lower than a normal hit, so it reads as armour rather than sparks.
          this.tone(v, now, { f: 190, to: 92, dur: 0.055, g: 0.08 });
          this.noise(v, now, { f: 1500, to: 500, dur: 0.035, g: 0.07, type: "bandpass", q: 1.2 });
        } else {
          this.tone(v, now, { f: 720, to: 380, dur: 0.025, g: 0.035 });
          this.noise(v, now, { f: 3000, dur: 0.022, g: 0.06, type: "bandpass", q: 1 });
        }
        return;
      }
      case "kill":
        return this.kill(fx.kind, fx.chain, x, now, prio);
      case "hurt": {
        this.duckMusic(0.35, 0.28, 0.25);
        const v = this.voice(prio, x, { drive: true, verb: 0.2 });
        if (!v) return;
        this.noise(v, now, { f: 5200, to: 500, dur: 0.05, g: 0.35, type: "highpass" });
        this.noise(v, now, { f: 2200, to: 120, dur: 0.3, g: 0.4 });
        this.tone(v, now, { f: 420, to: 90, dur: 0.34, g: 0.24, type: "sawtooth" });
        this.tone(v, now, { f: 110, to: 42, dur: 0.3, g: 0.4, type: "sine" });
        return;
      }
      case "over": {
        this.duckMusic(0.12, 1.3, 0.7);
        const v = this.voice(prio, x, { drive: true, verb: 0.45, vary: 0 });
        if (!v) return;
        this.noise(v, now, { f: 2600, to: 70, dur: 1.3, g: 0.45 });
        this.tone(v, now, { f: 330, to: 41, dur: 1.4, g: 0.2, type: "sawtooth" });
        this.tone(v, now, { f: 311, to: 39, dur: 1.4, g: 0.16, type: "sawtooth", at: 0.03 });
        this.tone(v, now, { f: 90, to: 30, dur: 1.1, g: 0.5, type: "sine" });
        return;
      }
      case "bomb": {
        this.duckMusic(0.25, 0.55, 0.4);
        const v = this.voice(prio, x, { drive: true, verb: 0.4 });
        if (!v) return;
        this.noise(v, now, { f: 5000, to: 1200, dur: 0.09, g: 0.5, type: "highpass" });
        this.noise(v, now, { f: 6500, to: 90, dur: 0.95, g: 0.55, at: 0.02 });
        this.tone(v, now, { f: 240, to: 45, dur: 0.5, g: 0.2, type: "sawtooth" });
        this.tone(v, now, { f: 120, to: 32, dur: 0.8, g: 0.65, type: "sine" });
        return;
      }
      case "pick": {
        const v = this.voice(prio, x, { verb: 0.18, vary: 0, gain: fx.kind === "bomb" ? 1 : 1.6 });
        if (!v) return;
        if (fx.kind === "power") this.notes(v, now, [2, 5, 8], 0.055, 0.08, 0.1);
        else if (fx.kind === "bomb") {
          this.notes(v, now, [0, 3], 0.075, 0.13, 0.13);
          this.tone(v, now, { f: 82.4, dur: 0.24, g: 0.2, type: "triangle" });
        } else this.notes(v, now, [3, 5, 8, 10], 0.07, 0.12, 0.11, "triangle");
        return;
      }
      case "graze": {
        const v = this.voice(prio, x, { vary: 0.04, gain: 2.2 });
        if (!v) return;
        this.tone(v, now, { f: 1980, to: 2350, dur: 0.035, g: 0.05, type: "sine", attack: 0.002 });
        this.noise(v, now, { f: 5200, dur: 0.018, g: 0.03, type: "bandpass", q: 2 });
        return;
      }
      case "hackReady": {
        const v = this.voice(prio, x, { verb: 0.3, vary: 0 });
        if (!v) return;
        this.notes(v, now, [5, 8, 5, 8], 0.075, 0.09, 0.1);
        this.tone(v, now, { f: 164.8, to: 329.6, dur: 0.32, g: 0.1, type: "sawtooth", attack: 0.1 });
        return;
      }
      case "hack": {
        this.duckMusic(0.5, 0.25, 0.3);
        const v = this.voice(prio, x, { verb: 0.5, vary: 0 });
        if (!v) return;
        this.tone(v, now, { f: 82, to: 1319, dur: 0.42, g: 0.15, type: "sawtooth", hold: 0.2 });
        this.tone(v, now, { f: 83, to: 1330, dur: 0.42, g: 0.09, type: "square", hold: 0.2 });
        this.noise(v, now, { f: 400, to: 7000, dur: 0.45, g: 0.24, type: "bandpass", q: 2, attack: 0.25 });
        this.tone(v, now, { f: 130, to: 38, dur: 0.5, g: 0.45, type: "sine" });
        for (let i = 0; i < 7; i++) {
          this.tone(v, now, { f: 659 * semi(penta(Math.floor(Math.random() * 10))), dur: 0.04, g: 0.07, type: "square", at: 0.1 + i * 0.045 });
        }
        return;
      }
      case "convert": {
        // Bullets turning friendly arrive in clusters: each one steps up the scale.
        this.convertRun = now - this.convertAt < 0.35 ? Math.min(9, this.convertRun + 1) : 0;
        this.convertAt = now;
        const v = this.voice(prio, x, { verb: 0.15, vary: 0.01, gain: 1.8 });
        if (!v) return;
        const f = 659 * semi(penta(this.convertRun));
        this.tone(v, now, { f, dur: 0.07, g: 0.055, type: "square" });
        this.tone(v, now, { f: f * 1.5, dur: 0.05, g: 0.03, type: "sine", at: 0.025 });
        return;
      }
      case "hackEnd": {
        const v = this.voice(prio, x, { verb: 0.3, vary: 0 });
        if (!v) return;
        this.tone(v, now, { f: 988, to: 110, dur: 0.32, g: 0.13, type: "sawtooth" });
        this.noise(v, now, { f: 5000, to: 300, dur: 0.3, g: 0.14, type: "bandpass", q: 1.5 });
        this.tone(v, now, { f: 82.4, dur: 0.18, g: 0.2, at: 0.28 });
        return;
      }
      case "extend": {
        const v = this.voice(prio, x, { verb: 0.35, vary: 0 });
        if (!v) return;
        this.notes(v, now, [0, 3, 5, 8, 10, 13], 0.075, 0.14, 0.13);
        return;
      }
      case "laserWarn": {
        const v = this.voice(prio, x, { vary: 0.02 });
        if (!v) return;
        this.tone(v, now, { f: 330, to: 990, dur: 0.6, g: 0.075, type: "sawtooth", attack: 0.12, hold: 0.36 });
        this.tone(v, now, { f: 336, to: 1016, dur: 0.6, g: 0.05, type: "square", attack: 0.12, hold: 0.36 });
        for (let i = 0; i < 3; i++) this.tone(v, now, { f: 1319, dur: 0.05, g: 0.07, type: "square", at: i * 0.18 });
        return;
      }
      case "laserFire": {
        const v = this.voice(prio, x, { drive: true, verb: 0.2, vary: 0.03 });
        if (!v) return;
        this.noise(v, now, { f: 6000, to: 1500, dur: 0.06, g: 0.3, type: "highpass" });
        this.tone(v, now, { f: 165, to: 110, dur: 0.55, g: 0.22, type: "sawtooth", hold: 0.25 });
        this.tone(v, now, { f: 168.5, to: 111, dur: 0.55, g: 0.18, type: "sawtooth", hold: 0.25 });
        this.noise(v, now, { f: 2600, to: 500, dur: 0.5, g: 0.22, type: "bandpass", q: 1 });
        this.tone(v, now, { f: 100, to: 40, dur: 0.25, g: 0.4, type: "sine" });
        return;
      }
      case "burstShell": {
        const v = this.voice(prio, x, { vary: 0.1, gain: 1.3 });
        if (!v) return;
        this.noise(v, now, { f: 3400, to: 600, dur: 0.1, g: 0.18, type: "bandpass", q: 0.9 });
        this.tone(v, now, { f: 420, to: 130, dur: 0.09, g: 0.12 });
        for (let i = 1; i < 4; i++) this.noise(v, now, { f: 4200, dur: 0.014, g: 0.08, type: "bandpass", q: 2, at: 0.03 * i });
        return;
      }
      case "bossWarn": {
        // Low two-note alarm on E and F, three times.
        this.duckMusic(0.45, 1.3, 0.4);
        const v = this.voice(prio, x, { drive: true, verb: 0.35, vary: 0 });
        if (!v) return;
        for (let i = 0; i < 3; i++) {
          const at = i * 0.5;
          this.tone(v, now, { f: 164.8, dur: 0.24, g: 0.17, type: "sawtooth", at, attack: 0.01, hold: 0.16 });
          this.tone(v, now, { f: 82.4, dur: 0.24, g: 0.2, type: "square", at, attack: 0.01, hold: 0.16 });
          this.tone(v, now, { f: 174.6, dur: 0.24, g: 0.17, type: "sawtooth", at: at + 0.24, attack: 0.01, hold: 0.16 });
        }
        this.noise(v, now, { f: 160, to: 70, dur: 1.5, g: 0.45, attack: 0.4 });
        return;
      }
      case "bossEnter": {
        this.duckMusic(0.35, 0.6, 0.5);
        const v = this.voice(prio, x, { drive: true, verb: 0.5, vary: 0.02 });
        if (!v) return;
        const low = semi(-(fx.form % 6) * 0.6);
        this.noise(v, now, { f: 3000, to: 80, dur: 0.9, g: 0.4 });
        this.tone(v, now, { f: 110 * low, to: 30, dur: 1, g: 0.6, type: "sine" });
        this.tone(v, now, { f: 82.4 * low, to: 58 * low, dur: 1.1, g: 0.2, type: "sawtooth", attack: 0.05, hold: 0.4 });
        this.tone(v, now, { f: 87.3 * low, to: 61 * low, dur: 1.1, g: 0.16, type: "sawtooth", attack: 0.05, hold: 0.4 });
        return;
      }
      case "bossPhase": {
        this.duckMusic(0.4, 0.35, 0.3);
        const v = this.voice(prio, x, { drive: true, verb: 0.4 });
        if (!v) return;
        this.noise(v, now, { f: 4800, to: 900, dur: 0.07, g: 0.4, type: "highpass" });
        this.noise(v, now, { f: 2400, to: 100, dur: 0.55, g: 0.4 });
        this.tone(v, now, { f: 130, to: 38, dur: 0.5, g: 0.5, type: "sine" });
        this.tone(v, now, { f: 165, to: 660, dur: 0.6, g: 0.11, type: "sawtooth", at: 0.12, attack: 0.3 });
        return;
      }
      case "bossBreak": {
        // Metal tearing: a crack, a low thump, then a bent beam groaning as the piece falls away.
        this.duckMusic(0.55, 0.25, 0.25);
        const v = this.voice(prio, x, { drive: true, verb: 0.45 });
        if (!v) return;
        this.noise(v, now, { f: 5600, to: 1100, dur: 0.09, g: 0.42, type: "highpass" });
        this.noise(v, now, { f: 2000, to: 120, dur: 0.45, g: 0.38, at: 0.03 });
        this.tone(v, now, { f: 150, to: 42, dur: 0.35, g: 0.5, type: "sine" });
        this.tone(v, now, { f: 540, to: 190, dur: 0.5, g: 0.1, type: "sawtooth", at: 0.08 });
        this.tone(v, now, { f: 571, to: 176, dur: 0.55, g: 0.08, type: "square", at: 0.1 });
        return;
      }
      case "bossBoom": {
        // Three cracks close together, then the floor drops out.
        this.duckMusic(0.12, 1.1, 0.7);
        const v = this.voice(prio + 1, x, { drive: true, verb: 0.6 });
        if (!v) return;
        const size = fx.form % 6 === 5 ? 1.35 : 1;
        for (const [at, g] of [[0, 0.4], [0.14, 0.3], [0.31, 0.36]]) {
          this.noise(v, now, { f: 5200, to: 900, dur: 0.08, g, type: "highpass", at });
          this.noise(v, now, { f: 2600, to: 160, dur: 0.24, g: g * 1.1, at });
          this.tone(v, now, { f: 190, to: 50, dur: 0.2, g: g * 1.1, type: "sine", at });
        }
        this.noise(v, now, { f: 3600, to: 50, dur: 1.7 * size, g: 0.6, at: 0.5 });
        this.tone(v, now, { f: 105, to: 26, dur: 1.5 * size, g: 0.8, type: "sine", at: 0.5 });
        this.tone(v, now, { f: 220, to: 36, dur: 0.9 * size, g: 0.2, type: "sawtooth", at: 0.5 });
        for (let i = 0; i < 8; i++) {
          this.noise(v, now, { f: 1200 + Math.random() * 3200, dur: 0.05, g: 0.13, type: "bandpass", q: 3, at: 0.8 + Math.random() * 1.1 });
        }
        return;
      }
      case "stage": {
        const v = this.voice(prio, x, { verb: 0.4, vary: 0 });
        if (!v) return;
        this.noise(v, now, { f: 400, to: 5200, dur: 0.42, g: 0.16, type: "bandpass", q: 1.2, attack: 0.36 });
        this.tone(v, now, { f: 130, to: 41, dur: 0.6, g: 0.45, type: "sine", at: 0.38 });
        this.notes(v, now, [0, 3, 5], 0.09, 0.16, 0.11);
        return;
      }
      case "start": {
        this.startLoop(); // drop in from bar one, not wherever the menu murmur had got to
        const v = this.voice(prio, x, { verb: 0.3, vary: 0 });
        if (!v) return;
        this.notes(v, now, [3, 5], 0.06, 0.1, 0.12);
        this.noise(v, now, { f: 300, to: 3600, dur: 0.4, g: 0.2, type: "bandpass", q: 1, attack: 0.12 });
        this.tone(v, now, { f: 120, to: 41, dur: 0.4, g: 0.4, type: "sine" });
        return;
      }
      case "clear": {
        this.duckMusic(0.5, 0.6, 0.4);
        const v = this.voice(prio, x, { verb: 0.4, vary: 0 });
        if (!v) return;
        this.notes(v, now, [0, 3, 5, 8], 0.09, 0.16, 0.13);
        this.tone(v, now, { f: 82.4, dur: 0.7, g: 0.24, at: 0.27, hold: 0.2 });
        return;
      }
      case "win": {
        this.duckMusic(0.25, 1.6, 0.6);
        const v = this.voice(prio, x, { verb: 0.5, vary: 0 });
        if (!v) return;
        this.notes(v, now, [0, 3, 5, 3, 5, 8, 10], 0.13, 0.2, 0.14);
        for (const [f, at] of [[82.4, 0], [98, 0.39], [73.4, 0.65], [82.4, 0.78]]) {
          this.tone(v, now, { f, dur: at === 0.78 ? 1.3 : 0.3, g: 0.24, at, hold: at === 0.78 ? 0.4 : 0.1 });
        }
        for (const d of [0, 3, 5]) {
          this.tone(v, now, { f: E1 * 8 * semi(penta(d)), dur: 1.4, g: 0.07, type: "sawtooth", at: 0.78, attack: 0.02, hold: 0.3 });
        }
        return;
      }
      case "ui": {
        const v = this.voice(prio, x, { vary: 0.01, gain: 2 });
        if (!v) return;
        this.tone(v, now, { f: 659, to: 784, dur: 0.05, g: 0.1 });
        this.noise(v, now, { f: 3600, dur: 0.012, g: 0.06, type: "bandpass", q: 1.5 });
        return;
      }
      default: {
        const unheard: never = fx;
        return unheard;
      }
    }
  }

  private kill(kind: Kind, chain: number, x: number, now: number, prio: number) {
    const c = Math.max(0, Math.min(24, chain));
    const up = semi((c / 24) * 5); // a long chain lifts kills by a fourth, no further
    const big = BIG_KILL[kind];
    const v = this.voice(prio + (big ? 1 : 0), x, { drive: big, verb: big ? 0.22 : 0.06, vary: 0.07 });
    if (!v) return;
    if (big) {
      const low = kind === "mine" ? 0.8 : 1;
      this.noise(v, now, { f: 4200, to: 900, dur: 0.045, g: 0.24, type: "highpass" });
      this.noise(v, now, { f: 2200 * up, to: 120, dur: 0.3, g: 0.34 });
      this.tone(v, now, { f: 230 * up * low, to: 55 * low, dur: 0.24, g: 0.34, type: "sine" });
      this.tone(v, now, { f: 260 * up * low, to: 80, dur: 0.16, g: 0.09, type: "sawtooth" });
    } else {
      const f = (kind === "mite" ? 760 : kind === "swooper" ? 600 : 520) * up;
      this.noise(v, now, { f: 3400 * up, to: 240, dur: 0.12, g: 0.26 });
      this.tone(v, now, { f, to: f * 0.22, dur: 0.1, g: 0.17 });
      if (kind !== "mite") this.tone(v, now, { f: 170, to: 70, dur: 0.09, g: 0.16, type: "sine" });
    }
    // From a chain of three, a small bell climbs the scale over the blast.
    if (c >= 3) {
      const f = 659 * semi(penta(Math.min(8, Math.floor(c / 3) - 1)));
      this.tone(v, now, { f: f / v.rate, dur: 0.11, g: 0.045, type: "sine", at: 0.015 });
    }
  }
}

// -------------------------------------------------------------------- graph

function buildGraph(muted: boolean): Graph | null {
  const Ctx =
    typeof window === "undefined"
      ? undefined
      : (window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext);
  if (!Ctx) return null;
  const ctx = new Ctx();
  const gain = (v: number, to: AudioNode) => {
    const n = ctx.createGain();
    n.gain.value = v;
    n.connect(to);
    return n;
  };
  const filter = (type: BiquadFilterType, f: number, q: number, to: AudioNode) => {
    const n = ctx.createBiquadFilter();
    n.type = type;
    n.frequency.value = f;
    n.Q.value = q;
    n.connect(to);
    return n;
  };

  // Output: compressor for glue, then a soft ceiling that cannot exceed 0.95.
  const ceiling = ctx.createWaveShaper();
  ceiling.curve = softCurve(2, 0.6, 0.95);
  ceiling.connect(ctx.destination);
  const mute = gain(muted ? 0 : 1, ceiling);
  const trim = gain(0.5, mute); // the curve's input spans +-2, so undo that here
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -12;
  comp.knee.value = 10;
  comp.ratio.value = 5;
  comp.attack.value = 0.004;
  comp.release.value = 0.16;
  comp.connect(trim);

  const sfx = gain(0.8, comp);
  const shaper = ctx.createWaveShaper();
  shaper.curve = softCurve(2, 0.25, 0.8);
  shaper.connect(sfx);
  const drive = gain(0.6, shaper);

  const room = ctx.createConvolver();
  room.buffer = impulse(ctx, 1.1);
  room.connect(sfx);
  const verb = gain(0.5, room);

  const duck = gain(1, comp);
  const loopGain = gain(0, duck);
  const loopHigh = filter("highpass", 20, 0.5, loopGain);
  const loopPeak = filter("peaking", 1000, 0.8, loopHigh);
  const loopIn = filter("lowpass", 340, 0.5, loopPeak);

  // Dotted-eighth echo shared by the arp, the stage motif and the hack shimmer.
  const echo = ctx.createDelay(1);
  echo.delayTime.value = (60 / 168) * 0.75;
  const back = gain(0.32, echo);
  echo.connect(back);
  const wet = gain(0.35, duck);
  echo.connect(wet);

  const boss = gain(0, duck);
  const bass = filter("lowpass", 620, 2, boss);
  const arpOut = gain(1, boss);
  arpOut.connect(echo);
  const arp = filter("lowpass", 1500, 1.5, arpOut);
  const motifGain = gain(0, duck);
  motifGain.connect(echo);
  const motif = filter("lowpass", 1500, 1, motifGain);
  const shimmer = gain(0, duck);
  shimmer.connect(echo);

  const noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
  const d = noise.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;

  return { ctx, mute, sfx, drive, verb, duck, loopIn, loopPeak, loopHigh, loopGain, boss, bass, arp, motif, motifGain, shimmer, noise };
}

/** Linear up to `knee`, then eases toward `max`. Input -1..1 stands for -span..span. */
function softCurve(span: number, knee: number, max: number) {
  const n = 2049;
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = ((i / (n - 1)) * 2 - 1) * span;
    const a = Math.abs(x);
    const y = a <= knee ? a : knee + (max - knee) * Math.tanh((a - knee) / (max - knee));
    curve[i] = Math.sign(x) * y;
  }
  return curve;
}

/** Short dark room, generated instead of loaded. */
function impulse(ctx: AudioContext, dur: number) {
  const len = Math.floor(ctx.sampleRate * dur);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    let low = 0;
    for (let i = 0; i < len; i++) {
      const k = i / len;
      low += (Math.random() * 2 - 1 - low) * (0.6 - 0.5 * k);
      d[i] = low * (1 - k) ** 3;
    }
  }
  return buf;
}
