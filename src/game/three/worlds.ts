import { abyss } from "./worlds/abyss";
import { clouds } from "./worlds/clouds";
import { city } from "./worlds/city";
import type { World, WorldOpts } from "./worlds/common";
import { core } from "./worlds/core";
import { desert } from "./worlds/desert";
import { ice } from "./worlds/ice";

export type { World } from "./worlds/common";

const WORLDS = [desert, abyss, city, ice, clouds, core];

/** Scrolling 3D environment for a stage. Call dispose() before dropping it. */
export function createWorld(stage: number, opts: WorldOpts): World {
  return WORLDS[Math.max(0, Math.min(WORLDS.length - 1, stage))](opts);
}
