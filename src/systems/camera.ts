import * as THREE from 'three';
import { config } from '../config';
import type { LaunchParams } from './ballistics';
import { aimForward, aimRight, aimUp, computeArcFraming, type ArcFraming } from './arc-preview';

/**
 * Camera system: tee framing (M1) + the M4.5 interim arc-preview rig. Drone
 * follow and animated fly-back arrive with M6 and will supersede the preview.
 *
 * M4.5 INTERIM — arc preview (TEMPORARY; M6's drone follow replaces it):
 *   - READY / SWING: the camera sits at `config.camera.initial` (tee framing).
 *   - FLIGHT enter (flying shots only): `previewArc(plan)` asks
 *     systems/arc-preview.ts for the framing that fits the closed-form arc from
 *     the FIXED tee position, then eases orientation + FOV from the tee framing
 *     to it over `camera.arcPreview.transitionMs` (inOutCubic). The position
 *     never moves; once settled the camera is static for the rest of the shot
 *     (FLIGHT → ROLL → RESULT) — no per-frame follow.
 *   - READY: `cutToTee()` snaps straight back to the tee framing (instant cut,
 *     matching M4's instant re-tee/reset).
 *   - MISS never calls previewArc (and previewArc no-ops on !hasFlight); SWING
 *     leaves the camera untouched; `camera.arcPreview.enabled: false` disables
 *     the whole preview (old M4 static camera).
 *   - A viewport resize while the preview is active recomputes the target for
 *     the new aspect (portrait phones bind horizontally, so a stale landscape
 *     framing would crop a slice).
 */

const DEG_TO_RAD = Math.PI / 180;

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

export interface CameraRig {
  readonly camera: THREE.PerspectiveCamera;
  /**
   * M4.5 interim arc preview: starts the eased tee → arc pan/zoom for a flying
   * shot (called once at FLIGHT enter). No-op when disabled or for MISS/no flight.
   */
  previewArc(plan: LaunchParams): void;
  /** Advances the eased transition by `dt` seconds. Call once per rendered frame; allocation-free. */
  update(dt: number): void;
  /** Instant cut back to the tee framing (READY / R abort / boot). */
  cutToTee(): void;
  /** Applies a new viewport aspect; retargets an active arc preview so a resize mid-flight still fits. */
  setAspect(aspect: number): void;
}

/** Cubic in-out easing on t ∈ [0, 1] (same curve as the planned M6 fly-back and camera.flyBack.easing). */
function easeInOutCubic(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  if (t < 0.5) return 4 * t * t * t;
  const u = -2 * t + 2;
  return 1 - (u * u * u) / 2;
}

type RigMode = 'tee' | 'transition' | 'arc';

/** Creates the scene camera + its M4.5 arc-preview transition state. */
export function createCameraRig(aspect: number): CameraRig {
  const camera = createCamera(aspect);

  // Scratch objects allocated once at boot — the transition never allocates per frame.
  const rightVec = new THREE.Vector3();
  const upVec = new THREE.Vector3();
  const forwardVec = new THREE.Vector3();
  const backVec = new THREE.Vector3();
  const basis = new THREE.Matrix4();
  const startQuat = new THREE.Quaternion();
  const targetQuat = new THREE.Quaternion();

  let mode: RigMode = 'tee';
  /** Launch plan of the shot whose arc framing is active (null on the tee). */
  let activePlan: LaunchParams | null = null;
  let startFov = config.camera.initial.fov;
  let targetFov = config.camera.initial.fov;
  let transitionSeconds = 0;
  let transitionElapsed = 0;

  /** Writes the framing (aim direction + FOV) into the target quaternion/FOV. */
  const setTarget = (framing: ArcFraming): void => {
    const az = framing.azimuthDeg * DEG_TO_RAD;
    const el = framing.elevationDeg * DEG_TO_RAD;
    aimRight(az, rightVec);
    aimUp(az, el, upVec);
    aimForward(az, el, forwardVec);
    backVec.copy(forwardVec).negate(); // a camera looks down its local −Z
    basis.makeBasis(rightVec, upVec, backVec);
    targetQuat.setFromRotationMatrix(basis);
    targetFov = framing.fovDeg;
  };

  /** Lands the camera exactly on the target framing (position is untouched: the tee position is fixed). */
  const snapToTarget = (): void => {
    camera.quaternion.copy(targetQuat);
    camera.fov = targetFov;
    camera.updateProjectionMatrix();
  };

  /** Computes + stores the target framing for `plan` at the camera's current aspect. Returns false if it has none. */
  const planTarget = (plan: LaunchParams): boolean => {
    const framing = computeArcFraming(plan, config.camera.initial.pos, camera.aspect);
    if (framing === null) return false;
    setTarget(framing);
    return true;
  };

  return {
    camera,

    previewArc(plan: LaunchParams): void {
      // M4.5 interim arc preview: only flying shots re-aim; disabled = the old M4 static camera.
      if (!config.camera.arcPreview.enabled || !plan.hasFlight) return;
      if (!planTarget(plan)) return;

      activePlan = plan;
      startQuat.copy(camera.quaternion);
      startFov = camera.fov;
      transitionSeconds = Math.max(0, config.camera.arcPreview.transitionMs) / 1000;
      transitionElapsed = 0;
      if (transitionSeconds <= 0) {
        snapToTarget();
        mode = 'arc';
      } else {
        mode = 'transition';
      }
    },

    update(dt: number): void {
      if (mode !== 'transition') return;
      if (dt > 0) transitionElapsed += dt;
      const t = transitionSeconds > 0 ? Math.min(1, transitionElapsed / transitionSeconds) : 1;
      if (t >= 1) {
        // Finish exactly on the computed framing (no eased residual).
        snapToTarget();
        mode = 'arc';
        return;
      }
      const eased = easeInOutCubic(t);
      camera.quaternion.slerpQuaternions(startQuat, targetQuat, eased);
      camera.fov = startFov + (targetFov - startFov) * eased;
      camera.updateProjectionMatrix();
    },

    cutToTee(): void {
      mode = 'tee';
      activePlan = null;
      transitionElapsed = 0;
      applyTeeFraming(camera);
    },

    setAspect(nextAspect: number): void {
      camera.aspect = nextAspect;
      if (mode !== 'tee' && activePlan !== null && config.camera.arcPreview.enabled) {
        // Resize mid-shot (e.g. rotate to portrait): recompute the target for the new
        // aspect. A settled arc camera snaps to the new target; a running ease keeps
        // its progress and now heads for the new target. Position never moves.
        if (planTarget(activePlan) && mode === 'arc') snapToTarget();
      }
      camera.updateProjectionMatrix();
    },
  };
}
