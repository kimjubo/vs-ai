import * as THREE from "three";
import { mergeGeometries, toCreasedNormals } from "three/examples/jsm/utils/BufferGeometryUtils.js";

/**
 * Modelling kit. Models are built from code: primitives / extrusions placed by hand,
 * baked down to one mesh per material so a whole ship costs 2-4 draw calls.
 */

/** 0..1, set by the owner to flash the whole model white when hit. */
export type FlashUniform = { value: number };

export type HullOpts = {
  color?: THREE.ColorRepresentation;
  metalness?: number;
  roughness?: number;
  /** Fresnel edge light. Keeps silhouettes readable over any backdrop. */
  rim?: THREE.ColorRepresentation;
  rimPower?: number;
  rimStrength?: number;
  vertexColors?: boolean;
  map?: THREE.Texture | null;
  flash?: FlashUniform;
  /** Procedural panel lines + tone variation in object space. Higher = smaller panels; 0 = off. */
  panels?: number;
};

export function hull(o: HullOpts = {}) {
  const flash = o.flash ?? { value: 0 };
  const rim = { value: new THREE.Color(o.rim ?? "#f6f1e6") };
  const rimPower = { value: o.rimPower ?? 2.6 };
  const rimStrength = { value: o.rimStrength ?? 0.55 };
  const panels = { value: o.panels ?? 0 };
  const m = new THREE.MeshStandardMaterial({
    color: o.color ?? "#9aa3b5",
    metalness: o.metalness ?? 0.72,
    roughness: o.roughness ?? 0.38,
    vertexColors: o.vertexColors ?? false,
    map: o.map ?? null,
  });
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, { uFlash: flash, uRim: rim, uRimPower: rimPower, uRimStrength: rimStrength, uPanels: panels });
    s.vertexShader = s.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vObj;\nvarying vec3 vObjN;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvObj = position;\nvObjN = normal;");
    s.fragmentShader = s.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
uniform float uFlash; uniform vec3 uRim; uniform float uRimPower; uniform float uRimStrength; uniform float uPanels;
varying vec3 vObj; varying vec3 vObjN;
float kitHash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }`,
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
if (uPanels > 0.0) {
  vec3 an = abs(vObjN);
  vec2 q = an.y > an.x && an.y > an.z ? vObj.xz : (an.x > an.z ? vObj.zy : vObj.xy);
  q *= uPanels;
  q.x += floor(q.y) * 0.37;
  vec2 cell = floor(q); vec2 f = abs(fract(q) - 0.5);
  float line = smoothstep(0.44, 0.49, max(f.x, f.y));
  diffuseColor.rgb *= mix(0.82 + 0.3 * kitHash(cell), 0.34, line);
}`,
      )
      .replace(
        "#include <opaque_fragment>",
        `float kitRim = pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), uRimPower);
outgoingLight += uRim * kitRim * uRimStrength;
outgoingLight = mix(outgoingLight, vec3(1.6), uFlash);
#include <opaque_fragment>`,
      );
  };
  m.customProgramCacheKey = () => "kit-hull";
  return m;
}

/** Unlit emissive part. intensity > 1 blooms. */
export function glow(color: THREE.ColorRepresentation, intensity = 2.2) {
  const m = new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(intensity) });
  m.toneMapped = false;
  return m;
}

/** Additive, soft-looking energy surface (engine plumes, shields, halos). */
export function plasma(color: THREE.ColorRepresentation, intensity = 1.4, opacity = 0.6) {
  const m = new THREE.MeshBasicMaterial({
    color: new THREE.Color(color).multiplyScalar(intensity),
    transparent: true,
    opacity,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  m.toneMapped = false;
  return m;
}

type V3 = [number, number, number];

/** Place a geometry: scale, then rotate (euler XYZ, radians), then translate. Returns the same geometry. */
export function at(g: THREE.BufferGeometry, pos: V3 = [0, 0, 0], rot: V3 = [0, 0, 0], scale: V3 | number = 1) {
  const s: V3 = typeof scale === "number" ? [scale, scale, scale] : scale;
  g.applyMatrix4(
    new THREE.Matrix4().compose(
      new THREE.Vector3(...pos),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(...rot)),
      new THREE.Vector3(...s),
    ),
  );
  return g;
}

/** Copy mirrored across X = 0, winding fixed. */
export function mirrorX(g: THREE.BufferGeometry) {
  const c = (g.index ? g.toNonIndexed() : g.clone()) as THREE.BufferGeometry;
  c.applyMatrix4(new THREE.Matrix4().makeScale(-1, 1, 1));
  for (const name of Object.keys(c.attributes)) {
    const a = c.attributes[name];
    const n = a.itemSize;
    const arr = a.array as Float32Array;
    for (let i = 0; i < a.count; i += 3) {
      for (let k = 0; k < n; k++) {
        const t = arr[(i + 1) * n + k];
        arr[(i + 1) * n + k] = arr[(i + 2) * n + k];
        arr[(i + 2) * n + k] = t;
      }
    }
  }
  return c;
}

/** A flat outline in XZ (points are [x, z]) extruded up +Y with bevel: wings, fins, armour plates. Centred on y = 0. */
export function plate(points: [number, number][], thick: number, bevel = 0.04) {
  const shape = new THREE.Shape(points.map(([x, z]) => new THREE.Vector2(x, -z)));
  const g = new THREE.ExtrudeGeometry(shape, {
    depth: thick, bevelEnabled: bevel > 0, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 1, curveSegments: 8,
  });
  g.rotateX(-Math.PI / 2);
  g.translate(0, -thick / 2, 0);
  return g;
}

/** Bake many placed geometries into one hard-surface geometry. crease in radians. */
export function bake(parts: THREE.BufferGeometry[], crease = 0.6) {
  const flat = parts.map((p) => {
    const g = p.index ? p.toNonIndexed() : p.clone();
    for (const k of Object.keys(g.attributes)) if (k !== "position" && k !== "normal") g.deleteAttribute(k);
    if (!g.attributes.normal) g.computeVertexNormals();
    return g;
  });
  const m = mergeGeometries(flat, false);
  if (!m) throw new Error("bake: merge failed");
  return toCreasedNormals(m, crease);
}
