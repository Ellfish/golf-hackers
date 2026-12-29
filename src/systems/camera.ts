import * as THREE from 'three';
import { config } from '../config';
import type { LaunchParams } from './ballistics';
import { aimForward, aimRight, aimUp, computeArcFraming, type ArcFraming } from './arc-preview';
import { dampedLerpFactor, easeInOutCubic, lerp, minimumApparentScale } from './camera-math';

/**
 * Camera rig (M1 tee framing + M6 drone camera + the M4.5 arc debug view).
 *
 * Two mutually exclusive flight cameras, chosen once at boot:
 *
 * 1. DRONE FOLLOW (M6, default — `arcView = false`)
 *    - READY / SWING / IMPACT: the camera sits at the tee framing
 *      (`config.camera.initial`) and the fog at the tee fog (`scene.fog.nearM/farM`).
 *    - FLIGHT enter: `armFollow()` arms the chase. The camera HOLDS the tee
 *      framing bit-exactly for `camera.follow.delaySeconds` (0.45 s) — the club
 *      follow-through and the launch are watched from the tee. Then the damped
 *      chase engages and runs through FLIGHT, ROLL and RESULT:
 *          position target = ball position + camera.follow.offset   (behind/above)
 *          lookAt target   = ball position
 *          pos  += (target − pos)  · (1 − e^(−posStiffness  · dt))
 *          look += (target − look) · (1 − e^(−lookStiffness · dt))
 *      FOV eases from the tee fov (34°) to `camera.follow.flightFov` (55°) with
 *      the same damped factor as the position, so the lens opens as the drone
 *      pulls back. The fog near/far blend from the tee values (0.65 / 2.9 m) to
 *      the flight fog (`scene.fog.flightNearM/flightFarM`) with that same
 *      factor, starting when the chase engages — the field therefore reads
 *      around the ball for the whole take-off instead of going black.
 *    - The chase keeps running while the ball rolls (it settles behind/above
 *      the rolling ball) and holds through RESULT.
 *    - RESULT expiry → FLY-BACK: `beginCameraFlyBack()` eases position,
 *      lookAt, FOV and fog from wherever they are back to the exact tee framing
 *      / tee fog over `camera.flyBack.seconds` with `inOutCubic`. At the end the
 *      rig lands bit-exactly on `applyTeeFraming` (position, orientation, fov
 *      34°, fog 0.65/2.9) and returns to 'tee'.
 *    - READY / R abort: `cutToTee()` snaps straight back to the tee framing and
 *      tee fog (instant cut).
 *    - MISS never calls armFollow — the camera stays on the tee throughout.
 *
 * 2. ARC DEBUG VIEW (M4.5, optional — `arcView = true`, i.e.
 *    `config.camera.arcPreview.enabled` or `?arc=1`)
 *    - Exactly the M4.5 behaviour, now a permanent optional analysis view: the
 *      tee position never moves; at FLIGHT enter `previewArc(plan)` eases
 *      orientation + FOV from the tee framing to the framing that fits the
 *      closed-form arc over `camera.arcPreview.transitionMs` (inOutCubic). It
 *      holds statically through FLIGHT → ROLL → RESULT. Fog stays at the tee
 *      values for the whole shot (white trail on the black void). READY's
 *      `cutToTee()` is the instant cut back to the tee framing (the FLY-BACK
 *      state asks `beginCameraFlyBack()`, which returns false in this mode, and
 *      hands straight to READY). MISS never re-aims.
 *    - The drone chase never runs in this mode (`armFollow` is a no-op).
 *
 * BALL VISIBILITY (both modes, M6): every `update` also computes (a)
 * `ballScale`, the minimum-apparent-size factor `scene.ball.minApparentPx`
 * (the view scales the ball mesh + blob shadow by it; 1 at the tee) and (b)
 * `ballInFrame`, whether the ball + its blob disc still overlap the frustum
 * (FLY-BACK re-tees the ball once it has dropped out of frame).
 *
 * `update(dt, ballX, ballY, ballZ)` is called once per rendered frame AFTER the
 * state machine step. Everything is allocation-free (scratch vectors allocated
 * once at boot) and every tunable comes from `config`.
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
  /** True when the arc debug view (M4.5) is this session's flight camera; false = drone follow (M6 default). */
  readonly arcView: boolean;
  /** Live fog near distance (m) the scene should use this frame. */
  readonly fogNear: number;
  /** Live fog far distance (m) the scene should use this frame. */
  readonly fogFar: number;
  /** Live ball minimum-apparent-size scale (≥ 1) for this frame. */
  readonly ballScale: number;
  /** True while the ball (plus its blob disc) overlaps the camera frustum — FLY-BACK re-tee timing. */
  readonly ballInFrame: boolean;
  /**
   * M6 drone chase: arms the follow at FLIGHT enter (camera at the tee framing).
   * Holds the tee framing for `camera.follow.delaySeconds`, then chases until
   * fly-back / cut. No-op in the arc debug view (mutually exclusive modes).
   */
  armFollow(): void;
  /**
   * M4.5 arc debug view: starts the eased tee → arc pan/zoom for a flying shot
   * (called once at FLIGHT enter). No-op unless the arc view is active or for a
   * plan without flight (MISS).
   */
  previewArc(plan: LaunchParams): void;
  /**
   * Starts the drone fly-back home (FLY-BACK enter): eases position, lookAt,
   * FOV and fog to the exact tee framing / tee fog over `camera.flyBack.seconds`.
   * Returns true when the animated fly-back owns the camera; false in the arc
   * debug view (no fly-back — the FLY-BACK state hands straight to READY, whose
   * `cutToTee()` is the M4.5 instant cut).
   */
  beginCameraFlyBack(): boolean;
  /**
   * Advances the camera by `dt` seconds toward the ball at world
   * (ballX, ballY, ballZ), then refreshes fog / ball-scale / ball-in-frame
   * telemetry. Call once per rendered frame; allocation-free.
   */
  update(dt: number, ballX: number, ballY: number, ballZ: number): void;
  /** Instant cut back to the tee framing + tee fog (READY / R abort / boot). */
  cutToTee(): void;
  /** Applies a new viewport size: updates the aspect, and retargets an active arc framing. */
  setViewport(widthPx: number, heightPx: number): void;
}

type RigMode = 'tee' | 'arcTransition' | 'arc' | 'follow' | 'flyback';

/**
 * Creates the scene camera + its camera rig. `arcView` selects the M4.5 arc
 * debug view (true) or the M6 drone follow (false, the default).
 */
export function createCameraRig(aspect: number, arcView = false): CameraRig {
  const initialAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const camera = createCamera(initialAspect);
  const fogCfg = config.scene.fog;
  const followCfg = config.camera.follow;
  const flyCfg = config.camera.flyBack;
  const tee = config.camera.initial;

  let mode: RigMode = 'tee';

  // --- M4.5 arc debug view state (scratch objects allocated once at boot) ----
  const rightVec = new THREE.Vector3();
  const upVec = new THREE.Vector3();
  const forwardVec = new THREE.Vector3();
  const backVec = new THREE.Vector3();
  const basis = new THREE.Matrix4();
  const startQuat = new THREE.Quaternion();
  const targetQuat = new THREE.Quaternion();
  /** Launch plan of the shot whose arc framing is active (null on the tee). */
  let activePlan: LaunchParams | null = null;
  let arcStartFov = tee.fov;
  let arcTargetFov = tee.fov;
  let transitionSeconds = 0;
  let transitionElapsed = 0;

  // --- Drone state (follow / fly-back / tee) --------------------------------
  /** Live camera position (follow / fly-back interpolation). */
  const livePos = new THREE.Vector3(tee.pos[0], tee.pos[1], tee.pos[2]);
  /** Live look-at point (follow target / fly-back interpolation). */
  const liveLook = new THREE.Vector3(tee.lookAt[0], tee.lookAt[1], tee.lookAt[2]);
  let liveFov = tee.fov;
  let liveFogNear = fogCfg.nearM;
  let liveFogFar = fogCfg.farM;
  /** Seconds left in the follow delay window (tee hold); 0 once finished. */
  let delayRemaining = 0;
  /** True once the follow delay has elapsed and the damped chase is running. */
  let chasing = false;

  // Fly-back snapshot (start of the ease) + clock.
  const flyStartPos = new THREE.Vector3();
  const flyStartLook = new THREE.Vector3();
  let flyStartFov = tee.fov;
  let flyStartFogNear = fogCfg.nearM;
  let flyStartFogFar = fogCfg.farM;
  let flySeconds = 0;
  let flyElapsed = 0;

  // Ball telemetry (recomputed every update).
  /** CSS viewport height in px for the apparent-size maths; 0 until setViewport (scale stays 1). */
  let viewportHeightPx = 0;
  let ballScale = 1;
  let ballInFrame = true;
  const probe = new THREE.Vector3();
  const viewProbe = new THREE.Vector3();
  /** Radius of the larger of the ball / its blob shadow — the disc that must leave the frame before a re-tee. */
  const restDiscRadiusM = Math.max(config.scene.ball.radiusM, config.scene.shadow.radiusM);

  /** Lands the rig bit-exactly on the tee framing + tee fog (boot, READY cut, fly-back end). */
  const landOnTee = (): void => {
    mode = 'tee';
    applyTeeFraming(camera);
    livePos.copy(camera.position);
    liveLook.set(tee.lookAt[0], tee.lookAt[1], tee.lookAt[2]);
    liveFov = tee.fov;
    liveFogNear = fogCfg.nearM;
    liveFogFar = fogCfg.farM;
  };

  // --- M4.5 arc debug view helpers ------------------------------------------
  /** Writes the framing (aim direction + FOV) into the target quaternion/FOV. */
  const setArcTarget = (framing: ArcFraming): void => {
    const az = framing.azimuthDeg * DEG_TO_RAD;
    const el = framing.elevationDeg * DEG_TO_RAD;
    aimRight(az, rightVec);
    aimUp(az, el, upVec);
    aimForward(az, el, forwardVec);
    backVec.copy(forwardVec).negate(); // a camera looks down its local −Z
    basis.makeBasis(rightVec, upVec, backVec);
    targetQuat.setFromRotationMatrix(basis);
    arcTargetFov = framing.fovDeg;
  };

  /** Lands the camera exactly on the arc target (position is untouched: the tee position is fixed). */
  const snapToArcTarget = (): void => {
    camera.quaternion.copy(targetQuat);
    camera.fov = arcTargetFov;
    camera.updateProjectionMatrix();
  };

  /** Computes + stores the arc target framing for `plan` at the camera's current aspect. Returns false if it has none. */
  const planArcTarget = (plan: LaunchParams): boolean => {
    const framing = computeArcFraming(plan, tee.pos, camera.aspect);
    if (framing === null) return false;
    setArcTarget(framing);
    return true;
  };

  // --- Drone follow step ----------------------------------------------------
  /** Advances the damped chase by `dt` seconds toward the ball at (bx, by, bz). Allocation-free. */
  const stepFollow = (dt: number, bx: number, by: number, bz: number): void => {
    let remaining = dt;
    if (!chasing) {
      // Hold the tee framing for the whole delay window; engage at exactly delaySeconds.
      if (remaining < delayRemaining) {
        delayRemaining -= remaining;
        return;
      }
      remaining -= delayRemaining;
      delayRemaining = 0;
      chasing = true;
    }
    if (!(remaining > 0)) return; // engagement frame with no leftover time: still on the tee framing

    const kPos = dampedLerpFactor(followCfg.posStiffness, remaining);
    const kLook = dampedLerpFactor(followCfg.lookStiffness, remaining);
    if (kPos > 0) {
      livePos.x += (bx + followCfg.offset[0] - livePos.x) * kPos;
      livePos.y += (by + followCfg.offset[1] - livePos.y) * kPos;
      livePos.z += (bz + followCfg.offset[2] - livePos.z) * kPos;
      // The lens opens and the fog opens with the same damped factor as the position:
      // the field stays readable around the ball for the whole take-off.
      liveFov += (followCfg.flightFov - liveFov) * kPos;
      liveFogNear += (fogCfg.flightNearM - liveFogNear) * kPos;
      liveFogFar += (fogCfg.flightFarM - liveFogFar) * kPos;
    }
    if (kLook > 0) {
      liveLook.x += (bx - liveLook.x) * kLook;
      liveLook.y += (by - liveLook.y) * kLook;
      liveLook.z += (bz - liveLook.z) * kLook;
    }
    camera.position.copy(livePos);
    camera.lookAt(liveLook.x, liveLook.y, liveLook.z);
    camera.fov = liveFov;
    camera.updateProjectionMatrix();
  };

  // --- Fly-back step ----------------------------------------------------------
  /** Advances the eased tee return by `dt` seconds; lands bit-exactly on the tee framing. */
  const stepFlyBack = (dt: number): void => {
    flyElapsed += dt;
    const t = flySeconds > 0 ? flyElapsed / flySeconds : 1;
    if (t >= 1) {
      landOnTee(); // exact tee framing + tee fog (no eased residual)
      return;
    }
    const e = easeInOutCubic(t);
    livePos.set(
      lerp(flyStartPos.x, tee.pos[0], e),
      lerp(flyStartPos.y, tee.pos[1], e),
      lerp(flyStartPos.z, tee.pos[2], e),
    );
    liveLook.set(
      lerp(flyStartLook.x, tee.lookAt[0], e),
      lerp(flyStartLook.y, tee.lookAt[1], e),
      lerp(flyStartLook.z, tee.lookAt[2], e),
    );
    camera.position.copy(livePos);
    camera.lookAt(liveLook.x, liveLook.y, liveLook.z);
    liveFov = lerp(flyStartFov, tee.fov, e);
    camera.fov = liveFov;
    camera.updateProjectionMatrix();
    liveFogNear = lerp(flyStartFogNear, fogCfg.nearM, e);
    liveFogFar = lerp(flyStartFogFar, fogCfg.farM, e);
  };

  // --- Per-frame ball telemetry (both camera modes) ---------------------------
  const updateTelemetry = (bx: number, by: number, bz: number): void => {
    camera.updateMatrixWorld();
    camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
    const dx = bx - camera.position.x;
    const dy = by - camera.position.y;
    const dz = bz - camera.position.z;
    const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);

    // (a) Minimum apparent size: scale so the ball's on-screen diameter ≥ scene.ball.minApparentPx.
    ballScale = minimumApparentScale(
      config.scene.ball.radiusM,
      distance,
      camera.fov,
      viewportHeightPx,
      config.scene.ball.minApparentPx,
    );

    // (b) Is the resting ball (+ its blob disc) still overlapping the viewport?
    // Project the centre to NDC and pad the [-1, 1] box by the disc's projected radius.
    viewProbe.set(bx, by, bz).applyMatrix4(camera.matrixWorldInverse);
    probe.set(bx, by, bz).project(camera);
    const tanHalf = Math.tan((camera.fov * DEG_TO_RAD) / 2);
    const aspect = camera.aspect > 0 ? camera.aspect : 1;
    const ndcRadiusY = distance > 0 && tanHalf > 0 ? (restDiscRadiusM * ballScale) / (distance * tanHalf) : Infinity;
    const ndcRadiusX = ndcRadiusY / aspect;
    ballInFrame =
      viewProbe.z < 0 &&
      probe.z > -1 &&
      probe.z < 1 &&
      Math.abs(probe.x) <= 1 + ndcRadiusX &&
      Math.abs(probe.y) <= 1 + ndcRadiusY;
  };

  return {
    camera,

    get arcView(): boolean {
      return arcView;
    },
    get fogNear(): number {
      return liveFogNear;
    },
    get fogFar(): number {
      return liveFogFar;
    },
    get ballScale(): number {
      return ballScale;
    },
    get ballInFrame(): boolean {
      return ballInFrame;
    },

    armFollow(): void {
      if (arcView) return; // mutually exclusive: the arc debug view owns the camera
      // Starts from the exact tee framing: the delay window must be bit-identical to the tee view.
      landOnTee();
      mode = 'follow';
      chasing = false;
      delayRemaining = Math.max(0, followCfg.delaySeconds);
    },

    previewArc(plan: LaunchParams): void {
      // M4.5 arc debug view: only flying shots re-aim, and only when the arc view is active.
      if (!arcView || !plan.hasFlight) return;
      if (!planArcTarget(plan)) return;

      activePlan = plan;
      startQuat.copy(camera.quaternion);
      arcStartFov = camera.fov;
      transitionSeconds = Math.max(0, config.camera.arcPreview.transitionMs) / 1000;
      transitionElapsed = 0;
      if (transitionSeconds <= 0) {
        snapToArcTarget();
        mode = 'arc';
      } else {
        mode = 'arcTransition';
      }
    },

    beginCameraFlyBack(): boolean {
      if (arcView) return false; // arc debug view: no fly-back; READY's cutToTee is the M4.5 handoff
      flyStartPos.copy(camera.position);
      flyStartLook.copy(liveLook);
      flyStartFov = camera.fov;
      flyStartFogNear = liveFogNear;
      flyStartFogFar = liveFogFar;
      flySeconds = Math.max(0, flyCfg.seconds);
      flyElapsed = 0;
      if (flySeconds <= 0) {
        landOnTee();
      } else {
        mode = 'flyback';
      }
      return true;
    },

    update(dt: number, ballX: number, ballY: number, ballZ: number): void {
      const step = dt > 0 ? dt : 0;

      if (mode === 'arcTransition') {
        if (step > 0) transitionElapsed += step;
        const t = transitionSeconds > 0 ? Math.min(1, transitionElapsed / transitionSeconds) : 1;
        if (t >= 1) {
          // Finish exactly on the computed framing (no eased residual).
          snapToArcTarget();
          mode = 'arc';
        } else {
          const eased = easeInOutCubic(t);
          camera.quaternion.slerpQuaternions(startQuat, targetQuat, eased);
          camera.fov = arcStartFov + (arcTargetFov - arcStartFov) * eased;
          camera.updateProjectionMatrix();
        }
      } else if (mode === 'follow') {
        stepFollow(step, ballX, ballY, ballZ);
      } else if (mode === 'flyback') {
        stepFlyBack(step);
      }

      updateTelemetry(ballX, ballY, ballZ);
    },

    cutToTee(): void {
      activePlan = null;
      transitionElapsed = 0;
      flyElapsed = 0;
      chasing = false;
      delayRemaining = 0;
      landOnTee();
    },

    setViewport(widthPx: number, heightPx: number): void {
      const w = Math.max(1, widthPx);
      const h = Math.max(1, heightPx);
      viewportHeightPx = h;
      camera.aspect = w / h;
      if (arcView && activePlan !== null && (mode === 'arc' || mode === 'arcTransition')) {
        // Resize mid-shot (e.g. rotate to portrait): recompute the arc target for the new
        // aspect. A settled arc camera snaps to the new target; a running ease keeps
        // its progress and now heads for the new target. Position never moves.
        if (planArcTarget(activePlan) && mode === 'arc') snapToArcTarget();
      }
      camera.updateProjectionMatrix();
    },
  };
}
