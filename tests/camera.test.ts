import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { config, type ShotLabel } from '../src/config.ts';
import { parseUrlParams } from '../src/systems/url-params.ts';
import {
  apparentDiameterPx,
  dampedLerpFactor,
  easeInOutCubic,
  minimumApparentScale,
} from '../src/systems/camera-math.ts';
import { createCameraRig, type CameraRig } from '../src/systems/camera.ts';
import { computeArcFraming } from '../src/systems/arc-preview.ts';
import { classifyOutcome, resolveZoneFixture } from '../src/systems/impact-model.ts';
import { createCrosshair } from '../src/systems/crosshair.ts';
import { createRng, type Rng } from '../src/systems/rng.ts';
import { createBallSim, solveLaunch } from '../src/systems/ballistics.ts';
import { createTrailBuffer } from '../src/systems/trail.ts';
import { createReadyState } from '../src/states/ready.ts';
import { createSwingState } from '../src/states/swing.ts';
import { createImpactState } from '../src/states/impact.ts';
import { createFlightState } from '../src/states/flight.ts';
import { createRollState } from '../src/states/roll.ts';
import { createResultState } from '../src/states/result.ts';
import { createFlyBackState } from '../src/states/flyback.ts';
import type { GameContext, GameState } from '../src/states/game-state.ts';

/**
 * M6 — drone camera, fly-back, flight fog, min apparent size, arc debug view switch.
 *
 * 1. Pure camera math (systems/camera-math.ts): the damped-lerp factor is
 *    frame-rate independent and never overshoots; inOutCubic endpoints/symmetry;
 *    minimum-apparent-size scale (1 at the tee, floor at the chase distance,
 *    linear in distance / viewport height / tan(fov/2)).
 * 2. Camera rig (systems/camera.ts): drone rig holds the tee framing bit-exactly
 *    for camera.follow.delaySeconds and then chases with the exact damped step;
 *    converges to ball + offset / flight fov / flight fog; fly-back interpolates
 *    position, lookAt, FOV and fog inOutCubic and lands bit-exactly on the tee
 *    framing; cutToTee from anywhere; ballInFrame drops when the resting ball
 *    leaves the frame; ballScale honours scene.ball.minApparentPx at the chase
 *    distance and returns to 1 at the tee. Arc-view rig: drone calls are no-ops,
 *    M4.5 previewArc works, fog never leaves the tee values.
 * 3. State machine (real states + sims + rig, wired like main.ts): the full
 *    RESULT → FLY-BACK → READY loop, tee hold through IMPACT + delay, chase
 *    during FLIGHT/ROLL, settle in RESULT, out-of-frame re-tee during FLY-BACK,
 *    exact landing, R aborts mid-flight / mid-fly-back, MISS never moves the
 *    camera, chunk short-flight chase, and the arc debug view switch (no chase,
 *    tee fog, instant M4.5 cut at READY).
 */

const DT = 1 / 60;
const EPS = 1e-9;
const TEE_POS = config.camera.initial.pos;
const TEE_LOOK = config.camera.initial.lookAt;
const TEE_FOV = config.camera.initial.fov;
const FOG_TEE_NEAR = config.scene.fog.nearM;
const FOG_TEE_FAR = config.scene.fog.farM;
const FOG_FLY_NEAR = config.scene.fog.flightNearM;
const FOG_FLY_FAR = config.scene.fog.flightFarM;
const FOLLOW = config.camera.follow;
const OFFSET = FOLLOW.offset;
const FOLLOW_DIST = Math.hypot(OFFSET[0], OFFSET[1], OFFSET[2]);
const BALL_R = config.scene.ball.radiusM;
const BALL_TEE_Y = config.scene.tee.heightM - config.scene.tee.seatDepthM + BALL_R;
const MIN_PX = config.scene.ball.minApparentPx;
const FLY_SECONDS = config.camera.flyBack.seconds;
const ASPECT = 1280 / 800;
const NOISE_RNG: Rng = () => 0.5;
const NO_DRAW_RNG: Rng = () => {
  throw new Error('RNG must not be drawn for PERFECT');
};

function close(actual: number, expected: number, tol = 1e-9, msg?: string): void {
  assert.ok(
    Math.abs(actual - expected) <= tol * Math.max(1, Math.abs(expected)),
    msg ?? `expected ${actual} ≈ ${expected} (tol ${tol})`,
  );
}

/** Fresh tee-framed reference camera (independent of the rig). */
function teeReference(aspect: number): THREE.PerspectiveCamera {
  const cam = new THREE.PerspectiveCamera(TEE_FOV, aspect, config.camera.nearM, config.camera.farM);
  cam.position.set(TEE_POS[0], TEE_POS[1], TEE_POS[2]);
  cam.lookAt(TEE_LOOK[0], TEE_LOOK[1], TEE_LOOK[2]);
  cam.updateMatrixWorld(true);
  cam.updateProjectionMatrix();
  return cam;
}

function assertTeeFraming(rig: CameraRig, label: string, aspect = ASPECT): void {
  const cam = rig.camera;
  const ref = teeReference(aspect);
  assert.deepEqual([cam.position.x, cam.position.y, cam.position.z], [TEE_POS[0], TEE_POS[1], TEE_POS[2]], `${label}: position bit-exact`);
  assert.equal(cam.fov, TEE_FOV, `${label}: fov bit-exact`);
  for (const key of ['x', 'y', 'z', 'w'] as const) {
    assert.equal(cam.quaternion[key], ref.quaternion[key], `${label}: quaternion.${key} bit-exact`);
  }
  close(cam.aspect, aspect, 1e-12, `${label}: aspect`);
  assert.equal(rig.fogNear, FOG_TEE_NEAR, `${label}: fog near bit-exact`);
  assert.equal(rig.fogFar, FOG_TEE_FAR, `${label}: fog far bit-exact`);
}

/** Steps the rig from the tee and checks it held the tee framing exactly. */
function expectTeeHold(rig: CameraRig, label: string): void {
  assert.deepEqual(
    [rig.camera.position.x, rig.camera.position.y, rig.camera.position.z],
    [TEE_POS[0], TEE_POS[1], TEE_POS[2]],
    `${label}: position still bit-exact tee`,
  );
  assert.equal(rig.camera.fov, TEE_FOV, `${label}: fov still tee`);
  assert.equal(rig.fogNear, FOG_TEE_NEAR, `${label}: fog near still tee`);
  assert.equal(rig.fogFar, FOG_TEE_FAR, `${label}: fog far still tee`);
}

// ---------------------------------------------------------------------------
// 1. Pure camera math
// ---------------------------------------------------------------------------

test('damped-lerp factor: frame-rate independent, monotone, never overshoots', () => {
  assert.equal(dampedLerpFactor(3, 0), 0);
  assert.equal(dampedLerpFactor(0, DT), 0);
  assert.equal(dampedLerpFactor(-3, DT), 0);
  assert.equal(dampedLerpFactor(3, -DT), 0);
  close(dampedLerpFactor(FOLLOW.posStiffness, DT), 1 - Math.exp(-FOLLOW.posStiffness * DT), 1e-15);
  close(dampedLerpFactor(FOLLOW.lookStiffness, 0.25), 1 - Math.exp(-FOLLOW.lookStiffness * 0.25), 1e-15);

  // x += (target − x)·factor for total time T is x0 + (target − x0)(1 − e^(−k·T)), at any frame pacing.
  for (const [k, T] of [[FOLLOW.posStiffness, 1], [FOLLOW.posStiffness, 0.45], [FOLLOW.lookStiffness, 2.2]] as const) {
    const target = 10;
    const x0 = 0;
    const closed = target - (target - x0) * Math.exp(-k * T);
    for (const steps of [1, 7, 60, 240, 1000]) {
      let x = x0;
      for (let i = 0; i < steps; i += 1) x += (target - x) * dampedLerpFactor(k, T / steps);
      close(x, closed, 1e-12, `k=${k} T=${T} in ${steps} steps`);
    }
    // Never overshoots: strictly inside (x0, target) until convergence.
    let x = x0;
    let prev = x0;
    for (let i = 0; i < 50; i += 1) {
      x += (target - x) * dampedLerpFactor(k, DT);
      assert.ok(x > prev && x < target, `monotone approach at step ${i}`);
      prev = x;
    }
  }
});

test('inOutCubic easing: exact endpoints, midpoint 0.5, symmetric, monotone', () => {
  assert.equal(easeInOutCubic(0), 0);
  assert.equal(easeInOutCubic(1), 1);
  assert.equal(easeInOutCubic(-2), 0);
  assert.equal(easeInOutCubic(3), 1);
  assert.equal(easeInOutCubic(0.5), 0.5);
  close(easeInOutCubic(0.25), 0.0625, 1e-15); // 4·0.25³
  close(easeInOutCubic(0.75), 0.9375, 1e-15); // 1 − 4·0.25³
  let prev = 0;
  for (let i = 1; i <= 100; i += 1) {
    const t = i / 100;
    const e = easeInOutCubic(t);
    assert.ok(e >= prev, 'monotone');
    close(e + easeInOutCubic(1 - t), 1, 1e-12, `symmetry at t=${t}`);
    prev = e;
  }
});

test('minimum apparent size: 1 at the tee, exact floor at the chase distance, linear in distance / viewport / tan(fov/2)', () => {
  // Tee framing: ~96 px ball at 800 px viewport height — far above the 9 px floor ⇒ scale 1.
  const camDist = Math.hypot(TEE_POS[0] - TEE_LOOK[0], TEE_POS[1] - TEE_LOOK[1], TEE_POS[2] - TEE_LOOK[2]);
  const teePx = apparentDiameterPx(BALL_R, camDist, TEE_FOV, 800);
  assert.ok(teePx > MIN_PX * 5, `tee ball ${teePx.toFixed(1)} px ≫ ${MIN_PX} px floor`);
  assert.equal(minimumApparentScale(BALL_R, camDist, TEE_FOV, 800, MIN_PX), 1);

  // Chase distance (|offset| = 10.59 m) at flightFov 55°: ~3.1 px raw ⇒ scaled up to exactly 9 px.
  const rawPx = apparentDiameterPx(BALL_R, FOLLOW_DIST, FOLLOW.flightFov, 800);
  assert.ok(rawPx < 4, `raw ball at the chase distance is ~${rawPx.toFixed(2)} px (smaller than the 6 px trail)`);
  const scale = minimumApparentScale(BALL_R, FOLLOW_DIST, FOLLOW.flightFov, 800, MIN_PX);
  assert.ok(scale > 2.5, `scale ${scale.toFixed(3)} at the chase distance`);
  close(apparentDiameterPx(BALL_R * scale, FOLLOW_DIST, FOLLOW.flightFov, 800), MIN_PX, 1e-12, 'scaled ball sits exactly on the floor');

  // Far enough that the raw ball is below the floor at every viewport height (60 m: ~0.55 px at 800):
  // twice as far ⇒ twice the scale; the floor is in CSS px, so a taller viewport already shows more
  // raw pixels and needs proportionally LESS scale (scale = minPx / rawPx ∝ 1 / viewportHeight).
  const far60 = 60;
  const s800 = minimumApparentScale(BALL_R, far60, FOLLOW.flightFov, 800, MIN_PX);
  assert.ok(s800 > 10, `60 m: raw ${apparentDiameterPx(BALL_R, far60, FOLLOW.flightFov, 800).toFixed(2)} px ⇒ ×${s800.toFixed(1)}`);
  close(minimumApparentScale(BALL_R, 2 * far60, FOLLOW.flightFov, 800, MIN_PX), 2 * s800, 1e-12, 'linear in distance');
  close(minimumApparentScale(BALL_R, far60, FOLLOW.flightFov, 1600, MIN_PX), s800 / 2, 1e-12, 'inverse in viewport height');
  close(minimumApparentScale(BALL_R, far60, FOLLOW.flightFov, 844, MIN_PX), (s800 * 800) / 844, 1e-12, 'phone-height viewport');
  // Wider lens ⇒ proportionally larger scale (tan(fov/2) grows).
  const wide = minimumApparentScale(BALL_R, FOLLOW_DIST, 70, 800, MIN_PX);
  close(wide / scale, Math.tan((70 * Math.PI) / 360) / Math.tan((FOLLOW.flightFov * Math.PI) / 360), 1e-12);
  // Far away (arc debug view at a 160 m landing): a clearly visible dot.
  const farPx = apparentDiameterPx(BALL_R, 160, 46, 800);
  assert.ok(farPx < 1, `raw ball at 160 m is sub-pixel (${farPx.toFixed(3)} px)`);
  close(apparentDiameterPx(BALL_R * minimumApparentScale(BALL_R, 160, 46, 800, MIN_PX), 160, 46, 800), MIN_PX, 1e-12);
  // Close up ⇒ never below 1; disabled / degenerate inputs ⇒ 1.
  assert.equal(minimumApparentScale(BALL_R, 0.5, TEE_FOV, 800, MIN_PX), 1);
  assert.equal(minimumApparentScale(BALL_R, FOLLOW_DIST, FOLLOW.flightFov, 800, 0), 1);
  assert.equal(minimumApparentScale(BALL_R, FOLLOW_DIST, FOLLOW.flightFov, 0, MIN_PX), 1);
  assert.equal(minimumApparentScale(0, FOLLOW_DIST, FOLLOW.flightFov, 800, MIN_PX), 1);
});

test('config invariants (M6): flight fog sits between the tee fog and camera.farM; ground covers a perfect shot; arc view off by default', () => {
  assert.equal(config.camera.arcPreview.enabled, false, 'arc debug view is opt-in since M6');
  assert.ok(FOG_TEE_NEAR < FOG_TEE_FAR, 'tee fog near < far');
  assert.ok(FOG_TEE_FAR < FOG_FLY_NEAR, 'flight fog opens well past the tee fog');
  assert.ok(FOG_FLY_NEAR < FOG_FLY_FAR, 'flight fog near < far');
  assert.ok(FOG_FLY_FAR < config.camera.farM, 'flight fog far is inside the far clip plane (fully black, never popped by clipping)');
  // Ground plane must carry the perfect shot (carry + long roll ≈ 185 m) far inside its edge.
  const half = config.scene.ground.sizeM / 2;
  assert.ok(half >= 500, `ground half-size ${half} m covers every shot with room to spare`);
  assert.equal(MIN_PX, config.scene.ball.minApparentPx);
  assert.ok(MIN_PX > config.anim.trail.widthPx, 'min ball diameter exceeds the trail width, so the ball never reads thinner than its trail');
});

test('URL params: ?arc=1 / ?arc=true opt into the arc debug view; absent or other values leave the config default', () => {
  assert.equal(parseUrlParams('').arc, false);
  assert.equal(parseUrlParams('?arc=1').arc, true);
  assert.equal(parseUrlParams('?arc=true').arc, true);
  assert.equal(parseUrlParams('?arc=0').arc, false);
  assert.equal(parseUrlParams('?arc=yes').arc, false);
  assert.equal(parseUrlParams('?arc').arc, false);
  const all = parseUrlParams('?zone=hook&seed=7&debug=1&arc=1');
  assert.deepEqual(all, { debug: true, seed: 7, zone: 'hook', arc: true });
  // Session switch is OR-ed with the config default exactly like ?debug=1.
  assert.equal(config.camera.arcPreview.enabled || all.arc, true);
  assert.equal(config.camera.arcPreview.enabled || parseUrlParams('').arc, false);
});

// ---------------------------------------------------------------------------
// 2. Camera rig — drone follow, fly-back, telemetry, arc debug view
// ---------------------------------------------------------------------------

/** Steps a rig by `dt` with the ball static at (x, y, z). */
function stepRig(rig: CameraRig, dt: number, x: number, y: number, z: number): void {
  rig.update(dt, x, y, z);
}

test('drone rig: holds the tee framing bit-exactly for camera.follow.delaySeconds, then engages with the exact damped step', () => {
  const rig = createCameraRig(ASPECT, false);
  rig.setViewport(1280, 800);
  assert.equal(rig.arcView, false);
  assertTeeFraming(rig, 'boot');

  // Idle on the tee before any shot: nothing moves; ballScale is 1 (tee ball is ~96 px).
  rig.update(0.5, 0, BALL_TEE_Y, 0);
  assertTeeFraming(rig, 'idle');
  assert.equal(rig.ballScale, 1);

  // A shot starts (ball teed): previewArc is a no-op in drone mode.
  const perfect = solveLaunch(classifyOutcome(0, 0), 0, 0, NO_DRAW_RNG);
  rig.armFollow();
  rig.previewArc(perfect);
  assertTeeFraming(rig, 'armed');

  const delayFrames = Math.ceil(FOLLOW.delaySeconds / DT);
  let firstMovedFrame = -1;
  for (let i = 1; i <= delayFrames + 4; i += 1) {
    // Ball starts flying: move it a little each frame during the delay window.
    const ballZ = -2 * i * DT * 10;
    stepRig(rig, DT, 0, BALL_TEE_Y + 0.5 * i, ballZ);
    const t = i * DT;
    if (t < FOLLOW.delaySeconds - 1e-12) {
      expectTeeHold(rig, `delay frame ${i} (t=${t.toFixed(4)} s)`);
    } else if (
      rig.camera.position.x !== TEE_POS[0] ||
      rig.camera.position.y !== TEE_POS[1] ||
      rig.camera.position.z !== TEE_POS[2] ||
      rig.camera.fov !== TEE_FOV
    ) {
      firstMovedFrame = i;
      break;
    }
  }
  assert.ok(firstMovedFrame > 0, 'the chase engages after the delay');
  const moveT = firstMovedFrame * DT;
  assert.ok(
    moveT >= FOLLOW.delaySeconds - 1e-12 && moveT <= FOLLOW.delaySeconds + 2 * DT + 1e-12,
    `first camera motion at ${moveT.toFixed(4)} s after FLIGHT enter (delay ${FOLLOW.delaySeconds} s, frame ${DT.toFixed(4)} s)`,
  );
});

test('drone rig: damped chase converges to ball + offset, lookAt on the ball, FOV 55 and flight fog; allocation-free numbers', () => {
  const rig = createCameraRig(ASPECT, false);
  rig.setViewport(1280, 800);
  const restY = BALL_R;
  const restZ = -160;
  rig.armFollow();

  // Delay window: whole frames strictly inside camera.follow.delaySeconds stay bit-exactly on the tee
  // (ball already resting at (0, restY, restZ) out downrange).
  const holdFrames = Math.floor(FOLLOW.delaySeconds / DT);
  for (let i = 0; i < holdFrames; i += 1) {
    rig.update(DT, 0, restY, restZ);
    expectTeeHold(rig, `delay frame ${i + 1}`);
  }

  // First chase frame: exactly one damped step from the tee toward ball + offset, with the fov and
  // fog blending on the same factor.
  const prev = rig.camera.position.clone();
  const prevFov = rig.camera.fov;
  const prevFogNear = rig.fogNear;
  const prevFogFar = rig.fogFar;
  rig.update(DT, 0, restY, restZ);
  const kPos = dampedLerpFactor(FOLLOW.posStiffness, DT);
  assert.ok(rig.camera.position.z !== prev.z, 'chase moved on the first frame after the delay window');
  close(rig.camera.position.x, prev.x + (0 + OFFSET[0] - prev.x) * kPos, 1e-12, 'first chase step x');
  close(rig.camera.position.y, prev.y + (restY + OFFSET[1] - prev.y) * kPos, 1e-12, 'first chase step y');
  close(rig.camera.position.z, prev.z + (restZ + OFFSET[2] - prev.z) * kPos, 1e-12, 'first chase step z');
  close(rig.camera.fov, prevFov + (FOLLOW.flightFov - prevFov) * kPos, 1e-12, 'fov opens with the position factor');
  close(rig.fogNear, prevFogNear + (FOG_FLY_NEAR - prevFogNear) * kPos, 1e-12, 'fog near blends with the position factor');
  close(rig.fogFar, prevFogFar + (FOG_FLY_FAR - prevFogFar) * kPos, 1e-12, 'fog far blends with the position factor');

  // Converge: a few seconds of chase at the resting ball.
  for (let i = 0; i < Math.round(6 / DT); i += 1) rig.update(DT, 0, restY, restZ);

  // Converged (6 s ≈ 18 time constants, residual e^-18 ≈ 1.5e-8):
  // position = ball + offset, lookAt = ball, fov = flightFov, fog = flight fog.
  const cam = rig.camera;
  close(cam.position.x, OFFSET[0], 1e-6);
  close(cam.position.y, restY + OFFSET[1], 1e-6);
  close(cam.position.z, restZ + OFFSET[2], 1e-6);
  close(cam.fov, FOLLOW.flightFov, 1e-5);
  close(rig.fogNear, FOG_FLY_NEAR, 1e-5);
  close(rig.fogFar, FOG_FLY_FAR, 1e-6);
  const dist = Math.hypot(cam.position.x, cam.position.y - restY, cam.position.z - restZ);
  close(dist, FOLLOW_DIST, 1e-6, 'camera-to-ball distance at rest = |offset|');

  // lookAt target is the ball: the view direction points straight at it.
  const dir = cam.getWorldDirection(new THREE.Vector3());
  const toBall = new THREE.Vector3(0 - cam.position.x, restY - cam.position.y, restZ - cam.position.z).normalize();
  assert.ok(dir.dot(toBall) > 1 - 1e-9, `view axis points at the ball (dot ${dir.dot(toBall)})`);

  // FOV never overshoots and is monotone over the whole chase.
  const rig2 = createCameraRig(ASPECT, false);
  rig2.setViewport(1280, 800);
  rig2.armFollow();
  let lastFov = rig2.camera.fov;
  let lastNear = rig2.fogNear;
  for (let i = 0; i < 240; i += 1) {
    rig2.update(DT, 0, BALL_TEE_Y, 0);
    assert.ok(rig2.camera.fov >= lastFov - 1e-15 && rig2.camera.fov <= FOLLOW.flightFov, 'fov eases monotonically toward flightFov');
    assert.ok(rig2.fogNear >= lastNear - 1e-15 && rig2.fogNear <= FOG_FLY_NEAR, 'fog near opens monotonically toward flightNearM');
    assert.ok(rig2.fogFar <= FOG_FLY_FAR, 'fog far stays within flightFarM');
    lastFov = rig2.camera.fov;
    lastNear = rig2.fogNear;
  }
});

test('drone rig: frame-rate independent and lags a moving ball; settles back to the offset once the ball rests', () => {
  // Same fixed target, 1 s of chase at 60 fps vs 120 fps ⇒ identical state.
  const a = createCameraRig(ASPECT, false);
  const b = createCameraRig(ASPECT, false);
  a.setViewport(1280, 800);
  b.setViewport(1280, 800);
  a.armFollow();
  b.armFollow();
  const total = 1.0;
  for (let t = 0; t < total - 1e-12; t += 1 / 60) a.update(1 / 60, 0, BALL_TEE_Y, 0);
  for (let t = 0; t < total - 1e-12; t += 1 / 120) b.update(1 / 120, 0, BALL_TEE_Y, 0);
  close(a.camera.position.x, b.camera.position.x, 1e-12);
  close(a.camera.position.y, b.camera.position.y, 1e-12);
  close(a.camera.position.z, b.camera.position.z, 1e-12);
  close(a.camera.fov, b.camera.fov, 1e-12);
  close(a.fogNear, b.fogNear, 1e-12);
  close(a.fogFar, b.fogFar, 1e-12);

  // Moving ball (downrange at a constant 30 m/s from the tee): the chase lags behind both the
  // ball and its offset target; once the ball stops the camera closes back to |offset|.
  const rig = createCameraRig(ASPECT, false);
  rig.setViewport(1280, 800);
  rig.armFollow();
  const DURATION = 3;
  let ballZ = 0;
  let lagExceeded = false;
  for (let i = 0; i < Math.round(DURATION / DT); i += 1) {
    const t = (i + 1) * DT;
    ballZ = -30 * t; // 30 m/s downrange
    rig.update(DT, 0, BALL_TEE_Y, ballZ);
    if (t > FOLLOW.delaySeconds + 0.6) {
      const targetZ = ballZ + OFFSET[2];
      if (rig.camera.position.z > targetZ + 3) lagExceeded = true; // still well behind the chase target
    }
  }
  assert.ok(lagExceeded, 'camera trails its target while the ball moves fast');
  const distMoving = Math.hypot(
    rig.camera.position.x,
    rig.camera.position.y - BALL_TEE_Y,
    rig.camera.position.z - ballZ,
  );
  assert.ok(distMoving > FOLLOW_DIST + 5, `in-flight camera-to-ball distance ${distMoving.toFixed(2)} m > |offset| (damped lag)`);

  // Ball stops: converges back to the resting offset distance and look-at on the ball.
  const stopZ = ballZ;
  for (let i = 0; i < 600; i += 1) rig.update(DT, 0, BALL_R, stopZ);
  const distRest = Math.hypot(
    rig.camera.position.x - 0,
    rig.camera.position.y - BALL_R,
    rig.camera.position.z - stopZ,
  );
  close(distRest, FOLLOW_DIST, 1e-6, 'settles at |offset| from the resting ball');
  const dir = rig.camera.getWorldDirection(new THREE.Vector3());
  close(dir.x, 0, 1e-9);
  assert.ok(dir.y < 0, 'looking down at the ball from above/behind');
});

test('drone rig: ball minimum apparent size — 1 on the tee, floor at the chase distance, larger during flight, back to 1 at the tee', () => {
  const rig = createCameraRig(ASPECT, false);
  rig.setViewport(1280, 800);
  rig.update(DT, 0, BALL_TEE_Y, 0);
  assert.equal(rig.ballScale, 1, 'tee framing: ball ~96 px ⇒ scale 1');

  // Resting ball at the converged chase distance: scale lifts the ~3.1 px ball to the 9 px floor.
  rig.armFollow();
  for (let i = 0; i < 600; i += 1) rig.update(DT, 0, BALL_R, -160);
  const dist = Math.hypot(rig.camera.position.x, rig.camera.position.y - BALL_R, rig.camera.position.z + 160);
  close(dist, FOLLOW_DIST, 1e-6);
  const expected = minimumApparentScale(BALL_R, dist, rig.camera.fov, 800, MIN_PX);
  close(rig.ballScale, expected, 1e-12, 'rig scale matches the pure maths');
  assert.ok(rig.ballScale > 2.5, `scale ${rig.ballScale.toFixed(2)}`);
  const px = apparentDiameterPx(BALL_R * rig.ballScale, dist, rig.camera.fov, 800);
  assert.ok(px >= MIN_PX - 1e-9, `scaled ball is ${px.toFixed(3)} px ≥ ${MIN_PX} px floor`);

  // Ball in mid-flight while the camera lags far behind: distance grows, so the scale grows.
  const farScale = minimumApparentScale(BALL_R, 2 * dist, rig.camera.fov, 800, MIN_PX);
  assert.ok(farScale > rig.ballScale, 'farther ball ⇒ larger apparent scale');

  // Resize to portrait mid-chase: the CSS-px floor needs more scale on the taller viewport.
  rig.setViewport(390, 844);
  rig.update(0, 0, BALL_R, -160);
  close(rig.camera.aspect, 390 / 844, 1e-12, 'aspect updated mid-chase');
  close(rig.ballScale, minimumApparentScale(BALL_R, dist, rig.camera.fov, 844, MIN_PX), 1e-12, 'portrait height used by the scale');

  // Back on the tee: cutToTee + update with the teed ball ⇒ scale exactly 1 again.
  rig.cutToTee();
  rig.setViewport(1280, 800);
  rig.update(DT, 0, BALL_TEE_Y, 0);
  assert.equal(rig.ballScale, 1, 'eases back to exactly 1 at the tee');
});

test('drone rig: fly-back eases position, lookAt, FOV and fog inOutCubic and lands bit-exactly on the tee framing', () => {
  const rig = createCameraRig(ASPECT, false);
  rig.setViewport(1280, 800);
  const restZ = -160;
  rig.armFollow();
  for (let i = 0; i < 900; i += 1) rig.update(DT, 0, BALL_R, restZ); // fully settled at the ball
  assert.ok(rig.camera.fov > FOLLOW.flightFov - 1e-6);
  assert.ok(rig.fogFar > FOG_FLY_FAR - 1e-3);

  // Snapshot at fly-back start (what beginCameraFlyBack captures).
  const startPos = [rig.camera.position.x, rig.camera.position.y, rig.camera.position.z] as const;
  const startFov = rig.camera.fov;
  const startNear = rig.fogNear;
  const startFar = rig.fogFar;
  assert.equal(rig.beginCameraFlyBack(), true, 'drone mode: animated fly-back owns the camera');
  assert.equal(rig.arcView, false);

  // Quarter of the way: inOutCubic(0.25) = 0.0625 (slow ease-in) — every channel follows it.
  let elapsed = 0;
  const stepTo = (target: number): void => {
    while (elapsed < target - 1e-12) {
      const s = Math.min(DT, target - elapsed);
      // Camera telemetry keeps running with the resting ball downrange.
      rig.update(s, 0, BALL_R, restZ);
      elapsed += s;
    }
  };
  stepTo(0.25 * FLY_SECONDS);
  const e25 = easeInOutCubic(0.25);
  close(rig.camera.position.x, startPos[0] + (TEE_POS[0] - startPos[0]) * e25, 1e-12, 'pos.x at 25%');
  close(rig.camera.position.y, startPos[1] + (TEE_POS[1] - startPos[1]) * e25, 1e-12, 'pos.y at 25%');
  close(rig.camera.position.z, startPos[2] + (TEE_POS[2] - startPos[2]) * e25, 1e-12, 'pos.z at 25%');
  close(rig.camera.fov, startFov + (TEE_FOV - startFov) * e25, 1e-12, 'fov at 25%');
  close(rig.fogNear, startNear + (FOG_TEE_NEAR - startNear) * e25, 1e-12, 'fog near at 25%');
  close(rig.fogFar, startFar + (FOG_TEE_FAR - startFar) * e25, 1e-12, 'fog far at 25%');
  // lookAt follows the same ease: direction points at lerp(resting ball, tee lookAt, e25).
  const look25 = new THREE.Vector3(
    TEE_LOOK[0] * e25,
    BALL_R + (TEE_LOOK[1] - BALL_R) * e25,
    restZ + (TEE_LOOK[2] - restZ) * e25,
  );
  const dir25 = rig.camera.getWorldDirection(new THREE.Vector3());
  const toLook25 = look25.sub(rig.camera.position).normalize();
  assert.ok(dir25.dot(toLook25) > 1 - 1e-9, 'lookAt eases from the resting ball to the tee lookAt');

  // Half-way: eased = 0.5 exactly.
  stepTo(0.5 * FLY_SECONDS);
  close(rig.camera.position.z, startPos[2] + (TEE_POS[2] - startPos[2]) * 0.5, 1e-12, 'pos.z at 50%');
  close(rig.camera.fov, startFov + (TEE_FOV - startFov) * 0.5, 1e-12, 'fov at 50%');
  close(rig.fogFar, startFar + (FOG_TEE_FAR - startFar) * 0.5, 1e-12, 'fog far at 50%');

  // Land: the first frame at/after camera.flyBack.seconds is BIT-EXACTLY the tee framing + tee fog.
  // (Floating accumulation can leave the eased clock a hair short of 1.5 s after exactly 90 frames,
  // so step up to two extra frames — landing must happen on the first frame with elapsed ≥ 1.5 s.)
  stepTo(FLY_SECONDS);
  // One more frame: elapsed is now strictly past camera.flyBack.seconds, so the rig must have landed.
  rig.update(DT, 0, BALL_R, restZ);
  elapsed += DT;
  assert.ok(elapsed - DT <= FLY_SECONDS + 1e-12, `landed on the first frame at/after ${FLY_SECONDS} s`);
  assertTeeFraming(rig, 'fly-back landed');
  // Once the ball is back on the tee (what FLY-BACK does out of frame / READY re-ties), the apparent
  // scale is exactly 1 again at the landed tee framing.
  rig.update(DT, 0, BALL_TEE_Y, 0);
  assertTeeFraming(rig, 'tee after landing');
  assert.equal(rig.ballScale, 1, 'teed ball back at scale 1');

  // Idle updates after landing never drift.
  for (let i = 0; i < 20; i += 1) rig.update(DT, 0, BALL_TEE_Y, 0);
  assertTeeFraming(rig, 'idle after landing');
});

test('drone rig: ballInFrame is true while chasing the resting ball and drops when the ball leaves the frame on the way home', () => {
  const rig = createCameraRig(ASPECT, false);
  rig.setViewport(1280, 800);
  rig.update(DT, 0, BALL_TEE_Y, 0);
  assert.equal(rig.ballInFrame, true, 'teed ball is in frame at the tee');

  const restZ = -185;
  rig.armFollow();
  for (let i = 0; i < 600; i += 1) rig.update(DT, 0, BALL_R, restZ);
  assert.equal(rig.ballInFrame, true, 'chase looks straight at the resting ball');

  rig.beginCameraFlyBack();
  let elapsed = 0;
  let exitT = -1;
  const totalFrames = Math.ceil(FLY_SECONDS / DT) + 2; // + margin for floating accumulation of DT
  for (let i = 0; i < totalFrames; i += 1) {
    rig.update(DT, 0, BALL_R, restZ);
    elapsed += DT;
    if (exitT < 0 && !rig.ballInFrame) exitT = elapsed;
  }
  assert.ok(elapsed > FLY_SECONDS);
  assert.ok(exitT > 0, 'the resting ball drops out of the frame during fly-back');
  assert.ok(exitT < FLY_SECONDS - 0.1, `ball leaves the frame at ${exitT.toFixed(2)} s — before the tee settles (${FLY_SECONDS} s)`);
  assertTeeFraming(rig, 'landed without re-tee');
  assert.equal(rig.ballInFrame, false, 'the resting ball at −185 m is not in the returned tee frame');

  // Once the ball is back on the tee (what FLY-BACK does when ballInFrame drops), the tee frame
  // contains it again.
  rig.update(DT, 0, BALL_TEE_Y, 0);
  assert.equal(rig.ballInFrame, true, 're-teed ball is in frame at the tee framing');
});

test('drone rig: cutToTee snaps mid-chase and mid-fly-back to the tee framing + tee fog; viewport resize keeps chasing', () => {
  const rig = createCameraRig(ASPECT, false);
  rig.setViewport(1280, 800);
  rig.armFollow();
  for (let i = 0; i < 120; i += 1) rig.update(DT, 0, 4 + i * 0.1, -20 - i); // chasing a moving ball
  assert.ok(rig.camera.fov !== TEE_FOV && rig.fogFar !== FOG_TEE_FAR);
  // Resize mid-flight: aspect updates, chase state (fov/fog) is untouched by the resize itself.
  const fovBefore = rig.camera.fov;
  const fogBefore = rig.fogFar;
  rig.setViewport(390, 844);
  close(rig.camera.aspect, 390 / 844, 1e-12, 'portrait aspect applied mid-flight');
  assert.equal(rig.camera.fov, fovBefore, 'resize does not alter the chase fov');
  assert.equal(rig.fogFar, fogBefore, 'resize does not alter the fog blend');
  rig.update(DT, 0, 4, -30);
  assert.ok(rig.camera.fov > fovBefore, 'chase keeps running after the resize');

  rig.cutToTee(); // R abort mid-flight
  assertTeeFraming(rig, 'cut mid-chase', 390 / 844);
  rig.setViewport(1280, 800);
  assertTeeFraming(rig, 'cut mid-chase desktop', ASPECT);

  // Cut mid-fly-back.
  rig.armFollow();
  for (let i = 0; i < 300; i += 1) rig.update(DT, 0, BALL_R, -120);
  rig.beginCameraFlyBack();
  for (let i = 0; i < 30; i += 1) rig.update(DT, 0, BALL_R, -120);
  assert.ok(rig.fogFar < FOG_FLY_FAR && rig.fogFar > FOG_TEE_FAR, 'mid fly-back: fog somewhere between');
  rig.cutToTee();
  assertTeeFraming(rig, 'cut mid-fly-back');

  // Next shot on the same rig: armFollow starts fresh from the tee.
  rig.armFollow();
  for (let i = 0; i < 60; i += 1) rig.update(DT, 0, BALL_TEE_Y, 0);
  assert.ok(rig.camera.fov > TEE_FOV, 'chase engages again on the next shot');
});

test('arc-view rig: armFollow and beginCameraFlyBack are no-ops, previewArc works, fog stays at the tee values; ball scale still applies', () => {
  const rig = createCameraRig(ASPECT, true);
  rig.setViewport(1280, 800);
  assert.equal(rig.arcView, true);
  const cam = rig.camera;

  // armFollow is a no-op: the camera never chases, however long we wait.
  rig.armFollow();
  for (let i = 0; i < 120; i += 1) rig.update(DT, 0, BALL_TEE_Y - i * 0.5, -i * 2);
  assertTeeFraming(rig, 'arc view: armFollow ignored');

  // previewArc: M4.5 eased re-aim with the tee position fixed and tee fog held.
  const perfect = solveLaunch(classifyOutcome(0, 0), 0, 0, NO_DRAW_RNG);
  const expected = computeArcFraming(perfect, TEE_POS, ASPECT)!;
  assert.ok(expected.fovDeg > TEE_FOV, 'PERFECT widens the lens a little');
  const LANDING_Z = -160;
  rig.previewArc(perfect);
  for (let i = 0; i < 60; i += 1) rig.update(DT, 0, BALL_R, LANDING_Z);
  close(cam.fov, expected.fovDeg, 1e-9, 'arc view settled fov');
  assert.deepEqual([cam.position.x, cam.position.y, cam.position.z], [TEE_POS[0], TEE_POS[1], TEE_POS[2]], 'arc view: position fixed at the tee');
  assert.equal(rig.fogNear, FOG_TEE_NEAR, 'arc view: fog near stays at tee');
  assert.equal(rig.fogFar, FOG_TEE_FAR, 'arc view: fog far stays at tee');

  // M6 applies in both modes: the ball at a 160 m landing gets a visible 9 px dot in the arc view.
  assert.ok(rig.ballScale > 10, `arc view landing dot scaled ×${rig.ballScale.toFixed(1)}`);
  close(
    apparentDiameterPx(BALL_R * rig.ballScale, Math.hypot(0, BALL_R - TEE_POS[1], LANDING_Z - TEE_POS[2]), cam.fov, 800),
    MIN_PX,
    1e-9,
    'arc view: landing ball sits exactly on the 9 px floor',
  );

  // beginCameraFlyBack returns false and leaves the arc framing alone (M4.5 instant cut at READY).
  assert.equal(rig.beginCameraFlyBack(), false, 'arc view: no animated fly-back');
  for (let i = 0; i < 30; i += 1) rig.update(DT, 0, BALL_R, LANDING_Z);
  close(cam.fov, expected.fovDeg, 1e-9, 'arc framing held (no fly-back)');
  assert.equal(rig.fogFar, FOG_TEE_FAR);

  // READY cut.
  rig.cutToTee();
  assertTeeFraming(rig, 'arc view READY cut');
  rig.update(DT, 0, BALL_TEE_Y, 0);
  assert.equal(rig.ballScale, 1, 'arc view: ball scale back to 1 at the tee');
});

// ---------------------------------------------------------------------------
// 3. State machine — the full loop with the real rig (wired like main.ts)
// ---------------------------------------------------------------------------

interface Sample {
  t: number;
  state: string;
  px: number;
  py: number;
  pz: number;
  fov: number;
  fogNear: number;
  fogFar: number;
  ballScale: number;
  ballInFrame: boolean;
  simX: number;
  simY: number;
  simZ: number;
}

interface MachineLog {
  states: { t: number; name: string }[];
  uiStates: { t: number; state: string }[];
  samples: Sample[];
  followArms: { t: number }[];
  arcCalls: { t: number }[];
  flyBackStarts: { t: number }[];
  labels: { t: number; label: ShotLabel; color: string }[];
  hiddenLabels: { t: number }[];
  counterResets: { t: number }[];
  ballResets: { t: number }[];
  trailClears: { t: number }[];
  resets: { t: number }[];
  aimRig: { t: number; visible: boolean }[];
}

/** The full game state machine + real crosshair/sim/trail/rig, driven by a manual clock (mirrors main.ts). */
function makeMachine(zoneName: string, opts: { arcView?: boolean; seed?: number } = {}) {
  const arcView = opts.arcView ?? false;
  const log: MachineLog = {
    states: [],
    uiStates: [],
    samples: [],
    followArms: [],
    arcCalls: [],
    flyBackStarts: [],
    labels: [],
    hiddenLabels: [],
    counterResets: [],
    ballResets: [],
    trailClears: [],
    resets: [],
    aimRig: [],
  };
  let now = 0;

  const fixture = resolveZoneFixture(zoneName);
  assert.ok(fixture, `unknown zone fixture ${zoneName}`);
  const crosshair = createCrosshair();
  const sim = createBallSim();
  const trail = createTrailBuffer(config.anim.trail.points);
  const rig = createCameraRig(ASPECT, arcView);
  rig.setViewport(1280, 800);

  const ctx = {
    crosshair,
    sim,
    trail,
    rng: createRng(opts.seed ?? 7),
    steer: { x: 0, y: 0 },
    forcedZone: fixture,
    outcome: null,
    shot: null,
    startX: 0,
    startY: 0,
    input: {
      resetDrag(): void {},
      sample(s: { x: number; y: number }): void {
        s.x = 0;
        s.y = 0;
      },
    },
    ui: {
      setSteering(): void {},
      setState(state: string): void {
        log.uiStates.push({ t: now, state });
      },
      updateTimerBar(): void {},
      placeTimerBar(): void {},
      showOutcome(label: ShotLabel, color: string): void {
        log.labels.push({ t: now, label, color });
      },
      hideOutcome(): void {
        log.hiddenLabels.push({ t: now });
      },
      recordShot(): void {},
      recordHoledShot(): void {},
      resetCounters(): void {
        log.counterResets.push({ t: now });
      },
      updateCounters(): void {},
    },
    setAimRigVisible(visible: boolean): void {
      log.aimRig.push({ t: now, visible });
    },
    setMarkerVisible(): void {},
    startClubSwing(): void {},
    advanceClubSwing(): void {},
    flashRings(): void {},
    resetImpactFx(): void {
      log.resets.push({ t: now });
    },
    resetBall(): void {
      log.ballResets.push({ t: now });
    },
    spinBall(): void {},
    freezeTrail(): void {},
    clearTrail(): void {
      log.trailClears.push({ t: now });
    },
    armCameraFollow(): void {
      log.followArms.push({ t: now });
      rig.armFollow();
    },
    previewShot(plan: Parameters<CameraRig['previewArc']>[0]): void {
      log.arcCalls.push({ t: now });
      rig.previewArc(plan);
    },
    startCameraFlyBack(): boolean {
      log.flyBackStarts.push({ t: now });
      return rig.beginCameraFlyBack();
    },
    isBallInFrame(): boolean {
      return rig.ballInFrame;
    },
    cutCameraToTee(): void {
      rig.cutToTee();
    },
  } as unknown as GameContext;

  const ready = createReadyState(ctx, () => swing);
  const swing = createSwingState(ctx, { ready: () => ready, impact: () => impact });
  const impact = createImpactState(ctx, { flight: () => flight, result: () => result, ready: () => ready });
  const flight = createFlightState(ctx, { roll: () => roll, ready: () => ready });
  const roll = createRollState(ctx, { result: () => result, ready: () => ready });
  const flyBack = createFlyBackState(ctx, { ready: () => ready });
  const result = createResultState(ctx, { flyBack: () => flyBack, ready: () => ready });

  let current: GameState = ready;
  const transition = (next: GameState | null): void => {
    if (next === null || next === current) return;
    current.exit();
    current = next;
    current.enter();
    log.states.push({ t: now, name: current.name });
  };
  ready.enter();
  // Drop boot-time READY events; tests look at transitions from the first gesture on.
  log.states.length = 0;
  log.uiStates.length = 0;
  log.aimRig.length = 0;
  log.ballResets.length = 0;
  log.trailClears.length = 0;
  log.resets.length = 0;
  log.hiddenLabels.length = 0;
  log.counterResets.length = 0;

  const step = (dt: number): void => {
    now += dt;
    transition(current.update(dt));
    // main.ts order: state update + transition, then the camera rig with the live ball position.
    rig.update(dt, sim.x, sim.y, sim.z);
    log.samples.push({
      t: now,
      state: current.name,
      px: rig.camera.position.x,
      py: rig.camera.position.y,
      pz: rig.camera.position.z,
      fov: rig.camera.fov,
      fogNear: rig.fogNear,
      fogFar: rig.fogFar,
      ballScale: rig.ballScale,
      ballInFrame: rig.ballInFrame,
      simX: sim.x,
      simY: sim.y,
      simZ: sim.z,
    });
  };
  const stepUntil = (pred: () => boolean, dt = DT, maxFrames = 6000): number => {
    let frames = 0;
    while (!pred() && frames < maxFrames) {
      step(dt);
      frames += 1;
    }
    return frames;
  };
  const advance = (seconds: number, dt = DT): void => {
    let left = seconds;
    while (left > EPS) {
      const s = Math.min(dt, left);
      step(s);
      left -= s;
    }
  };
  const gesture = (kind: 'key' | 'pointer', code: string): void => {
    transition(current.onGesture(kind, code));
  };
  const isTeeSample = (s: Sample): boolean =>
    s.px === TEE_POS[0] &&
    s.py === TEE_POS[1] &&
    s.pz === TEE_POS[2] &&
    s.fov === TEE_FOV &&
    s.fogNear === FOG_TEE_NEAR &&
    s.fogFar === FOG_TEE_FAR;

  return { log, ctx, sim, rig, step, advance, stepUntil, gesture, isTeeSample, now: () => now, name: () => current.name };
}

test('perfect shot (drone default): tee through IMPACT + the 0.45 s delay, chase in FLIGHT/ROLL, settle in RESULT, FLY-BACK home, exact tee framing at READY', () => {
  const m = makeMachine('perfect');
  m.gesture('key', 'Space');
  m.stepUntil(() => m.name() === 'IMPACT');
  const impactIdx = m.log.samples.length;
  m.stepUntil(() => m.name() === 'FLIGHT');
  const contactT = m.now();
  const contactIdx = m.log.samples.length - 1;

  // IMPACT: the camera + fog never leave the tee framing (every IMPACT frame).
  for (const s of m.log.samples.slice(impactIdx)) {
    if (s.state !== 'IMPACT') continue;
    assert.ok(m.isTeeSample(s), `IMPACT frame at t=${s.t.toFixed(3)} stays on the tee framing + tee fog`);
  }
  assert.deepEqual(m.log.followArms, [{ t: contactT }], 'drone chase armed once at contact (FLIGHT enter)');
  assert.equal(m.log.arcCalls.length, 1, 'arc-view call attempted at FLIGHT enter only');

  // Run through the whole flight to landing (ROLL), then analyse every FLIGHT frame.
  m.stepUntil(() => m.name() === 'ROLL');
  const flightSamples = m.log.samples.filter((s) => s.state === 'FLIGHT');
  assert.ok(flightSamples.length > 100, 'PERFECT stays airborne for a while');
  // FLIGHT + delay: tee framing bit-exact until camera.follow.delaySeconds after FLIGHT enter.
  for (const s of flightSamples) {
    if (s.t - contactT <= FOLLOW.delaySeconds - 1e-9) {
      assert.ok(m.isTeeSample(s), `tee hold at FLIGHT +${(s.t - contactT).toFixed(3)} s (delay ${FOLLOW.delaySeconds} s)`);
    }
  }
  const firstMoved = flightSamples.find((s) => !m.isTeeSample(s));
  assert.ok(firstMoved !== undefined, 'the chase engages after the delay');
  const moveDt = firstMoved.t - contactT;
  assert.ok(
    moveDt >= FOLLOW.delaySeconds - 1e-9 && moveDt <= FOLLOW.delaySeconds + 2 * DT + 1e-9,
    `first camera motion ${moveDt.toFixed(4)} s after contact (delay ${FOLLOW.delaySeconds} s)`,
  );

  // Chase: moves every frame after the delay until landing; fov rises monotonically never past 55;
  // fog opens monotonically never past the flight values; camera-to-ball distance is larger than
  // |offset| while the ball is moving fast (damped lag), i.e. the drone trails the ball.
  let lastFov = firstMoved.fov;
  let lastNear = firstMoved.fogNear;
  let lastFar = firstMoved.fogFar;
  let midFlightDist = 0;
  let midFlightScale = 0;
  for (const s of flightSamples) {
    if (s.t <= firstMoved.t + 1e-12) continue;
    assert.ok(s.fov >= lastFov - 1e-12 && s.fov <= FOLLOW.flightFov, 'fov eases monotonically toward flightFov');
    assert.ok(s.fogNear >= lastNear - 1e-12 && s.fogNear <= FOG_FLY_NEAR, 'fog near opens toward flightNearM');
    assert.ok(s.fogFar >= lastFar - 1e-12 && s.fogFar <= FOG_FLY_FAR, 'fog far opens toward flightFarM');
    lastFov = s.fov;
    lastNear = s.fogNear;
    lastFar = s.fogFar;
    const d = Math.hypot(s.px - s.simX, s.py - s.simY, s.pz - s.simZ);
    if (d > midFlightDist) {
      midFlightDist = d;
      midFlightScale = s.ballScale;
    }
  }
  const lastFlight = flightSamples[flightSamples.length - 1]!;
  assert.ok(lastFlight.fov > TEE_FOV + 10, `lens opened by landing: fov ${lastFlight.fov.toFixed(1)}°`);
  assert.ok(lastFlight.fogFar > FOG_TEE_FAR * 10, `flight fog open by landing: near ${lastFlight.fogNear.toFixed(1)} / far ${lastFlight.fogFar.toFixed(0)} m`);
  assert.ok(midFlightDist > FOLLOW_DIST + 3, `mid-flight chase lag: camera ${midFlightDist.toFixed(1)} m behind the ball (> |offset| ${FOLLOW_DIST.toFixed(2)} m)`);
  assert.ok(midFlightScale > 2.5, `ball scaled ×${midFlightScale.toFixed(2)} at range (min apparent ${MIN_PX} px)`);

  // ROLL: chase keeps running; the camera closes in on the rolling ball.
  const rollStart = m.log.samples[m.log.samples.length - 1]!;
  const rollStartDist = Math.hypot(rollStart.px - rollStart.simX, rollStart.py - rollStart.simY, rollStart.pz - rollStart.simZ);
  assert.ok(rollStartDist > FOLLOW_DIST, 'still closing in when the ball lands');

  // RESULT: ball at rest, the chase settles at |offset| behind/above it and holds.
  m.stepUntil(() => m.name() === 'RESULT');
  m.stepUntil(() => m.name() === 'FLY-BACK');
  // The last sample recorded with state RESULT is the camera at the instant RESULT expires.
  const resultSamples = m.log.samples.filter((s) => s.state === 'RESULT');
  const lastResult = resultSamples[resultSamples.length - 1]!;
  assert.ok(resultSamples.length > 100, 'RESULT held ~2.2 s');
  const restDist = Math.hypot(lastResult.px - lastResult.simX, lastResult.py - lastResult.simY, lastResult.pz - lastResult.simZ);
  close(restDist, FOLLOW_DIST, 0.15, 'RESULT hold: camera settled at |offset| from the resting ball');
  close(lastResult.fov, FOLLOW.flightFov, 0.2, 'RESULT hold: fov settled near flightFov');
  assert.ok(lastResult.fogNear > FOG_FLY_NEAR - 1.5 && lastResult.fogFar > FOG_FLY_FAR - 10, 'RESULT hold: flight fog settled');
  assert.ok(Math.hypot(lastResult.simX, lastResult.simZ) > 150, `resting ball ~${Math.hypot(lastResult.simX, lastResult.simZ).toFixed(1)} m downrange`);

  // FLY-BACK: started exactly when RESULT expired (the next state update after the last RESULT frame),
  // lasts camera.flyBack.seconds.
  const fbStartT = m.log.flyBackStarts[0]!.t;
  close(fbStartT, lastResult.t + DT, 1e-9, 'fly-back starts when RESULT expires');
  // Fly the whole FLY-BACK phase out to READY.
  m.stepUntil(() => m.name() === 'READY');
  const fbSamples = m.log.samples.filter((s) => s.state === 'FLY-BACK');
  const readySample = m.log.samples.find((s) => s.state === 'READY')!;
  assert.ok(readySample !== undefined, 'READY reached after FLY-BACK');
  const fbDuration = readySample.t - fbStartT;
  assert.ok(
    fbDuration >= FLY_SECONDS - 1e-9 && fbDuration <= FLY_SECONDS + DT + 1e-9,
    `FLY-BACK lasted ${fbDuration.toFixed(4)} s (camera.flyBack.seconds = ${FLY_SECONDS} s)`,
  );
  // Mid fly-back: the sample half-way through (frame 45 of ~90) has advanced the rig's fly-back clock
  // by 46 frames (the entry frame's rig.update runs after FLY-BACK.enter starts the ease), so the
  // eased parameter is inOutCubic(46·dt / seconds) ≈ 0.533. Position, look/fov follow that exact ease
  // between the camera at the last RESULT frame and the tee framing.
  const midIdx = fbSamples.findIndex((s) => s.t - fbStartT >= FLY_SECONDS / 2 - 1e-9);
  const mid = fbSamples[midIdx]!;
  const e = easeInOutCubic(((midIdx + 1) * DT) / FLY_SECONDS);
  assert.ok(e > 0.45 && e < 0.56, `mid fly-back eased ≈ 0.5 (${e.toFixed(4)})`);
  close(mid.pz, lastResult.pz + (TEE_POS[2] - lastResult.pz) * e, 1e-9, 'mid fly-back z follows the eased lerp');
  close(mid.py, lastResult.py + (TEE_POS[1] - lastResult.py) * e, 1e-9, 'mid fly-back y follows the eased lerp');
  close(mid.fov, lastResult.fov + (TEE_FOV - lastResult.fov) * e, 1e-9, 'mid fly-back fov follows the eased lerp');
  close(mid.fogNear, lastResult.fogNear + (FOG_TEE_NEAR - lastResult.fogNear) * e, 1e-9, 'mid fly-back fog near follows the eased lerp');
  close(mid.fogFar, lastResult.fogFar + (FOG_TEE_FAR - lastResult.fogFar) * e, 1e-9, 'mid fly-back fog far follows the eased lerp');

  // UI resets at FLY-BACK enter: counters zeroed, overlay state 'flyback'. M7 polish: the shot
  // label is NOT yanked down here — it stays up and CSS fades it out over the first ~0.3 s of
  // the flight home (`[data-state="flyback"] .shot-label.is-visible`); READY's hideOutcome
  // removes the class for good.
  assert.ok(!m.log.hiddenLabels.some((x) => x.t === fbStartT), 'label stays up as FLY-BACK begins (fades via CSS)');
  assert.ok(m.log.hiddenLabels.some((x) => x.t >= readySample.t - 1e-9), 'label removed at READY');
  assert.ok(m.log.counterResets.some((x) => x.t === fbStartT), 'counters reset at FLY-BACK enter');
  assert.equal(m.log.uiStates.find((x) => x.t === fbStartT)?.state, 'flyback');

  // Out-of-frame re-tee: the resting ball leaves the frame during FLY-BACK and is re-teed BEFORE READY.
  const firstOut = fbSamples.findIndex((s) => !s.ballInFrame);
  assert.ok(firstOut > 0, 'resting ball drops out of frame during fly-back');
  const reTee = m.log.ballResets.find((x) => x.t > fbStartT && x.t < readySample.t);
  assert.ok(reTee !== undefined, 'ball re-teed out of frame during FLY-BACK (before READY)');
  assert.ok(reTee.t >= fbSamples[firstOut]!.t, 're-tee happens only after the ball has left the frame');
  const afterReTee = m.log.samples.find((s) => s.t >= reTee.t)!;
  assert.deepEqual([afterReTee.simX, afterReTee.simY, afterReTee.simZ], [0, BALL_TEE_Y, 0], 'sim back on the tee at re-tee');
  assert.ok(m.log.trailClears.some((x) => x.t === reTee.t), 'trail cleared at the same re-tee');
  assert.ok(reTee.t < readySample.t, 're-tee precedes READY (tee settles with the ball already on it)');

  // READY: every READY frame is the exact tee framing + tee fog; teed ball in frame at scale 1.
  for (const s of m.log.samples.filter((x) => x.state === 'READY')) {
    assert.ok(m.isTeeSample(s), 'READY frame is bit-exact tee framing + tee fog');
    assert.equal(s.ballScale, 1, 'READY: ball scale 1');
    assert.equal(s.ballInFrame, true, 'READY: teed ball in frame');
  }
  assert.equal(m.sim.phase, 'idle');
  assert.equal(m.log.uiStates[m.log.uiStates.length - 1]!.state, 'ready');
  // And the next shot works.
  m.gesture('key', 'Space');
  assert.equal(m.name(), 'SWING');
  assert.equal(m.log.followArms.length, 1, 'no extra chase armed until the next contact');
});

test('chunk (short flight): the chase still engages after the delay, settles behind the short ball, and flies home clean', () => {
  const m = makeMachine('chunk', { seed: 11 });
  m.gesture('key', 'Space');
  m.stepUntil(() => m.name() === 'IMPACT');
  m.stepUntil(() => m.name() === 'FLIGHT');
  const contactT = m.now();
  assert.deepEqual(m.log.followArms, [{ t: contactT }]);

  // Flight time of the chunk fixture is short but longer than the delay: the chase still engages.
  m.stepUntil(() => m.name() === 'ROLL');
  const flightSamples = m.log.samples.filter((s) => s.state === 'FLIGHT');
  const flightSeconds = flightSamples.length * DT;
  assert.ok(flightSeconds > FOLLOW.delaySeconds, `chunk flight ${flightSeconds.toFixed(2)} s > delay ${FOLLOW.delaySeconds} s`);
  const moved = flightSamples.filter((s) => !m.isTeeSample(s));
  assert.ok(moved.length > 0, 'chase engages during the short flight');
  for (const s of flightSamples) {
    if (s.t - contactT <= FOLLOW.delaySeconds - 1e-9) assert.ok(m.isTeeSample(s), 'tee held through the delay');
  }
  const last = flightSamples[flightSamples.length - 1]!;
  assert.ok(last.fov > TEE_FOV, 'lens starts opening on the short flight');
  assert.ok(last.fogNear > FOG_TEE_NEAR, 'fog starts opening on the short flight');

  // ROLL → RESULT → FLY-BACK → READY; no NaN anywhere, clean tee framing at READY.
  m.stepUntil(() => m.name() === 'RESULT');
  m.stepUntil(() => m.name() === 'FLY-BACK');
  m.stepUntil(() => m.name() === 'READY');
  const names = m.log.states.map((x) => x.name);
  assert.deepEqual(names, ['SWING', 'IMPACT', 'FLIGHT', 'ROLL', 'RESULT', 'FLY-BACK', 'READY']);
  for (const s of m.log.samples) {
    assert.ok(Number.isFinite(s.px) && Number.isFinite(s.py) && Number.isFinite(s.pz) && Number.isFinite(s.fov), 'no NaN in the camera');
    assert.ok(Number.isFinite(s.fogNear) && Number.isFinite(s.fogFar) && s.fogNear < s.fogFar, 'fog stays ordered');
  }
  const ready = m.log.samples.find((s) => s.state === 'READY')!;
  assert.ok(m.isTeeSample(ready), 'READY lands on the exact tee framing');
  // Short chunk rests close to the tee, still well out of the tee frame → re-teed during fly-back.
  assert.ok(m.log.ballResets.some((x) => x.t > m.log.flyBackStarts[0]!.t && x.t < ready.t), 'short ball re-teed during fly-back');
});

test('MISS (M7): camera never leaves the tee; RESULT hands straight to READY — the stationary FLY-BACK is skipped entirely', () => {
  const m = makeMachine('miss');
  m.gesture('key', 'Space');
  m.stepUntil(() => m.name() === 'IMPACT');
  m.stepUntil(() => m.name() === 'RESULT');
  const resultT = m.now();
  m.stepUntil(() => m.name() === 'READY');
  const names = m.log.states.map((x) => x.name);
  assert.deepEqual(names, ['SWING', 'IMPACT', 'RESULT', 'READY'], 'MISS skips FLIGHT/ROLL and the stationary FLY-BACK');
  assert.equal(m.log.followArms.length, 0, 'no chase armed for a whiff');
  assert.equal(m.log.arcCalls.length, 0, 'no arc call for a whiff');
  assert.equal(m.log.flyBackStarts.length, 0, 'no fly-back started for a whiff (nothing left the tee)');
  for (const s of m.log.samples) {
    assert.ok(m.isTeeSample(s), `MISS frame (${s.state}) stays bit-exact on the tee framing + tee fog`);
    assert.equal(s.ballScale, 1, 'MISS: ball scale stays 1');
  }
  // Natural expiry still holds RESULT for anim.resultHoldSeconds, then READY on the next frame.
  const readyT = m.log.samples.find((s) => s.state === 'READY')!.t;
  const hold = readyT - resultT;
  assert.ok(
    hold >= config.anim.resultHoldSeconds - 1e-9 && hold <= config.anim.resultHoldSeconds + 2 * DT + 1e-9,
    `MISS RESULT hold ${hold.toFixed(4)} s (anim.resultHoldSeconds = ${config.anim.resultHoldSeconds} s), no 1.5 s fly-back after it`,
  );
  assert.equal(m.log.samples.some((s) => s.state === 'FLY-BACK'), false, 'never a FLY-BACK frame');
  assert.equal(m.sim.phase, 'idle');
  assert.deepEqual([m.sim.x, m.sim.y, m.sim.z], [0, BALL_TEE_Y, 0], 'ball still on the tee');
  // READY is clean and the next shot plays normally.
  assert.equal(m.log.uiStates[m.log.uiStates.length - 1]!.state, 'ready');
  assert.ok(m.isTeeSample(m.log.samples[m.log.samples.length - 1]!), 'READY frame is bit-exact tee framing + tee fog');
  m.gesture('key', 'Space');
  assert.equal(m.name(), 'SWING', 'next shot starts from READY');
});

test('R mid-FLIGHT: instant cut to the tee framing + tee fog + clean READY; the next shot plays normally', () => {
  const m = makeMachine('perfect');
  m.gesture('key', 'Space');
  m.stepUntil(() => m.name() === 'IMPACT');
  m.stepUntil(() => m.name() === 'FLIGHT');
  const contactT = m.now();
  m.advance(1.2); // well into the chase
  const before = m.log.samples[m.log.samples.length - 1]!;
  assert.ok(before.state === 'FLIGHT');
  assert.ok(!m.isTeeSample(before), 'camera is chasing before the abort');
  assert.ok(before.fov > TEE_FOV + 5 && before.fogFar > FOG_TEE_FAR * 10, 'fov + fog opened before the abort');
  assert.ok(m.sim.distanceM > 10, 'ball is in the air');

  const beforeIdx = m.log.samples.length;
  m.gesture('key', 'KeyR');
  const abortT = m.now();
  assert.equal(m.name(), 'READY', 'R abort → READY immediately');
  // Clean READY: ball re-teed, sim idle, trail cleared, label hidden, rings visible, UI ready.
  assert.equal(m.sim.phase, 'idle');
  assert.deepEqual([m.sim.x, m.sim.y, m.sim.z], [0, BALL_TEE_Y, 0]);
  assert.equal(m.log.uiStates[m.log.uiStates.length - 1]!.state, 'ready');
  assert.ok(m.log.ballResets.some((x) => x.t === abortT));
  assert.ok(m.log.hiddenLabels.some((x) => x.t === abortT));
  // The next rendered frame is already bit-exact tee framing + tee fog + scale 1.
  m.step(DT);
  const after = m.log.samples[beforeIdx]!;
  assert.equal(after.state, 'READY');
  assert.ok(m.isTeeSample(after), 'R abort mid-flight: camera + fog snapped home');
  assert.equal(after.ballScale, 1, 'ball scale back to 1');
  // FLY-BACK is skipped by the abort (READY came straight from FLIGHT).
  assert.equal(m.log.flyBackStarts.length, 0);
  assert.equal(m.log.states[m.log.states.length - 1]!.name, 'READY');

  // Next shot: full loop works, chase engages at the same delay again.
  m.gesture('key', 'Space');
  m.stepUntil(() => m.name() === 'FLIGHT');
  const secondContact = m.now();
  assert.ok(secondContact > contactT + 1.2);
  m.advance(0.3);
  const hold = m.log.samples[m.log.samples.length - 1]!;
  assert.ok(m.isTeeSample(hold), 'second shot: tee held again during the delay');
  m.advance(0.4);
  const chasing = m.log.samples[m.log.samples.length - 1]!;
  assert.ok(!m.isTeeSample(chasing) && chasing.fov > TEE_FOV, 'second shot: chase engages after the delay');
  assert.equal(m.log.followArms.length, 2);
  // And it can be finished to READY cleanly.
  m.stepUntil(() => m.name() === 'READY');
  assert.ok(m.isTeeSample(m.log.samples[m.log.samples.length - 1]!), 'second shot lands on the tee framing');
});

test('FLY-BACK: only R acts (other keys / pointer ignored); R mid-fly-back cuts to a clean READY with the exact tee framing', () => {
  const m = makeMachine('perfect');
  m.gesture('key', 'Space');
  m.stepUntil(() => m.name() === 'IMPACT');
  m.stepUntil(() => m.name() === 'FLIGHT');
  m.stepUntil(() => m.name() === 'FLY-BACK');
  const fbStartT = m.now();
  m.advance(0.3);
  assert.equal(m.name(), 'FLY-BACK');
  const mid = m.log.samples[m.log.samples.length - 1]!;
  assert.ok(!m.isTeeSample(mid) && mid.fogFar > FOG_TEE_FAR, 'mid fly-back: camera + fog still on the way home');
  assert.ok(mid.fov < FOLLOW.flightFov && mid.fov > TEE_FOV, 'mid fly-back: fov between 34° and 55°');

  for (const [kind, code] of [
    ['key', 'Space'],
    ['key', 'KeyP'],
    ['key', 'KeyW'],
    ['key', 'ArrowUp'],
    ['pointer', ''],
  ] as const) {
    m.gesture(kind, code);
    assert.equal(m.name(), 'FLY-BACK', `${kind} ${code} is ignored during FLY-BACK`);
  }
  // Still flying home on the original clock.
  assert.ok(m.now() - fbStartT < FLY_SECONDS, 'ignored input does not skip or restart the fly-back');

  m.gesture('key', 'KeyR');
  assert.equal(m.name(), 'READY');
  // Ball was re-teed during fly-back (out-of-frame) or by READY; either way it is on the tee now.
  assert.deepEqual([m.sim.x, m.sim.y, m.sim.z], [0, BALL_TEE_Y, 0]);
  assert.equal(m.sim.phase, 'idle');
  assert.equal(m.log.uiStates[m.log.uiStates.length - 1]!.state, 'ready');
  m.step(DT);
  const after = m.log.samples[m.log.samples.length - 1]!;
  assert.ok(m.isTeeSample(after), 'R mid-fly-back: camera + fog snapped to the tee');
  assert.equal(after.ballScale, 1);
  assert.equal(after.ballInFrame, true);
});

test('arc debug view (arcView = true): M4.5 fixed-tee re-aim, no drone chase, tee fog throughout, instant cut at READY', () => {
  const m = makeMachine('perfect', { arcView: true, seed: 7 });
  const perfect = solveLaunch(classifyOutcome(0, 0), 0, 0, NO_DRAW_RNG);
  const expected = computeArcFraming(perfect, TEE_POS, ASPECT)!;
  assert.ok(m.rig.arcView);

  m.gesture('key', 'Space');
  m.stepUntil(() => m.name() === 'IMPACT');
  m.stepUntil(() => m.name() === 'FLIGHT');
  const contactT = m.now();
  // Both camera calls are made at FLIGHT enter; the rig honours only the arc view.
  assert.deepEqual(m.log.followArms, [{ t: contactT }]);
  assert.deepEqual(m.log.arcCalls, [{ t: contactT }]);
  const atContact = m.log.samples[m.log.samples.length - 1]!;
  // The ease starts at FLIGHT enter (contact) and advances by one frame on that same frame's rig
  // update — inOutCubic is slow to start, so the contact frame is still all but the tee framing.
  const arcEaseSeconds = config.camera.arcPreview.transitionMs / 1000;
  const contactEase = easeInOutCubic(DT / arcEaseSeconds);
  close(atContact.fov, TEE_FOV + (expected.fovDeg - TEE_FOV) * contactEase, 1e-9, 'contact frame: just started easing from the tee fov');
  assert.ok(atContact.fov < TEE_FOV + 0.1, 'contact frame is visually still the tee framing');

  // Let the 250 ms ease finish during FLIGHT: the camera re-aims at the fixed tee position.
  m.advance(0.6);
  const settled = m.log.samples[m.log.samples.length - 1]!;
  close(settled.fov, expected.fovDeg, 1e-6, 'arc framing fov after the ease (not the 55° drone lens)');
  assert.ok(settled.fov !== FOLLOW.flightFov, 'no drone FOV');
  // Run to FLY-BACK: every sample of the whole shot stays at the fixed tee position with tee fog,
  // and the fov never exceeds the arc framing.
  m.stepUntil(() => m.name() === 'RESULT', DT, 2000);
  m.advance(1.0);
  m.stepUntil(() => m.name() === 'FLY-BACK');
  const fbStartT = m.now();
  for (const s of m.log.samples) {
    assert.deepEqual([s.px, s.py, s.pz], [TEE_POS[0], TEE_POS[1], TEE_POS[2]], 'arc view: camera position never leaves the tee');
    assert.equal(s.fogNear, FOG_TEE_NEAR, 'arc view: fog near stays at the tee value');
    assert.equal(s.fogFar, FOG_TEE_FAR, 'arc view: fog far stays at the tee value');
    assert.ok(s.fov >= TEE_FOV - 1e-9 && s.fov <= expected.fovDeg + 1e-9, 'arc view: fov only eases to the arc framing');
    assert.ok(s.px !== undefined && Number.isFinite(s.ballScale));
  }
  assert.equal(m.log.samples.find((s) => s.state === 'RESULT') !== undefined, true);
  // Ball at the landing point gets the minimum apparent size (a visible dot for judging carry).
  assert.ok(Math.max(...m.log.samples.filter((s) => s.state === 'FLIGHT' || s.state === 'RESULT').map((s) => s.ballScale)) > 5, 'arc view: ball scaled up for the landing dot');

  // M4.5 handoff: FLY-BACK does not animate — the very next frame is READY and the cut restores the tee framing.
  m.step(DT);
  assert.equal(m.name(), 'READY', 'arc view: FLY-BACK hands straight to READY');
  assert.ok(m.now() - fbStartT <= DT + 1e-12);
  const after = m.log.samples[m.log.samples.length - 1]!;
  assert.ok(m.isTeeSample(after), 'arc view: READY is the instant M4.5 cut back to the tee framing + tee fog');
  assert.equal(after.ballScale, 1);
  // Next shot re-aims from the tee again.
  m.gesture('key', 'Space');
  m.stepUntil(() => m.name() === 'FLIGHT');
  m.advance(0.6);
  const second = m.log.samples[m.log.samples.length - 1]!;
  close(second.fov, expected.fovDeg, 1e-6, 'second arc shot re-aims the same way');
});

test('arc debug view + MISS: no re-aim, RESULT → READY directly (M7: no FLY-BACK), tee fog throughout', () => {
  const m = makeMachine('miss', { arcView: true });
  m.gesture('key', 'Space');
  m.stepUntil(() => m.name() === 'RESULT');
  m.stepUntil(() => m.name() === 'READY', DT, 1000);
  const names = m.log.states.map((x) => x.name);
  assert.deepEqual(names, ['SWING', 'IMPACT', 'RESULT', 'READY'], 'MISS skips FLY-BACK in the arc view too');
  assert.equal(m.log.arcCalls.length, 0, 'MISS never re-aims');
  assert.equal(m.log.followArms.length, 0);
  assert.equal(m.log.flyBackStarts.length, 0, 'no fly-back attempted for a whiff');
  for (const s of m.log.samples) assert.ok(m.isTeeSample(s), 'arc view MISS: tee framing + tee fog throughout');
  assert.equal(m.log.samples.some((s) => s.state === 'FLY-BACK'), false, 'never a FLY-BACK frame');
});

test('arc off (default): armFollow drives the chase; previewArc does nothing; Q — both rigs share the same config', () => {
  // Drone rig ignores previewArc: arming follow then previewing an arc plan must not move the framing
  // off the drone path (camera stays tee during the delay, then chases).
  const rig = createCameraRig(ASPECT, false);
  rig.setViewport(1280, 800);
  const hook = solveLaunch(classifyOutcome(-0.75, 0), -0.75, 0, NOISE_RNG);
  const arc = computeArcFraming(hook, TEE_POS, ASPECT)!;
  rig.armFollow();
  rig.previewArc(hook);
  for (let i = 0; i < 20; i += 1) rig.update(DT, 0, BALL_TEE_Y, 0);
  expectTeeHold(rig, 'drone rig: previewArc ignored during the delay');
  for (let i = 0; i < 120; i += 1) rig.update(DT, 0, BALL_TEE_Y, 0);
  close(rig.camera.fov, FOLLOW.flightFov, 0.1, 'drone rig: chases to flightFov, not the arc fov');
  assert.ok(Math.abs(rig.camera.fov - arc.fovDeg) > 1 || Math.abs(arc.fovDeg - FOLLOW.flightFov) < 1e-9, 'drone fov ≠ arc fov');
  assert.ok(rig.fogFar > FOG_TEE_FAR * 10, 'drone rig: flight fog opens');
  // The arc-view rig ignores armFollow (already covered above).
  const arcRig = createCameraRig(ASPECT, true);
  arcRig.armFollow();
  for (let i = 0; i < 120; i += 1) arcRig.update(DT, 0, BALL_TEE_Y, 0);
  assertTeeFraming(arcRig, 'arc rig: armFollow ignored');
});
