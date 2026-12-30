import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config, type ShotLabel } from '../src/config.ts';
import { createCrosshair } from '../src/systems/crosshair.ts';
import { createRng } from '../src/systems/rng.ts';
import { resolveZoneFixture } from '../src/systems/impact-model.ts';
import { createBallSim, type LaunchParams } from '../src/systems/ballistics.ts';
import { createTrailBuffer } from '../src/systems/trail.ts';
import { createCameraRig } from '../src/systems/camera.ts';
import { createReadyState } from '../src/states/ready.ts';
import { createSwingState } from '../src/states/swing.ts';
import { createImpactState } from '../src/states/impact.ts';
import { createFlightState } from '../src/states/flight.ts';
import { createRollState } from '../src/states/roll.ts';
import { createResultState } from '../src/states/result.ts';
import { createFlyBackState } from '../src/states/flyback.ts';
import type { GameContext, GameState } from '../src/states/game-state.ts';
import {
  clubFadeSeconds,
  clubFollowSeconds,
  clubSwingSeconds,
  createClubPose,
  sampleClubSwing,
} from '../src/view/club.ts';

/**
 * M5 — club & impact animation.
 *
 * 1. The pure club timeline (view/club.ts sampleClubSwing): the face centre
 *    starts below the tee framing and lands EXACTLY on the marker's final
 *    position at contact, accelerating in, then decelerates through the
 *    follow-through and fades out. The impact-model geometry shows up in the
 *    numbers: the top-rim whiff clears the ball, the bottom-rim chunk passes
 *    below it.
 * 2. The IMPACT state inside the real state machine (real crosshair, RNG, ball
 *    sim and camera rig; mocked view/UI sinks recording timestamps):
 *    SWING expiry → IMPACT (anim.clubSwingMs) → FLIGHT (ball launches, arc
 *    camera ease starts, rings flash + label pops at contact) or RESULT (whiff:
 *    no flash, no launch, ball never moves). R aborts IMPACT to a clean READY.
 *    Hidden P early shots take the same IMPACT path as timer expiry.
 */

const DT = 1 / 60;
const SWING_SECONDS = clubSwingSeconds();
const FOLLOW_SECONDS = clubFollowSeconds();
const FADE_SECONDS = clubFadeSeconds();
const TIMING_EPS = 1e-9;
const RING_M = config.rings.radiusMultiple * config.scene.ball.radiusM;
const DEG = Math.PI / 180;

interface Timed<T> {
  t: number;
  data: T;
}

interface MachineLog {
  states: { t: number; name: string }[];
  labels: { t: number; label: ShotLabel; color: string }[];
  hiddenLabels: { t: number }[];
  flashes: { t: number; color: string }[];
  clubStarts: { t: number; x: number; y: number }[];
  clubAdvances: { t: number; dt: number }[];
  resets: { t: number }[];
  aimRig: { t: number; visible: boolean }[];
  marker: { t: number; visible: boolean }[];
  /** M6: ctx.armCameraFollow() calls (FLIGHT enter, one per flying shot). */
  follows: { t: number }[];
  /** ctx.previewShot(plan) calls (FLIGHT enter; the rig ignores them in the default drone mode). */
  previews: { t: number }[];
  /** ctx.startCameraFlyBack() calls (FLY-BACK enter). */
  flyBackStarts: { t: number }[];
  counterUpdates: { t: number; distanceM: number; apexM: number }[];
  uiStates: { t: number; state: string }[];
  /** Camera lens FOV after each frame's rig update (mirrors main.ts: state update, then cameraRig.update). */
  camFovs: { t: number; fov: number; state: string }[];
}

/** The full game state machine wired like main.ts, driven by a manual clock. */
function makeMachine(zoneName: string, seed = 20261229) {
  const log: MachineLog = {
    states: [],
    labels: [],
    hiddenLabels: [],
    flashes: [],
    clubStarts: [],
    clubAdvances: [],
    resets: [],
    aimRig: [],
    marker: [],
    follows: [],
    previews: [],
    flyBackStarts: [],
    counterUpdates: [],
    uiStates: [],
    camFovs: [],
  };
  let now = 0;

  const fixture = resolveZoneFixture(zoneName);
  assert.ok(fixture, `unknown zone fixture ${zoneName}`);
  const crosshair = createCrosshair();
  const sim = createBallSim();
  const trail = createTrailBuffer(config.anim.trail.points);
  // M6: the default drone-follow rig (arcView = false) — same as booting without ?arc=1.
  const rig = createCameraRig(1280 / 800, false);

  const ctx = {
    crosshair,
    sim,
    trail,
    rng: createRng(seed),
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
      resetCounters(): void {},
      updateCounters(distanceM: number, apexM: number): void {
        log.counterUpdates.push({ t: now, distanceM, apexM });
      },
    },
    setAimRigVisible(visible: boolean): void {
      log.aimRig.push({ t: now, visible });
    },
    setMarkerVisible(visible: boolean): void {
      log.marker.push({ t: now, visible });
    },
    startClubSwing(x: number, y: number): void {
      log.clubStarts.push({ t: now, x, y });
    },
    advanceClubSwing(dt: number): void {
      log.clubAdvances.push({ t: now, dt });
    },
    flashRings(color: string): void {
      log.flashes.push({ t: now, color });
    },
    resetImpactFx(): void {
      log.resets.push({ t: now });
    },
    resetBall(): void {},
    spinBall(): void {},
    freezeTrail(): void {},
    clearTrail(): void {},
    armCameraFollow(): void {
      log.follows.push({ t: now });
      rig.armFollow();
    },
    previewShot(plan: LaunchParams): void {
      log.previews.push({ t: now });
      rig.previewArc(plan); // no-op in the drone rig (arc debug view only)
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
  log.states.length = 0; // drop the boot-time READY entry; tests look at transitions from here on
  log.resets.length = 0;
  log.hiddenLabels.length = 0;

  const step = (dt: number): void => {
    now += dt;
    transition(current.update(dt));
    // main.ts: cameraRig.update(dt, ball position) right after the state update.
    rig.update(dt, sim.x, sim.y, sim.z);
    log.camFovs.push({ t: now, fov: rig.camera.fov, state: current.name });
  };
  const advance = (seconds: number, dt = DT): void => {
    let left = seconds;
    while (left > TIMING_EPS) {
      const s = Math.min(dt, left);
      step(s);
      left -= s;
    }
  };
  const stepUntil = (pred: () => boolean, dt = DT, maxFrames = 5000): number => {
    let frames = 0;
    while (!pred() && frames < maxFrames) {
      step(dt);
      frames += 1;
    }
    return frames;
  };
  const gesture = (kind: 'key' | 'pointer', code: string): void => {
    transition(current.onGesture(kind, code));
  };
  const last = <T>(items: readonly Timed<T>[]): Timed<T> => {
    const entry = items[items.length - 1];
    assert.ok(entry !== undefined, 'expected a logged event');
    return entry;
  };

  return {
    log,
    ctx,
    sim,
    crosshair,
    rig,
    step,
    advance,
    stepUntil,
    gesture,
    last,
    now: (): number => now,
    name: (): string => current.name,
  };
}

// ---------------------------------------------------------------------------
// 1. Pure club timeline + impact geometry
// ---------------------------------------------------------------------------

test('club sweep: entry below the screen → exact face-centre contact on the marker point → decelerating follow-through → smooth fade', () => {
  const pose = createClubPose();
  const xRing = 0.35;
  const yRing = -0.5;
  const contactX = xRing * RING_M;
  const contactY = yRing * RING_M;
  const entryX = config.club.sweep.entryXRingRadii * RING_M;
  const entryY = config.club.sweep.entryYRingRadii * RING_M;
  const sweepPower = config.club.sweep.easing === 'inCubic' ? 3 : 2;

  // t = 0: the entry pose, closer to the camera, rotations at their entry offsets.
  sampleClubSwing(0, xRing, yRing, pose);
  assert.equal(pose.x, entryX);
  assert.equal(pose.y, entryY);
  assert.equal(pose.z, config.club.sweep.entryDepthM);
  assert.equal(pose.rollDeg, config.club.sweep.entryRollDeg);
  assert.equal(pose.yawDeg, config.club.sweep.entryYawDeg);
  assert.equal(pose.pitchDeg, config.club.sweep.entryPitchDeg);
  assert.equal(pose.alpha, 1);
  assert.equal(pose.finished, false);

  // The entry pose is fully below the bottom of the tee framing (camera-parallel
  // target frame: visible half-height at the entry depth = depth × tan(fov/2)).
  const cam = config.camera.initial;
  const camToBall = Math.hypot(cam.lookAt[0] - cam.pos[0], cam.lookAt[1] - cam.pos[1], cam.lookAt[2] - cam.pos[2]);
  const entryDepth = camToBall - config.club.sweep.entryDepthM;
  const entryHalfHeight = entryDepth * Math.tan((cam.fov / 2) * DEG);
  const headHalfHeight = Math.abs(Math.sin(config.club.head.tiltDeg * DEG)) * (config.club.head.widthM / 2) +
    Math.abs(Math.cos(config.club.head.tiltDeg * DEG)) * (config.club.head.heightM / 2);
  assert.ok(
    Math.abs(entryY) - headHalfHeight > entryHalfHeight,
    `entry face centre + head (${(Math.abs(entryY) - headHalfHeight).toFixed(4)} m below the axis) clears the screen bottom ` +
      `(${entryHalfHeight.toFixed(4)} m at the entry depth)`,
  );

  // Accelerating sweep-in: progress follows (t/T)^p — slower than average early, faster late.
  for (const u of [0.25, 0.5, 0.75, 0.9]) {
    sampleClubSwing(u * SWING_SECONDS, xRing, yRing, pose);
    const progress = (pose.y - entryY) / (contactY - entryY);
    assert.ok(Math.abs(progress - u ** sweepPower) < 1e-12, `progress at u=${u} is ${sweepPower === 2 ? 'u²' : 'u³'}`);
    assert.ok(Math.abs(pose.z - (config.club.sweep.entryDepthM * (1 - progress))) < 1e-12, 'depth recedes linearly with progress');
    assert.ok(Math.abs(pose.rollDeg - config.club.sweep.entryRollDeg * (1 - progress)) < 1e-12, 'rotations decay with progress');
  }
  sampleClubSwing(0.9 * SWING_SECONDS, xRing, yRing, pose);
  const progressAt90 = (pose.y - entryY) / (contactY - entryY);
  sampleClubSwing(0.1 * SWING_SECONDS, xRing, yRing, pose);
  const progressAt10 = (pose.y - entryY) / (contactY - entryY);
  assert.ok(1 - progressAt90 > progressAt10, 'accelerating: the last 10% of time covers more ground than the first 10%');

  // t = swing: EXACT contact pose — the face centre is the marker's final position
  // (x·R, y·R, 0), zero rotation offsets, full opacity.
  sampleClubSwing(SWING_SECONDS, xRing, yRing, pose);
  assert.equal(pose.x, contactX);
  assert.equal(pose.y, contactY);
  assert.equal(pose.z, 0);
  assert.equal(pose.rollDeg, 0);
  assert.equal(pose.yawDeg, 0);
  assert.equal(pose.pitchDeg, 0);
  assert.equal(pose.alpha, 1);
  assert.equal(pose.finished, false);

  // Continuity into the follow-through: a hair after contact the pose has barely moved.
  sampleClubSwing(SWING_SECONDS + 1e-9, xRing, yRing, pose);
  assert.ok(Math.abs(pose.x - contactX) < 1e-6 && Math.abs(pose.y - contactY) < 1e-6 && Math.abs(pose.z) < 1e-6);
  assert.ok(pose.alpha > 1 - 1e-6);

  // Follow-through: decelerating (fastest at contact), carried up-left and away from the camera.
  sampleClubSwing(SWING_SECONDS + 0.5 * FOLLOW_SECONDS, xRing, yRing, pose);
  const follow = config.club.follow;
  const midFollow = { x: pose.x, y: pose.y, z: pose.z };
  const followPower = follow.easing === 'outCubic' ? 3 : 2;
  const expectedMid = 1 - (1 - 0.5) ** followPower;
  assert.ok(Math.abs(midFollow.x - (contactX + follow.offsetXRingRadii * RING_M * expectedMid)) < 1e-12);
  assert.ok(midFollow.z < 0, 'follow-through moves away from the camera (downrange)');
  sampleClubSwing(SWING_SECONDS + FOLLOW_SECONDS, xRing, yRing, pose);
  assert.ok(Math.abs(pose.x - (contactX + follow.offsetXRingRadii * RING_M)) < 1e-12);
  assert.ok(Math.abs(pose.y - (contactY + follow.offsetYRingRadii * RING_M)) < 1e-12);
  assert.equal(pose.z, -follow.awayM);
  assert.equal(pose.rollDeg, follow.rollDeg);
  assert.equal(pose.yawDeg, follow.yawDeg);
  assert.equal(pose.pitchDeg, follow.pitchDeg);
  sampleClubSwing(SWING_SECONDS + FOLLOW_SECONDS + 10, xRing, yRing, pose);
  assert.equal(pose.z, -follow.awayM, 'follow-through holds its end pose once the travel time is up');

  // Fade: smoothstep alpha 1 → 0 over fadeMs from contact; finished when it reaches 0.
  sampleClubSwing(SWING_SECONDS + 0.5 * FADE_SECONDS, xRing, yRing, pose);
  assert.ok(Math.abs(pose.alpha - 0.5) < 1e-12, 'smoothstep midpoint is 0.5');
  assert.equal(pose.finished, false);
  let previous = 1;
  for (let i = 1; i <= 10; i += 1) {
    sampleClubSwing(SWING_SECONDS + (i / 10) * FADE_SECONDS, xRing, yRing, pose);
    assert.ok(pose.alpha <= previous + 1e-12, 'alpha never rises after contact');
    previous = pose.alpha;
  }
  sampleClubSwing(SWING_SECONDS + FADE_SECONDS, xRing, yRing, pose);
  assert.equal(pose.alpha, 0);
  assert.equal(pose.finished, true);
  sampleClubSwing(SWING_SECONDS + FADE_SECONDS + 5, xRing, yRing, pose);
  assert.equal(pose.alpha, 0);
  assert.equal(pose.finished, true);
});

test('impact geometry: at the marker position the club passes over the ball for a whiff and under it for a bottom-rim chunk', () => {
  const pose = createClubPose();
  const ballR = config.scene.ball.radiusM;
  // Vertical half-extent of the head at the contact pose (tilted by head.tiltDeg).
  const halfExtentY =
    Math.abs(Math.sin(config.club.head.tiltDeg * DEG)) * (config.club.head.widthM / 2) +
    Math.abs(Math.cos(config.club.head.tiltDeg * DEG)) * (config.club.head.heightM / 2);

  // Whiff fixture (top rim, y = 0.96): the head's lowest point is above the ball's top.
  const miss = resolveZoneFixture('miss');
  assert.ok(miss !== null);
  sampleClubSwing(SWING_SECONDS, miss.x, miss.y, pose);
  assert.equal(pose.y, miss.y * RING_M);
  const lowestPoint = pose.y - halfExtentY;
  assert.ok(lowestPoint > ballR, `whiff: head bottom ${lowestPoint.toFixed(4)} m > ball top ${ballR.toFixed(4)} m — passes clean over`);

  // Chunk fixture (bottom rim, y = -0.9): the head's highest point is below the ball's bottom.
  const chunk = resolveZoneFixture('chunk');
  assert.ok(chunk !== null);
  sampleClubSwing(SWING_SECONDS, chunk.x, chunk.y, pose);
  assert.equal(pose.y, chunk.y * RING_M);
  const highestPoint = pose.y + halfExtentY;
  assert.ok(highestPoint < -ballR, `chunk: head top ${highestPoint.toFixed(4)} m < ball bottom ${(-ballR).toFixed(4)} m — passes clean under`);

  // Thin/top threshold (topBandPct = 70%): the face centre is above the ball centre but
  // the head's lower edge still reaches the top of the ball — the thin/top strike
  // catches the top of the ball. (The 'top' fixture at y = 0.8 clears the crown by ~1 mm.)
  const topEntry = config.zones.topBandPct / 100;
  sampleClubSwing(SWING_SECONDS, 0, topEntry, pose);
  assert.equal(pose.y, topEntry * RING_M);
  assert.ok(pose.y > ballR, 'top threshold: face centre above the ball');
  assert.ok(pose.y - halfExtentY < ballR, 'top threshold: the head lower edge still reaches the top of the ball');
  const top = resolveZoneFixture('top');
  assert.ok(top !== null);
  sampleClubSwing(SWING_SECONDS, top.x, top.y, pose);
  assert.ok(pose.y - halfExtentY > ballR, 'top fixture (y = 0.8): the head skims just over the crown of the ball');
});

// ---------------------------------------------------------------------------
// 2. IMPACT state inside the real state machine
// ---------------------------------------------------------------------------

test('flying shot: IMPACT lasts anim.clubSwingMs; nothing happens before contact; contact flashes, pops the label, launches the ball into FLIGHT and arms the drone chase (tee held)', () => {
  const m = makeMachine('good', 7);
  const swingMs = config.anim.clubSwingMs;

  m.gesture('key', 'Space');
  assert.equal(m.name(), 'SWING');
  // Run to timer expiry.
  m.stepUntil(() => m.name() === 'IMPACT', DT, 1000);
  const impactEntry = m.last(m.log.states);
  assert.deepEqual(impactEntry, { t: m.now(), name: 'IMPACT' });
  const expiryT = impactEntry.t;

  // At expiry: the club is armed toward the sampled final crosshair position (the
  // forced 'good' fixture is (0.2, 0)), the marker hides, the rings stay up, the
  // label has NOT popped yet, no flash, ball still idle on the tee, no camera move,
  // no counter updates.
  assert.deepEqual(m.log.clubStarts, [{ t: expiryT, x: 0.2, y: 0 }]);
  assert.deepEqual(m.last(m.log.marker), { t: expiryT, visible: false });
  assert.equal(m.log.aimRig.every((e) => e.visible), true, 'rings stay visible through IMPACT (they flash at contact)');
  assert.equal(m.log.labels.length, 0, 'no label at expiry — it pops at contact');
  assert.equal(m.log.flashes.length, 0);
  assert.equal(m.log.follows.length, 0, 'no drone chase armed during IMPACT');
  assert.equal(m.log.previews.length, 0, 'no arc camera call during IMPACT');
  assert.equal(m.log.counterUpdates.length, 0);
  assert.equal(m.sim.phase, 'idle');
  assert.equal(m.sim.distanceM, 0);
  assert.equal(m.rig.camera.fov, config.camera.initial.fov, 'camera stays on the tee framing during IMPACT');

  // Step through IMPACT frame by frame: until contact nothing changes.
  let impactFrames = 0;
  while (m.name() === 'IMPACT') {
    m.step(DT);
    impactFrames += 1;
    assert.ok(impactFrames < 1000, 'IMPACT must end');
    const cam = m.last(m.log.camFovs);
    if (m.name() === 'IMPACT') {
      assert.equal(cam.fov, config.camera.initial.fov, `still on the tee framing (fov ${cam.fov}) ${impactFrames} frames into IMPACT`);
      assert.equal(m.sim.phase, 'idle', 'ball has not launched during IMPACT');
      assert.equal(m.sim.distanceM, 0);
      assert.equal(m.log.labels.length, 0, 'label has not popped before contact');
      assert.equal(m.log.flashes.length, 0, 'rings have not flashed before contact');
      assert.equal(m.log.follows.length, 0, 'drone chase has not been armed before contact');
      assert.equal(m.log.previews.length, 0, 'camera has not been armed before contact');
      assert.equal(m.log.counterUpdates.length, 0, 'DIST has not started counting before contact');
    }
  }
  const contactT = m.now();
  assert.equal(m.name(), 'FLIGHT', 'flying shot goes IMPACT → FLIGHT at contact');

  // Contact timing: first frame boundary at/after clubSwingMs — within one frame of anim.clubSwingMs.
  const delayMs = (contactT - expiryT) * 1000;
  assert.ok(
    delayMs >= swingMs - 1e-6 && delayMs < swingMs + DT * 1000 + 1e-6,
    `contact ${delayMs.toFixed(2)} ms after expiry (anim.clubSwingMs = ${swingMs}, one frame = ${(DT * 1000).toFixed(2)} ms)`,
  );
  assert.equal(impactFrames, Math.ceil((SWING_SECONDS - 1e-12) / DT));

  // The sweep timeline advanced by EXACTLY clubSwingSeconds over IMPACT: every frame
  // passes its dt except the contact frame, which is clamped to the time left — so
  // the club pose rendered on the contact frame is the exact contact pose.
  const sweepAdvances = m.log.clubAdvances.filter((e) => e.t <= contactT + 1e-12);
  assert.equal(sweepAdvances.length, impactFrames);
  const sweepSum = sweepAdvances.reduce((sum, e) => sum + e.dt, 0);
  assert.ok(Math.abs(sweepSum - SWING_SECONDS) < 1e-12, `sweep advance sums to clubSwingMs (${sweepSum} vs ${SWING_SECONDS})`);
  assert.ok(sweepAdvances.every((e) => e.dt > 0 && e.dt <= DT + 1e-12), 'no advance exceeds the frame dt');

  // Contact instant: rings flash the outcome colour at full strength, the label pops,
  // FLIGHT.enter launches the ball from the tee and arms the flight camera (M6: the drone
  // chase — the arc call is made too but is a no-op in the default drone rig).
  assert.deepEqual(m.last(m.log.flashes), { t: contactT, color: config.ui.labelColors.GOOD });
  assert.deepEqual(m.last(m.log.labels), { t: contactT, label: 'GOOD', color: config.ui.labelColors.GOOD });
  assert.deepEqual(m.log.follows, [{ t: contactT }], 'drone chase armed exactly once, at FLIGHT enter (= contact)');
  assert.deepEqual(m.log.previews, [{ t: contactT }], 'arc-view call attempted at FLIGHT enter (= contact)');
  assert.equal(m.sim.phase, 'flight', 'ball is launched at the contact instant (FLIGHT.enter)');
  assert.equal(m.sim.distanceM, 0, 'launch starts from the tee');
  assert.ok(m.ctx.shot !== null && m.ctx.shot.hasFlight === true);
  // M6: the chase HOLDS the tee framing for camera.follow.delaySeconds (0.45 s), so the
  // camera has not moved yet on the contact frame (unlike the old M4.5 arc ease).
  assert.equal(m.rig.camera.fov, config.camera.initial.fov, 'tee framing held on the contact frame (follow delay window)');
  assert.deepEqual(
    [m.rig.camera.position.x, m.rig.camera.position.y, m.rig.camera.position.z],
    [config.camera.initial.pos[0], config.camera.initial.pos[1], config.camera.initial.pos[2]],
    'camera position still exactly on the tee on the contact frame',
  );

  // The first FLIGHT update steps the ball (DIST starts counting now), damps the
  // counters, and keeps advancing the club follow-through + flash decay.
  m.step(DT);
  assert.equal(m.name(), 'FLIGHT');
  assert.ok(m.sim.distanceM > 0, 'DIST counts from the first frame after contact');
  assert.equal(m.log.counterUpdates.length, 1);
  assert.equal(m.log.counterUpdates[0]!.t, contactT + DT);
  assert.ok(m.log.clubAdvances.some((e) => Math.abs(e.t - (contactT + DT)) < 1e-12), 'FLIGHT advances the club follow-through/fade');
});

test('full flying shot loop: club follow-through/fade runs through FLIGHT, one drone chase + fly-back per shot, clean READY reset', () => {
  const m = makeMachine('perfect', 7);
  m.gesture('key', 'Space');
  m.stepUntil(() => m.name() === 'IMPACT', DT, 1000);
  m.stepUntil(() => m.name() === 'FLIGHT', DT, 1000);
  const contactT = m.now();
  const labelAtContact = m.log.labels.length;
  assert.equal(labelAtContact, 1);

  // Advance through the follow-through + fade window in FLIGHT: one advanceClubSwing per frame.
  const frames = Math.ceil((FOLLOW_SECONDS + FADE_SECONDS) / DT) + 2;
  for (let i = 0; i < frames && m.name() === 'FLIGHT'; i += 1) m.step(DT);
  const flightAdvances = m.log.clubAdvances.filter((e) => e.t > contactT + 1e-12);
  assert.ok(flightAdvances.length >= frames - 1, 'FLIGHT keeps advancing the club every frame');
  assert.ok(flightAdvances.every((e) => Math.abs(e.dt - DT) < 1e-12), 'full frame dt into the follow-through/fade');

  // Finish the shot: FLIGHT → ROLL → RESULT → FLY-BACK → READY (M6: the full PLAN §4 loop).
  m.stepUntil(() => m.name() === 'READY', DT, 60 * 40);
  assert.equal(m.name(), 'READY');
  const names = m.log.states.map((e) => e.name);
  for (const expected of ['IMPACT', 'FLIGHT', 'ROLL', 'RESULT', 'FLY-BACK', 'READY']) {
    assert.ok(names.includes(expected), `visited ${expected}`);
  }
  assert.deepEqual(
    names.slice(names.indexOf('RESULT')),
    ['RESULT', 'FLY-BACK', 'READY'],
    'RESULT expiry hands to FLY-BACK, which hands to READY',
  );
  assert.equal(m.log.follows.length, 1, 'exactly one drone chase armed for the shot');
  assert.equal(m.log.follows[0]!.t, contactT, 'and it was armed at contact (FLIGHT enter)');
  assert.equal(m.log.flyBackStarts.length, 1, 'exactly one fly-back started (FLY-BACK enter)');
  assert.equal(m.log.previews.length, 1, 'the arc-view call was attempted once (no-op in the drone rig)');
  assert.equal(m.log.labels.length, 1, 'the label popped once (at contact) and persisted');
  assert.ok(m.last(m.log.resets).t > contactT, 'READY clears the impact effects (club hidden, flash cleared)');
  assert.equal(m.last(m.log.aimRig).visible, true, 'rings re-appear at READY');
  assert.ok(m.last(m.log.hiddenLabels).t > contactT, 'label hidden at READY');
  assert.equal(m.sim.phase, 'idle');
  assert.equal(m.sim.distanceM, 0);
  assert.equal(m.rig.camera.fov, config.camera.initial.fov, 'READY lands on the tee framing');
  assert.deepEqual(
    [m.rig.camera.position.x, m.rig.camera.position.y, m.rig.camera.position.z],
    [config.camera.initial.pos[0], config.camera.initial.pos[1], config.camera.initial.pos[2]],
    'camera position exactly back on the tee at READY',
  );
  assert.equal(m.rig.fogNear, config.scene.fog.nearM, 'fog back at the tee near value at READY');
  assert.equal(m.rig.fogFar, config.scene.fog.farM, 'fog back at the tee far value at READY');
});

test('whiff (MISS): club passes over the ball in IMPACT → RESULT with no flash, no launch, counters 0; the pass-over finishes in RESULT', () => {
  const m = makeMachine('miss', 7);
  const swingMs = config.anim.clubSwingMs;
  const ballY = config.scene.tee.heightM - config.scene.tee.seatDepthM + config.scene.ball.radiusM;

  m.gesture('key', 'Space');
  m.stepUntil(() => m.name() === 'IMPACT', DT, 1000);
  const expiryT = m.now();
  assert.deepEqual(m.log.clubStarts, [{ t: expiryT, x: 0, y: 0.96 }], 'club sweeps toward the top-rim MISS fixture');

  while (m.name() === 'IMPACT') {
    m.step(DT);
    if (m.name() === 'IMPACT') {
      assert.equal(m.log.labels.length, 0, 'MISS label pops at contact, not before');
      assert.equal(m.sim.phase, 'idle');
      assert.equal(m.last(m.log.aimRig).visible, true, 'rings stay up through the whiff sweep');
    }
  }
  const contactT = m.now();
  assert.equal(m.name(), 'RESULT', 'MISS goes IMPACT → RESULT at the pass-over instant (never FLIGHT)');
  const delayMs = (contactT - expiryT) * 1000;
  assert.ok(delayMs >= swingMs - 1e-6 && delayMs < swingMs + DT * 1000 + 1e-6, `whiff contact ${delayMs.toFixed(2)} ms after expiry`);

  assert.equal(m.log.flashes.length, 0, 'a whiff never flashes the rings');
  assert.deepEqual(m.last(m.log.labels), { t: contactT, label: 'MISS', color: config.ui.labelColors.MISS });
  assert.deepEqual(m.last(m.log.aimRig), { t: contactT, visible: false }, 'rings hide at the pass-over (no flash to show)');
  assert.equal(m.log.previews.length, 0, 'no arc-preview camera move for a whiff');
  assert.equal(m.log.states.some((e) => e.name === 'FLIGHT'), false, 'never enters FLIGHT');
  assert.equal(m.ctx.shot, null);
  assert.equal(m.sim.phase, 'idle');
  assert.equal(m.sim.distanceM, 0);

  // RESULT keeps the whiff's follow-through + fade running; the ball never moves.
  const advancesAtContact = m.log.clubAdvances.length;
  const resultFrames = Math.ceil((FOLLOW_SECONDS + FADE_SECONDS) / DT) + 4;
  for (let i = 0; i < resultFrames && m.name() === 'RESULT'; i += 1) m.step(DT);
  assert.ok(m.log.clubAdvances.length >= advancesAtContact + resultFrames - 1, 'RESULT advances the club pass-over every frame');
  const passOverTime = m.log.clubAdvances.slice(advancesAtContact).reduce((sum, e) => sum + e.dt, 0);
  assert.ok(passOverTime >= FOLLOW_SECONDS + FADE_SECONDS, 'the pass-over + fade run their full length in RESULT');
  assert.equal(m.sim.phase, 'idle');
  assert.equal(m.sim.x, 0);
  assert.equal(m.sim.y, ballY, 'ball stays teed');
  assert.equal(m.sim.z, 0);
  assert.equal(m.sim.distanceM, 0, 'ball never moves: DIST 0');
  assert.ok(m.log.counterUpdates.length > 0);
  assert.ok(m.log.counterUpdates.every((e) => e.distanceM === 0 && e.apexM === 0), 'counters read 0 throughout RESULT');
  assert.equal(m.rig.camera.fov, config.camera.initial.fov, 'camera never leaves the tee framing on a whiff');
});

test('R aborts mid-IMPACT to a clean READY (garbage gestures ignored; nothing keeps animating; the next swing works)', () => {
  const m = makeMachine('slice', 7);
  m.gesture('key', 'Space');
  m.stepUntil(() => m.name() === 'IMPACT', DT, 1000);
  // A few frames into the sweep, well before contact.
  for (let i = 0; i < 4; i += 1) m.step(DT);
  assert.equal(m.name(), 'IMPACT');
  const advancesBeforeAbort = m.log.clubAdvances.length;
  assert.ok(advancesBeforeAbort > 0);
  assert.equal(m.log.labels.length, 0);

  // Every non-R gesture is ignored during the sweep (hidden P included; no skip).
  for (const [kind, code] of [
    ['key', 'KeyP'],
    ['key', 'Space'],
    ['key', 'KeyW'],
    ['key', 'ArrowUp'],
    ['pointer', ''],
  ] as const) {
    m.gesture(kind, code);
    assert.equal(m.name(), 'IMPACT', `${kind} ${code} is ignored during IMPACT`);
  }
  assert.equal(m.log.clubStarts.length, 1);

  const resetsBefore = m.log.resets.length;
  m.gesture('key', 'KeyR');
  const abortT = m.now();
  assert.equal(m.name(), 'READY');
  assert.equal(m.log.resets.length, resetsBefore + 1, 'READY clears the club + ring flash (resetImpactFx)');
  assert.deepEqual(m.last(m.log.aimRig), { t: abortT, visible: true }, 'rings re-appear');
  assert.deepEqual(m.last(m.log.marker), { t: abortT, visible: false }, 'marker stays hidden at READY');
  assert.equal(m.log.labels.length, 0, 'no label ever popped');
  assert.equal(m.log.flashes.length, 0, 'no flash');
  assert.equal(m.log.previews.length, 0, 'no arc-camera move');
  assert.equal(m.sim.phase, 'idle');
  assert.equal(m.sim.distanceM, 0);
  assert.equal(m.rig.camera.fov, config.camera.initial.fov);

  // Nothing keeps animating after the abort.
  const advancesAfterAbort = m.log.clubAdvances.length;
  const labelsAfterAbort = m.log.labels.length;
  for (let i = 0; i < 40; i += 1) m.step(DT);
  assert.equal(m.name(), 'READY', 'R held/auto-repeat cannot roll into a new swing');
  assert.equal(m.log.clubAdvances.length, advancesAfterAbort, 'club sweep stopped');
  assert.equal(m.log.labels.length, labelsAfterAbort);
  assert.equal(m.log.flashes.length, 0);

  // A fresh swing after the abort plays the full IMPACT → FLIGHT path normally.
  m.gesture('key', 'Space');
  assert.equal(m.name(), 'SWING');
  m.stepUntil(() => m.name() === 'IMPACT', DT, 1000);
  assert.equal(m.log.clubStarts.length, 2);
  m.stepUntil(() => m.name() === 'FLIGHT', DT, 1000);
  assert.equal(m.name(), 'FLIGHT');
  assert.deepEqual(m.last(m.log.labels), { t: m.now(), label: 'SLICE', color: config.ui.labelColors.SLICE });
  assert.deepEqual(m.last(m.log.flashes), { t: m.now(), color: config.ui.labelColors.SLICE });
});

test('hidden P early shot plays the same IMPACT: SWING → IMPACT (clubSwingMs) → FLIGHT at the P-sampled position', () => {
  const m = makeMachine('hook', 11);
  const swingMs = config.anim.clubSwingMs;

  m.gesture('key', 'Space');
  assert.equal(m.name(), 'SWING');
  m.advance(40 * DT);
  assert.equal(m.name(), 'SWING', 'P is pressed mid-timer, swing still running');

  m.gesture('key', 'KeyP');
  assert.equal(m.name(), 'SWING', 'P arms the finish for the next completed substep');
  m.step(DT);
  assert.equal(m.name(), 'IMPACT', 'P early shot goes through IMPACT exactly like timer expiry');
  const expiryT = m.now();
  assert.deepEqual(m.log.clubStarts, [{ t: expiryT, x: -0.75, y: 0 }], 'club sweeps to the P-sampled forced fixture position');
  assert.equal(m.log.labels.length, 0, 'no label at P expiry — it pops at contact');
  assert.equal(m.sim.phase, 'idle');

  while (m.name() === 'IMPACT') {
    m.step(DT);
    if (m.name() === 'IMPACT') {
      assert.equal(m.log.labels.length, 0);
      assert.equal(m.sim.phase, 'idle', 'ball stays teed until contact');
      assert.equal(m.log.previews.length, 0, 'camera stays on the tee framing through IMPACT');
    }
  }
  const contactT = m.now();
  assert.equal(m.name(), 'FLIGHT');
  const delayMs = (contactT - expiryT) * 1000;
  assert.ok(delayMs >= swingMs - 1e-6 && delayMs < swingMs + DT * 1000 + 1e-6, `P early shot contact ${delayMs.toFixed(2)} ms after expiry`);
  assert.deepEqual(m.last(m.log.labels), { t: contactT, label: 'HOOK', color: config.ui.labelColors.HOOK });
  assert.deepEqual(m.last(m.log.flashes), { t: contactT, color: config.ui.labelColors.HOOK });
  assert.deepEqual(m.log.previews, [{ t: contactT }], 'arc-preview camera ease starts at FLIGHT enter (contact)');
  assert.equal(m.sim.phase, 'flight');
});

test('P with the MISS fixture plays the whiff IMPACT → RESULT, never FLIGHT', () => {
  const m = makeMachine('miss', 11);
  m.gesture('key', 'Space');
  m.advance(30 * DT);
  m.gesture('key', 'KeyP');
  m.step(DT);
  assert.equal(m.name(), 'IMPACT');
  const expiryT = m.now();
  assert.deepEqual(m.log.clubStarts, [{ t: expiryT, x: 0, y: 0.96 }]);
  while (m.name() === 'IMPACT') m.step(DT);
  const contactT = m.now();
  assert.equal(m.name(), 'RESULT');
  assert.ok((contactT - expiryT) * 1000 >= config.anim.clubSwingMs - 1e-6);
  assert.equal(m.log.flashes.length, 0);
  assert.deepEqual(m.last(m.log.labels), { t: contactT, label: 'MISS', color: config.ui.labelColors.MISS });
  assert.equal(m.sim.phase, 'idle');
  assert.equal(m.sim.distanceM, 0);
  assert.equal(m.log.states.some((e) => e.name === 'FLIGHT'), false);
});
