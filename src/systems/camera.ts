import * as THREE from 'three';
import { config } from '../config';

/**
 * Camera system: tee framing for M1 (the camera is static in M1). Drone follow
 * and fly-back arrive with M6 and will drive the same PerspectiveCamera.
 */

/** Applies `config.camera.initial` (pos / lookAt / fov) and the clip planes to `camera`. */
export function applyTeeFraming(camera: THREE.PerspectiveCamera): void {
  const { pos, lookAt, fov } = config.camera.initial;

  camera.fov = fov;
  camera.near = config.camera.nearM;
  camera.far = config.camera.farM;
  camera.position.set(pos[0], pos[1], pos[2]);
  camera.lookAt(lookAt[0], lookAt[1], lookAt[2]);
  camera.updateProjectionMatrix();
}

/** Creates the scene camera, already framed on the tee from config. */
export function createCamera(aspect: number): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(
    config.camera.initial.fov,
    aspect,
    config.camera.nearM,
    config.camera.farM,
  );
  applyTeeFraming(camera);
  return camera;
}
