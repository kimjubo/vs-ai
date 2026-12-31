/**
 * Shared contract between the simulation (engine.ts), the 3D view (three/view.ts)
 * and the model / world / audio modules.
 *
 * SIM SPACE   540 x 960 logical px, y grows DOWN the screen (toward the player).
 * WORLD SPACE three.js units. 30 px = 1 unit. Gameplay happens on the plane y = 0.
 *             +X = right, -Z = up the playfield (forward), +Y = toward the camera.
 *             Playfield = 18 wide (x -9..9) by 32 deep (z -16..16).
 */
export const W = 540;
export const H = 960;
export const PX = 30;
export const toX = (x: number) => (x - W / 2) / PX;
export const toZ = (y: number) => (y - H / 2) / PX;

export type Kind = "drone" | "turret" | "swooper" | "mite" | "mine" | "lancer";
export type PickKind = "power" | "bomb" | "life";

/** Everything loud or bright the sim wants shown/heard. x,y in SIM space. */
export type Fx =
  | { type: "shot"; x: number; y: number; power: number }
  | { type: "missile"; x: number; y: number }
  | { type: "hit"; x: number; y: number; boss: boolean }
  | { type: "kill"; x: number; y: number; kind: Kind; chain: number }
  | { type: "hurt"; x: number; y: number }
  | { type: "over"; x: number; y: number }
  | { type: "bomb"; x: number; y: number }
  | { type: "pick"; x: number; y: number; kind: PickKind }
  | { type: "graze"; x: number; y: number }
  | { type: "hackReady" }
  | { type: "hack"; x: number; y: number }
  | { type: "convert"; x: number; y: number }
  | { type: "hackEnd" }
  | { type: "extend" }
  | { type: "laserWarn"; x: number }
  | { type: "laserFire"; x: number }
  | { type: "burstShell"; x: number; y: number }
  | { type: "bossWarn"; form: number }
  | { type: "bossEnter"; form: number }
  | { type: "bossPhase"; x: number; y: number; form: number }
  /** A quarter of the hull is gone: piece n (1..3) breaks off. */
  | { type: "bossBreak"; x: number; y: number; form: number; n: number }
  | { type: "bossBoom"; x: number; y: number; form: number }
  | { type: "stage"; stage: number }
  | { type: "start" }
  | { type: "clear" }
  | { type: "win" }
  | { type: "ui" };
