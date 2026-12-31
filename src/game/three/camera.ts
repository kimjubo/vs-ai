import * as THREE from "three";

export const TILT = (27 * Math.PI) / 180;
export const FOV = 34;
const DIR = new THREE.Vector3(0, Math.cos(TILT), Math.sin(TILT));
const probe = new THREE.Vector3();

/**
 * Chase-ish camera looking down and forward. Pulls back until every corner of the
 * 18 x 32 playfield sits inside the central 9:16 column (or the full width on tall phones).
 */
export function fitCamera(cam: THREE.PerspectiveCamera, aspect: number) {
  cam.fov = FOV;
  cam.aspect = aspect;
  cam.updateProjectionMatrix();
  const limX = Math.min(1, 9 / 16 / aspect) * 0.995;
  let d = 60;
  let tz = 0;
  const place = () => {
    cam.position.copy(DIR).multiplyScalar(d);
    cam.position.z += tz;
    cam.lookAt(0, 0, tz);
    cam.updateMatrixWorld();
  };
  const ndc = (x: number, z: number) => probe.set(x, 0, z).project(cam);
  const bisect = (lo: number, hi: number, tooHigh: (v: number) => boolean) => {
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (tooHigh(mid)) hi = mid;
      else lo = mid;
    }
    return (lo + hi) / 2;
  };
  // For a given distance, pin the bottom edge just inside the frame: the player lives there.
  const pin = () => {
    tz = bisect(-20, 20, (v) => {
      tz = v;
      place();
      return ndc(0, 16).y > -0.93;
    });
    place();
  };
  d = bisect(35, 160, (v) => {
    d = v;
    pin();
    return Math.max(ndc(9, 16).x / limX, ndc(0, -16).y / 0.93) < 1;
  });
  pin();
  place();
  return { distance: d, targetZ: tz };
}
