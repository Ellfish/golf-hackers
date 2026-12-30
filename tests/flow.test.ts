import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { config, type ShotLabel } from '../src/config.ts';
import {
  isFreshGesture,
  keyGesture,
  pointerGesture,
  routeGesture,
  type GestureEvent,
} from '../src/systems/gesture-guard.ts';
import { createPerfGuard } from '../src/systems/perf-guard.ts';
import { resolveZoneFixture, zoneFixtures } from '../src/systems/impact-model.ts';
import { createCrosshair } from '../src/systems/crosshair.ts';
import { createRng } from '../src/systems/rng.ts';
import { createBallSim } from '../src/systems/ballistics.ts';
import { createTrailBuffer } from '../src/systems/trail.ts';
import { createCameraRig } from '../src/systems/camera.ts';
import { easeInOutCubic } from '../src/systems/camera-math.ts';
import { createReadyState } from '../src/states/ready.ts';
import { createSwingState } from '../src/states/swing.ts';
import { createImpactState } from '../src/states/impact.ts';
import { createFlightState } from '../src/states/flight.ts';
import { createRollState } from '../src/states/roll.ts';
import { createResultState } from '../src/states/result.ts';
import { createFlyBackState } from '../src/states/flyback.ts';
import type { GameContext, GameState, GameStateName } from '../src/states/game-state.ts';

/**
 * M7 — flow, skip, double-trigger guard, pause and perf fallback.
 *
 * 1. systems/gesture-guard.ts: fresh vs auto-repeat vs primary-button vs paused
 *    classification, and the one-delivery contract of routeGesture.
 * 2. systems/perf-guard.ts + config.render: nothing measured before play; one-shot
 *    fallback after a full window below fallbackMinFps; healthy windows reset;
 *    suspend discards the partial window; pixel ratio caps and sticky fallback.
 * 3. State machine (real states + real crosshair / ball sim / trail, wired like
 *    main.ts: routeGesture → transition): RESULT any-input skip for flying shots
 *    (FLY-BACK still plays, the timeline shortens by exactly the skipped hold) and
 *    for MISS (straight to READY, no stationary FLY-BACK — skip or expiry); every
 *    ?zone= fixture; the double-trigger guard for keys (held through the
 *    transition → auto-repeat ignored → fresh keydown required) and pointers (the
 *    skipping pointerdown latches as a drag, steers, never queues a start); R in
 *    RESULT; pause/resume of the RESULT hold; label hid at READY not at FLY-BACK.
 * 4. Camera rig pause: a wall-clock pause mid-FLY-BACK / mid-chase with no rig
 *    updates leaves the eased return / chase bit-identical to a never-paused
 *    control, landing bit-exactly on the tee.
 */

const DT = 1 / 60;
const FLY_SECONDS = config.camera.flyBack.seconds;
const HOLD = config.anim.resultHoldSeconds;
const ASPECT = 1280 / 800;
const BALL_R = config.scene.ball.radiusM;
const BALL_TEE_Y = config.scene.tee.heightM - config.scene.tee.seatDepthM + BALL_R;

function close(actual: number, expected: number, tol: number, msg?: string): void {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${msg ?? 'close'}: actual ${actual}, expected ${expected} ± ${tol}`,
  );
}

// ---------------------------------------------------------------------------
// 1. Gesture guard (pure)
// ---------------------------------------------------------------------------

test('gesture-guard: fresh vs auto-repeat vs primary-button vs paused classification', () => {
  const fresh = keyGesture('KeyX', false);
  const repeat = keyGesture('KeyX', true);
  const mouseLeft = pointerGesture('mouse', 0);
  const mouseRight = pointerGesture('mouse', 2);
  const mouseMiddle = pointerGesture('mouse', 1);
  const touch = pointerGesture('touch', 0);
  const pen = pointerGesture('pen', 0);

  assert.equal(isFreshGesture(fresh, false), true, 'fresh keydown is a gesture');
  assert.equal(isFreshGesture(repeat, false), false, 'auto-repeat of a held key is never a gesture');
  assert.equal(isFreshGesture(mouseLeft, false), true, 'primary mouse button');
  assert.equal(isFreshGesture(mouseRight, false), false, 'right mouse button is not a gesture');
  assert.equal(isFreshGesture(mouseMiddle, false), false, 'middle mouse button is not a gesture');
  assert.equal(isFreshGesture(touch, false), true, 'touch contact is always a gesture');
  assert.equal(isFreshGesture(pen, false), true, 'pen contact is always a gesture');
  for (const g of [fresh, mouseLeft, touch, pen]) {
    assert.equal(isFreshGesture(g, true), false, 'nothing is a gesture while paused');
  }
  assert.equal(fresh.kind, 'key');
  assert.equal(fresh.code, 'KeyX');
  assert.equal(fresh.repeat, false);
  assert.equal(touch.kind, 'pointer');
  assert.equal(touch.code, '');
});

test('gesture-guard: routeGesture invokes onGesture once, on the active state only, and filters non-gestures', () => {
  interface Node {
    id: string;
    seen: string[];
    result: Node | null;
  }
  const next: Node = { id: 'next', seen: [], result: null };
  const active: Node = { id: 'active', seen: [], result: next };
  let calls = 0;
  const onGesture = (state: Node, kind: string, code: string): Node | null => {
    calls += 1;
    state.seen.push(`${kind}:${code}`);
    return state.result;
  };

  // One fresh gesture → onGesture called once, on `active`; `next` never sees it.
  assert.equal(routeGesture(keyGesture('Space', false), false, active, onGesture), next);
  assert.equal(calls, 1);
  assert.deepEqual(active.seen, ['key:Space']);
  assert.deepEqual(next.seen, [], 'the transition target is not offered the same gesture');

  // Filtered events never reach onGesture at all.
  assert.equal(routeGesture(keyGesture('Space', true), false, active, onGesture), null, 'auto-repeat → null');
  assert.equal(routeGesture(pointerGesture('mouse', 2), false, active, onGesture), null, 'non-primary → null');
  assert.equal(routeGesture(keyGesture('Space', false), true, active, onGesture), null, 'paused → null');
  assert.equal(routeGesture(pointerGesture('touch', 0), true, active, onGesture), null, 'paused pointer → null');
  assert.equal(calls, 1, 'onGesture was not called for any filtered event');

  // A fresh pointer goes through with an empty code.
  assert.equal(routeGesture(pointerGesture('touch', 0), false, active, onGesture), next);
  assert.equal(calls, 2);
  assert.deepEqual(active.seen, ['key:Space', 'pointer:']);
  assert.deepEqual(next.seen, []);

  // A state that ignores the gesture returns null; onGesture still ran once.
  const ignoring: Node = { id: 'ignoring', seen: [], result: null };
  assert.equal(routeGesture(keyGesture('KeyX', false), false, ignoring, onGesture), null);
  assert.equal(calls, 3);
  assert.deepEqual(ignoring.seen, ['key:KeyX']);
});

// ---------------------------------------------------------------------------
// 2. Perf guard + render config (pure)
// ---------------------------------------------------------------------------

test('config.render: promoted render-loop constants + the M7 fallback defaults', () => {
  const r = config.render;
  assert.equal(r.pixelRatioCap, 1.5, 'PLAN §12 pixelRatio cap');
  assert.equal(r.maxDeltaSeconds, 0.05, 'promoted MAX_DELTA_SECONDS');
  assert.equal(r.debugSampleSeconds, 0.5, 'promoted DEBUG_SAMPLE_SECONDS');
  assert.equal(r.fallbackMinFps, 50);
  assert.equal(r.fallbackWindowSeconds, 3);
  assert.equal(r.fallbackPixelRatio, 1.0);
  assert.ok(r.fallbackPixelRatio <= r.pixelRatioCap, 'the fallback only ever lowers the cap');
});

test('perf-guard: nothing measured before play; one-shot fallback after a full window below fallbackMinFps', () => {
  const g = createPerfGuard({ pixelRatioCap: 1.5, fallbackMinFps: 50, fallbackWindowSeconds: 3, fallbackPixelRatio: 1.0 });
  assert.equal(g.monitoring, false, 'not monitoring before play');
  assert.equal(g.pixelRatioFor(3), 1.5, 'capped to pixelRatioCap before any fallback');
  assert.equal(g.pixelRatioFor(1.25), 1.25, 'device DPR below the cap is kept as-is');
  assert.equal(g.pixelRatioFor(1), 1);

  // Boot / pre-play jank (30 fps for > 3 s) never counts: play has not begun.
  for (let i = 0; i < 150; i += 1) assert.equal(g.feed(1 / 30, false), false);
  assert.equal(g.monitoring, false);
  assert.equal(g.fallenBack, false);

  // Play begins: 40 fps (25 ms frames). Nothing fires before a full 3 s window closes.
  let firedAt = -1;
  for (let i = 1; i <= 130; i += 1) {
    const fired = g.feed(0.025, true);
    if (fired) firedAt = i;
  }
  assert.ok(firedAt >= 120 && firedAt <= 121, `fires when the first full 3 s window closes (frame ${firedAt}; 40 fps < 50)`);
  assert.equal(g.fallenBack, true);
  assert.equal(g.monitoring, false, 'one-shot: not monitoring any more');

  // Fallback pixel ratio is sticky and capped by the device DPR.
  assert.equal(g.pixelRatioFor(3), 1.0);
  assert.equal(g.pixelRatioFor(1.5), 1.0);
  assert.equal(g.pixelRatioFor(1), 1);
  assert.equal(g.pixelRatioFor(0.75), 0.75, 'never upscales above the device DPR');
  assert.equal(g.pixelRatioFor(Number.NaN), 1, 'degenerate DPR falls back to 1');

  // One-shot: hundreds of slow frames afterwards never fire again.
  for (let i = 0; i < 600; i += 1) assert.equal(g.feed(0.1, true), false, 'fallback fires at most once per session');
  assert.equal(g.fallenBack, true);
});

test('perf-guard: healthy windows reset, a window sitting on the threshold does not fire, low FPS after a healthy stretch does', () => {
  const opts = { pixelRatioCap: 1.5, fallbackMinFps: 50, fallbackWindowSeconds: 1, fallbackPixelRatio: 1.0 };
  const g = createPerfGuard(opts);

  // 60 fps for 2.5 s: one healthy window closes and resets, never fires.
  let fires = 0;
  for (let i = 0; i < 150; i += 1) if (g.feed(1 / 60, true)) fires += 1;
  assert.equal(fires, 0);
  assert.equal(g.monitoring, true, 'still monitoring after healthy windows');

  // Exactly 50 fps over a full 1 s window (50 × 20 ms): on the threshold, NOT below → no fire.
  for (let i = 0; i < 50; i += 1) if (g.feed(0.02, true)) fires += 1;
  assert.equal(fires, 0, 'average == fallbackMinFps does not fire');
  assert.equal(g.fallenBack, false);

  // 49 fps over a full second (49 × 1/49 s): below → fires once.
  const slow = 1 / 49;
  for (let i = 0; i < 49; i += 1) if (g.feed(slow, true)) fires += 1;
  assert.equal(fires, 1, '49 fps over a full window fires the fallback');
  assert.equal(g.fallenBack, true);

  // A single > 3 s window needs real low averages: 30 fps for 2 s then 90 fps for 1 s averages 50 → no fire.
  const h = createPerfGuard({ ...opts, fallbackWindowSeconds: 3 });
  let fired = 0;
  for (let i = 0; i < 60; i += 1) if (h.feed(1 / 30, true)) fired += 1; // 2 s at 30 fps (60 frames)
  for (let i = 0; i < 90; i += 1) if (h.feed(1 / 90, true)) fired += 1; // + 1 s at 90 fps (90 frames): 150 frames / 3 s = 50 fps
  assert.equal(fired, 0, 'a window averaging exactly 50 fps does not fire');
  assert.equal(h.fallenBack, false);
});

test('perf-guard: suspend discards the partial window; disabled when window/minFps <= 0; fallback ratio clamped to the cap', () => {
  const g = createPerfGuard({ pixelRatioCap: 1.5, fallbackMinFps: 50, fallbackWindowSeconds: 3, fallbackPixelRatio: 1.0 });
  // 2 s of 40 fps frames (no window closed yet).
  for (let i = 0; i < 80; i += 1) assert.equal(g.feed(0.025, true), false);
  g.suspend(); // blur/hide pause: partial window discarded
  // Another 2 s of 40 fps after resuming: would have closed a 3 s window without suspend.
  for (let i = 0; i < 80; i += 1) assert.equal(g.feed(0.025, true), false, 'partial window was discarded by suspend()');
  assert.equal(g.fallenBack, false);
  // 1 s more (≈40 frames of 25 ms) now closes a fresh 3 s window (121 × 0.025 s with float accumulation) → fires.
  let firedAfter = -1;
  for (let i = 1; i <= 45 && firedAfter < 0; i += 1) if (g.feed(0.025, true)) firedAfter = i;
  assert.ok(firedAfter >= 39 && firedAfter <= 41, `fires after a fresh 3 s window of slow frames (fired after ${firedAfter} more frames)`);

  // Degenerate durations carry no information.
  const z = createPerfGuard({ pixelRatioCap: 1.5, fallbackMinFps: 50, fallbackWindowSeconds: 1, fallbackPixelRatio: 1.0 });
  for (let i = 0; i < 10; i += 1) assert.equal(z.feed(0, true), false);
  for (let i = 0; i < 10; i += 1) assert.equal(z.feed(-1, true), false);
  for (let i = 0; i < 10; i += 1) assert.equal(z.feed(Number.NaN, true), false);
  assert.equal(z.fallenBack, false);

  // Disabled guards never fire and never monitor.
  const offWindow = createPerfGuard({ pixelRatioCap: 1.5, fallbackMinFps: 50, fallbackWindowSeconds: 0, fallbackPixelRatio: 1.0 });
  const offFps = createPerfGuard({ pixelRatioCap: 1.5, fallbackMinFps: 0, fallbackWindowSeconds: 1, fallbackPixelRatio: 1.0 });
  for (let i = 0; i < 200; i += 1) {
    assert.equal(offWindow.feed(1 / 10, true), false);
    assert.equal(offFps.feed(1 / 10, true), false);
  }
  assert.equal(offWindow.monitoring, false);
  assert.equal(offFps.monitoring, false);
  assert.equal(offWindow.fallenBack, false);
  assert.equal(offFps.fallenBack, false);

  // A fallbackPixelRatio above pixelRatioCap is clamped: the "fallback" never raises the cap.
  const raised = createPerfGuard({ pixelRatioCap: 1.5, fallbackMinFps: 50, fallbackWindowSeconds: 1, fallbackPixelRatio: 2.0 });
  for (let i = 0; i < 50 && !raised.fallenBack; i += 1) raised.feed(0.025, true); // 40 fps: fires when the 1 s window closes
  assert.equal(raised.fallenBack, true);
  assert.equal(raised.pixelRatioFor(3), 1.5, 'clamped to pixelRatioCap, not raised to 2.0');
});

// ---------------------------------------------------------------------------
// 3. State machine — the M7 flow, wired like main.ts (routeGesture → transition)
// ---------------------------------------------------------------------------

interface FlowLog {
  states: { t: number; name: GameStateName }[];
  uiStates: { t: number; state: string }[];
  hiddenLabels: { t: number }[];
  outcomeLabels: { t: number; label: ShotLabel }[];
  counterResets: { t: number }[];
  flyBackStarts: { t: number }[];
  followArms: { t: number }[];
  ballResets: { t: number }[];
  trailClears: { t: number }[];
}

/** The real game state machine + real crosshair / ball sim / trail, driven by a manual clock. */
function makeFlow(zoneName: string, opts: { seed?: number; arcView?: boolean } = {}) {
  const arcView = opts.arcView ?? false;
  const fixture = resolveZoneFixture(zoneName);
  assert.ok(fixture !== null, `unknown zone fixture ${zoneName}`);
  const crosshair = createCrosshair();
  const sim = createBallSim();
  const trail = createTrailBuffer(config.anim.trail.points);
  const log: FlowLog = {
    states: [],
    uiStates: [],
    hiddenLabels: [],
    outcomeLabels: [],
    counterResets: [],
    flyBackStarts: [],
    followArms: [],
    ballResets: [],
    trailClears: [],
  };
  let now = 0;
  // Simulated steering (stands in for a latched drag pointer / held keys): input.sample writes it.
  let steerX = 0;
  let steerY = 0;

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
        s.x = steerX;
        s.y = steerY;
      },
    },
    ui: {
      setSteering(): void {},
      setState(state: string): void {
        log.uiStates.push({ t: now, state });
      },
      updateTimerBar(): void {},
      placeTimerBar(): void {},
      showOutcome(label: ShotLabel): void {
        log.outcomeLabels.push({ t: now, label });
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
    setAimRigVisible(): void {},
    setMarkerVisible(): void {},
    startClubSwing(): void {},
    advanceClubSwing(): void {},
    flashRings(): void {},
    resetImpactFx(): void {},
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
    },
    previewShot(): void {},
    startCameraFlyBack(): boolean {
      log.flyBackStarts.push({ t: now });
      return !arcView;
    },
    isBallInFrame(): boolean {
      return true; // the resting ball never leaves the frame in this harness (READY is the re-tee safety net)
    },
    cutCameraToTee(): void {},
  } as unknown as GameContext;

  // Count every gesture offered to READY: the proof that the gesture which skips
  // RESULT/FLY-BACK is never re-delivered to the state the machine lands in.
  const readyImpl = createReadyState(ctx, () => swing);
  let readyGestureCalls = 0;
  const ready: GameState = {
    name: 'READY',
    enter: () => readyImpl.enter(),
    exit: () => readyImpl.exit(),
    update: (dt) => readyImpl.update(dt),
    onResume: () => readyImpl.onResume(),
    onGesture: (kind, code) => {
      readyGestureCalls += 1;
      return readyImpl.onGesture(kind, code);
    },
  };
  const swing = createSwingState(ctx, { ready: () => ready, impact: () => impact });
  const impact = createImpactState(ctx, { flight: () => flight, result: () => result, ready: () => ready });
  const flight = createFlightState(ctx, { roll: () => roll, ready: () => ready });
  const roll = createRollState(ctx, { result: () => result, ready: () => ready });
  const flyBack = createFlyBackState(ctx, { ready: () => ready });
  const result = createResultState(ctx, { flyBack: () => flyBack, ready: () => ready });

  let current: GameState = ready;
  let paused = false;

  const transition = (next: GameState | null): boolean => {
    if (next === null || next === current) return false;
    current.exit();
    current = next;
    current.enter();
    log.states.push({ t: now, name: current.name });
    return true;
  };
  ready.enter();
  // Drop boot-time READY events; tests look at transitions from the first gesture on.
  log.states.length = 0;
  log.uiStates.length = 0;
  log.hiddenLabels.length = 0;
  log.counterResets.length = 0;
  log.ballResets.length = 0;
  log.trailClears.length = 0;

  /** Mirrors main.ts frame(): nothing advances while paused. */
  const step = (dt: number): void => {
    if (paused) return;
    now += dt;
    transition(current.update(dt));
  };
  const advance = (seconds: number, dt = DT): void => {
    let left = seconds;
    while (left > 1e-9) {
      const s = Math.min(dt, left);
      step(s);
      left -= s;
    }
  };
  const stepUntil = (pred: () => boolean, dt = DT, maxFrames = 8000): number => {
    let frames = 0;
    while (!pred() && frames < maxFrames) {
      step(dt);
      frames += 1;
    }
    return frames;
  };
  /** Mirrors main.ts: routeGesture (filter + single delivery) → transition. */
  const deliver = (gesture: GestureEvent): boolean =>
    transition(routeGesture(gesture, paused, current, (state, kind, code) => state.onGesture(kind, code)));
  /** Mirrors main.ts pause/resume: resume calls the active state's onResume once. */
  const setPaused = (value: boolean): void => {
    if (value === paused) return;
    paused = value;
    if (!paused) current.onResume();
  };
  const key = (code: string, repeat = false): boolean => deliver(keyGesture(code, repeat));
  const pointer = (pointerType = 'mouse', button = 0): boolean => deliver(pointerGesture(pointerType, button));
  /** Fresh gesture from READY, then run until the named state is entered. */
  const playTo = (stateName: GameStateName, dt = DT): void => {
    assert.equal(key('Space'), true, 'a fresh key starts the swing from READY');
    stepUntil(() => current.name === stateName, dt);
    assert.equal(current.name, stateName, `reached ${stateName}`);
  };

  return {
    log,
    ctx,
    sim,
    step,
    advance,
    stepUntil,
    deliver,
    key,
    pointer,
    setPaused,
    playTo,
    now: () => now,
    name: (): GameStateName => current.name,
    readyGestureCalls: (): number => readyGestureCalls,
    setSteer: (x: number, y: number): void => {
      steerX = x;
      steerY = y;
    },
  };
}

const namesOf = (m: ReturnType<typeof makeFlow>): string[] => m.log.states.map((s) => s.name);

test('RESULT skip (flying): any fresh key or primary pointer skips the hold; FLY-BACK still plays and the timeline shortens by exactly the skipped hold', () => {
  // Reference: natural expiry. RESULT hold + FLY-BACK = 2.2 s + 1.5 s.
  const ref = makeFlow('perfect');
  ref.playTo('RESULT');
  const refT0 = ref.now();
  ref.stepUntil(() => ref.name() === 'READY');
  const natural = ref.now() - refT0;
  close(natural, HOLD + FLY_SECONDS, 3 * DT, 'natural timeline RESULT → READY = resultHoldSeconds + flyBack.seconds');
  assert.deepEqual(namesOf(ref).slice(-3), ['RESULT', 'FLY-BACK', 'READY'], 'flying shot: RESULT → FLY-BACK → READY');

  // Skip 0.3 s into the hold with a fresh key.
  const m = makeFlow('perfect');
  m.playTo('RESULT');
  const t0 = m.now();
  m.advance(0.3);
  const skipT = m.now();
  assert.equal(m.name(), 'RESULT');
  assert.equal(m.key('KeyX'), true, 'a fresh key skips RESULT immediately');
  assert.equal(m.name(), 'FLY-BACK', 'flying shot skip: straight to FLY-BACK (the fly-back still plays)');
  assert.equal(m.now(), skipT, 'the skip is immediate (no frame needed)');
  assert.equal(m.log.flyBackStarts.length, 1);
  assert.equal(m.log.flyBackStarts[0]!.t, skipT, 'the camera fly-back ease starts at the skip instant');
  assert.ok(m.ctx.outcome !== null && m.ctx.outcome.label === 'PERFECT');
  m.stepUntil(() => m.name() === 'READY');
  const readyT = m.now();
  const skipped = readyT - t0;
  close(readyT - skipT, FLY_SECONDS, 2 * DT, 'FLY-BACK still lasts camera.flyBack.seconds after a skip');
  close(skipped, 0.3 + FLY_SECONDS, 3 * DT, 'skipped timeline = 0.3 s hold + full fly-back');
  close(natural - skipped, HOLD - 0.3, 4 * DT, 'the skip shortened the timeline by exactly the skipped RESULT hold');
  assert.ok(natural - skipped > 1.5, `a skipped shot reaches READY ≈ ${(natural - skipped).toFixed(2)} s sooner`);
  assert.deepEqual(namesOf(m).slice(-3), ['RESULT', 'FLY-BACK', 'READY']);
  assert.equal(m.sim.phase, 'idle', 'READY re-teed cleanly after the skip + fly-back');
  assert.deepEqual([m.sim.x, m.sim.y, m.sim.z], [0, BALL_TEE_Y, 0]);

  // Pointer skips (primary mouse button / touch) → FLY-BACK too; a non-primary button does not skip.
  const p = makeFlow('good', { seed: 11 });
  p.playTo('RESULT');
  assert.equal(p.pointer('mouse', 2), false, 'right-click does not skip RESULT');
  assert.equal(p.name(), 'RESULT');
  assert.equal(p.pointer('mouse', 0), true, 'primary pointerdown skips');
  assert.equal(p.name(), 'FLY-BACK');
  p.stepUntil(() => p.name() === 'READY');
  assert.equal(p.name(), 'READY');
  const t = makeFlow('slice', { seed: 5 });
  t.playTo('RESULT');
  assert.equal(t.pointer('touch', 0), true, 'touch contact skips');
  assert.equal(t.name(), 'FLY-BACK');
});

test('RESULT skip and natural expiry (MISS): straight to READY, FLY-BACK is never entered, no empty 1.5 s wait', () => {
  // Natural expiry.
  const m = makeFlow('miss');
  m.playTo('RESULT');
  const t0 = m.now();
  m.stepUntil(() => m.name() === 'READY');
  const hold = m.now() - t0;
  close(hold, HOLD, 2 * DT, 'MISS RESULT holds anim.resultHoldSeconds, then READY directly');
  assert.deepEqual(namesOf(m), ['SWING', 'IMPACT', 'RESULT', 'READY'], 'MISS: no FLIGHT/ROLL and no FLY-BACK');
  assert.equal(m.log.flyBackStarts.length, 0, 'startCameraFlyBack never called for a whiff');
  assert.equal(m.log.uiStates[m.log.uiStates.length - 1]!.state, 'ready');
  assert.equal(m.sim.phase, 'idle');
  assert.deepEqual([m.sim.x, m.sim.y, m.sim.z], [0, BALL_TEE_Y, 0], 'ball stayed on the tee');
  assert.ok(hold < HOLD + FLY_SECONDS, 'no extra 1.5 s fly-back is appended after the hold');

  // Skip with a fresh key 0.25 s into the hold: READY at the skip instant, nothing offered to READY.
  const s = makeFlow('miss');
  s.playTo('RESULT');
  const baseline = s.readyGestureCalls(); // 1: the fresh key that started the swing (READY → SWING)
  const s0 = s.now();
  s.advance(0.25);
  const skipT = s.now();
  assert.equal(s.key('KeyX'), true, 'fresh key skips the MISS hold');
  assert.equal(s.name(), 'READY', 'MISS skip: RESULT → READY directly (no stationary FLY-BACK)');
  assert.equal(s.now(), skipT, 'immediate — no frame spent in FLY-BACK');
  assert.equal(s.log.states.some((e) => e.name === 'FLY-BACK'), false, 'FLY-BACK never entered');
  assert.equal(s.log.flyBackStarts.length, 0, 'no camera fly-back started');
  close(s.now() - s0, 0.25, 1e-9, 'the whole wait was 0.25 s');
  assert.equal(s.readyGestureCalls(), baseline, 'the skipping key was never offered to READY');
  assert.equal(s.log.uiStates[s.log.uiStates.length - 1]!.state, 'ready');
  assert.equal(s.sim.phase, 'idle');

  // Held key (auto-repeat) after the skip: never starts a swing.
  for (let i = 0; i < 120; i += 1) {
    assert.equal(s.key('KeyX', true), false, 'auto-repeat of the held skipping key is ignored');
    s.step(DT);
  }
  assert.equal(s.name(), 'READY');
  assert.equal(s.readyGestureCalls(), baseline, 'READY never saw the skipping gesture or its repeats');

  // Steering input (e.g. a still-latched drag) never starts a swing either.
  s.setSteer(1, -1);
  for (let i = 0; i < 60; i += 1) s.step(DT);
  assert.equal(s.name(), 'READY', 'steering alone never queues a start');
  s.setSteer(0, 0);

  // A fresh keydown starts the next swing.
  assert.equal(s.key('KeyX'), true, 'fresh keydown from READY starts the swing');
  assert.equal(s.name(), 'SWING');
  assert.equal(s.readyGestureCalls(), baseline + 1);

  // Pointer skip for MISS: straight to READY, the latched pointer steers but never queues a start.
  const p = makeFlow('miss');
  p.playTo('RESULT');
  const pBaseline = p.readyGestureCalls();
  p.advance(0.2);
  assert.equal(p.pointer('touch', 0), true);
  assert.equal(p.name(), 'READY', 'MISS pointer skip lands on READY');
  assert.equal(p.log.flyBackStarts.length, 0);
  assert.equal(p.readyGestureCalls(), pBaseline);
  p.setSteer(0.8, 0.6); // finger held down and dragging
  for (let i = 0; i < 90; i += 1) p.step(DT);
  assert.equal(p.name(), 'READY', 'a latched drag pointer does not queue a start');
  assert.equal(p.readyGestureCalls(), pBaseline);
  p.setSteer(0, 0);
  assert.equal(p.pointer('touch', 0), true, 'a fresh pointerdown starts the swing');
  assert.equal(p.name(), 'SWING');
  assert.equal(p.readyGestureCalls(), pBaseline + 1);
});

test('every ?zone= fixture: only MISS exits RESULT to READY; every flying outcome skips to FLY-BACK', () => {
  const seen = new Set<string>();
  for (const fixture of zoneFixtures) {
    seen.add(fixture.region);
    const m = makeFlow(fixture.name, { seed: 3 });
    m.playTo('RESULT');
    const baseline = m.readyGestureCalls(); // 1: the fresh key that started the swing
    assert.equal(m.sim.phase, fixture.region === 'miss' ? 'idle' : 'stopped', `${fixture.name}: ball at rest before RESULT`);
    assert.equal(m.key('Space'), true, `${fixture.name}: fresh key skips RESULT`);
    const expected: GameStateName = fixture.region === 'miss' ? 'READY' : 'FLY-BACK';
    assert.equal(m.name(), expected, `${fixture.name} (${fixture.label}) skip → ${expected}`);
    if (fixture.region === 'miss') {
      assert.equal(m.sim.distanceM, 0, 'whiff: ball never moved');
      assert.equal(m.log.flyBackStarts.length, 0);
    } else {
      assert.ok(m.sim.distanceM > 0, `${fixture.name}: ball travelled ${m.sim.distanceM.toFixed(1)} m`);
      assert.equal(m.log.flyBackStarts.length, 1, `${fixture.name}: fly-back started at the skip`);
    }
    assert.equal(m.readyGestureCalls(), baseline, `${fixture.name}: skipping gesture not re-delivered to READY`);
    // And the shot completes to READY cleanly.
    m.stepUntil(() => m.name() === 'READY');
    assert.equal(m.name(), 'READY');
    assert.equal(m.sim.phase, 'idle');
    assert.deepEqual([m.sim.x, m.sim.y, m.sim.z], [0, BALL_TEE_Y, 0]);
  }
  assert.ok(seen.has('miss') && seen.has('perfect') && seen.has('slice') && seen.has('hook'), 'sweep covered the fixtures');
});

test('double-trigger guard (key): the key that skips RESULT held through the transition (auto-repeat) never starts a swing; a fresh keydown does', () => {
  // Flying shot: RESULT → FLY-BACK → READY with the skipping key held the whole way.
  const m = makeFlow('perfect', { seed: 21 });
  m.playTo('RESULT');
  const baseline = m.readyGestureCalls(); // 1: the fresh key that started the swing
  m.advance(0.2);
  assert.equal(m.key('Space'), true, 'fresh Space skips RESULT');
  assert.equal(m.name(), 'FLY-BACK');

  // The key stays down: the OS keeps sending auto-repeat keydowns every ~30 ms for the rest of the fly-back and beyond.
  let repeats = 0;
  const holdKey = (): void => {
    assert.equal(m.key('Space', true), false, 'auto-repeat keydown is filtered in every state');
    repeats += 1;
  };
  for (let i = 0; i < 200 && m.name() !== 'READY'; i += 1) {
    if (i % 2 === 0) holdKey();
    m.step(DT);
  }
  assert.equal(m.name(), 'READY', 'held key did not disturb the fly-back (it still ran its full length to READY)');
  assert.equal(m.log.flyBackStarts.length, 1, 'one fly-back, not skipped or restarted by the held key');

  // Keep holding in READY for 2 s: still READY, READY.onGesture was never called.
  for (let i = 0; i < 120; i += 1) {
    if (i % 2 === 0) holdKey();
    m.step(DT);
  }
  assert.equal(m.name(), 'READY', 'a held key (auto-repeat) never rolls into the next swing');
  assert.equal(m.readyGestureCalls(), baseline, 'READY.onGesture was never invoked for the held key or its repeats');
  assert.ok(repeats > 90, 'the test really fed auto-repeat keydowns throughout FLY-BACK and the READY hold');

  // Only a FRESH keydown (key released, pressed again) starts the swing.
  assert.equal(m.key('Space', false), true, 'fresh keydown starts the swing');
  assert.equal(m.name(), 'SWING');
  assert.equal(m.readyGestureCalls(), baseline + 1);

  // A different fresh key also works - "any key".
  const m2 = makeFlow('miss', { seed: 4 });
  m2.playTo('RESULT');
  const baseline2 = m2.readyGestureCalls();
  assert.equal(m2.key('KeyQ'), true);
  assert.equal(m2.name(), 'READY');
  for (let i = 0; i < 60; i += 1) {
    assert.equal(m2.key('KeyQ', true), false);
    m2.step(DT);
  }
  assert.equal(m2.name(), 'READY');
  assert.equal(m2.readyGestureCalls(), baseline2);
  assert.equal(m2.key('ArrowUp', false), true, 'a fresh arrow keydown starts (any-key start)');
  assert.equal(m2.name(), 'SWING');
  assert.equal(m2.readyGestureCalls(), baseline2 + 1);
});

test('double-trigger guard (pointer): a skipping pointerdown latches as a drag and steers, but never queues a start; a fresh pointerdown starts', () => {
  // Flying shot: pointerdown in RESULT → FLY-BACK; pointer held and dragged through the flight home.
  const m = makeFlow('perfect', { seed: 13 });
  m.playTo('RESULT');
  const baseline = m.readyGestureCalls(); // 1: the fresh key that started the swing
  m.advance(0.2);
  assert.equal(m.pointer('mouse', 0), true, 'primary pointerdown skips RESULT');
  assert.equal(m.name(), 'FLY-BACK');

  // Pointer stays down (a drag, input.ts keeps it latched): every frame feeds steering, no new gesture events.
  m.setSteer(0.9, -0.4);
  let guard = 0;
  while (m.name() !== 'READY' && guard < 300) {
    m.step(DT);
    guard += 1;
  }
  assert.equal(m.name(), 'READY', 'reached READY with the pointer still down');
  for (let i = 0; i < 90; i += 1) m.step(DT); // still dragging in READY
  assert.equal(m.name(), 'READY', 'a latched drag pointer never queues a start');
  assert.equal(m.readyGestureCalls(), baseline, 'READY never received a gesture');
  m.setSteer(0, 0);

  // Release + fresh press starts the swing.
  assert.equal(m.pointer('touch', 0), true, 'fresh pointerdown starts SWING');
  assert.equal(m.name(), 'SWING');
  assert.equal(m.readyGestureCalls(), baseline + 1);

  // MISS: the skipping pointerdown lands on READY in the same dispatch - READY must not see it.
  const s = makeFlow('miss', { seed: 17 });
  s.playTo('RESULT');
  const baselineS = s.readyGestureCalls();
  s.advance(0.15);
  assert.equal(s.pointer('mouse', 0), true, 'pointerdown skips the MISS hold');
  assert.equal(s.name(), 'READY', 'MISS pointer skip → READY directly');
  assert.equal(s.readyGestureCalls(), baselineS, 'the skipping pointerdown was not offered to READY (no start-and-skip double trigger)');
  assert.equal(s.log.states.filter((e) => e.name === 'SWING').length, 1, 'the only SWING visited was the first shot');
  assert.equal(s.log.states.filter((e) => e.name === 'READY').length, 1, 'exactly one READY entry so far (the boot entry is not logged)');
  s.setSteer(-1, 1); // the same finger keeps steering - harmless in READY
  for (let i = 0; i < 90; i += 1) s.step(DT);
  assert.equal(s.name(), 'READY');
  assert.equal(s.readyGestureCalls(), baselineS);
  s.setSteer(0, 0);
  assert.equal(s.pointer('mouse', 0), true, 'a fresh pointerdown starts the next swing');
  assert.equal(s.name(), 'SWING');
  assert.equal(s.readyGestureCalls(), baselineS + 1);

  // Non-primary buttons never skip or start.
  const r = makeFlow('perfect', { seed: 19 });
  r.playTo('RESULT');
  assert.equal(r.pointer('mouse', 2), false, 'right button ignored in RESULT');
  assert.equal(r.name(), 'RESULT');
  r.key('KeyR'); // R abort → READY
  assert.equal(r.name(), 'READY');
  assert.equal(r.pointer('mouse', 1), false, 'middle button ignored in READY');
  assert.equal(r.name(), 'READY');
  assert.equal(r.pointer('mouse', 2), false, 'right button ignored in READY');
  assert.equal(r.name(), 'READY');
});

test('R in RESULT is still the instant abort to READY (skips FLY-BACK); a held R never rolls into a new swing', () => {
  const m = makeFlow('perfect', { seed: 23 });
  m.playTo('RESULT');
  const baseline = m.readyGestureCalls(); // 1: the fresh key that started the swing
  m.advance(0.2);
  assert.equal(m.key('KeyR'), true);
  assert.equal(m.name(), 'READY', 'R aborts RESULT straight to READY');
  assert.equal(m.log.flyBackStarts.length, 0, 'R skips the animated fly-back');
  assert.equal(m.log.states.some((e) => e.name === 'FLY-BACK'), false);
  assert.equal(m.readyGestureCalls(), baseline, 'the aborting R was not offered to READY');
  // R is held: auto-repeat must not start a swing from READY.
  for (let i = 0; i < 90; i += 1) {
    assert.equal(m.key('KeyR', true), false);
    m.step(DT);
  }
  assert.equal(m.name(), 'READY');
  assert.equal(m.readyGestureCalls(), baseline);
  // A fresh R is just an any-key start in READY.
  assert.equal(m.key('KeyR', false), true);
  assert.equal(m.name(), 'SWING');
  assert.equal(m.readyGestureCalls(), baseline + 1);

  // MISS + R: READY as well (it already goes straight there).
  const s = makeFlow('miss', { seed: 29 });
  s.playTo('RESULT');
  const baselineS = s.readyGestureCalls();
  assert.equal(s.key('KeyR'), true);
  assert.equal(s.name(), 'READY');
  assert.equal(s.readyGestureCalls(), baselineS);
});

test('RESULT: gestures are ignored while paused; on resume the remaining hold continues and a skip still works', () => {
  const m = makeFlow('perfect', { seed: 31 });
  m.playTo('RESULT');
  const t0 = m.now();
  m.advance(0.4);
  const pausedAt = m.now();
  m.setPaused(true);

  // Paused: a keypress is filtered by the gesture guard, and frames don't advance anything.
  assert.equal(m.key('Space'), false, 'gestures are ignored while paused');
  assert.equal(m.name(), 'RESULT');
  for (let i = 0; i < 600; i += 1) m.step(DT); // 10 s of wall-clock frames
  assert.equal(m.name(), 'RESULT', 'RESULT hold does not drain while paused');
  assert.equal(m.now(), pausedAt, 'no simulation time passed while paused');

  m.setPaused(false);
  const resumeT = m.now();
  m.stepUntil(() => m.name() === 'FLY-BACK');
  close(m.now() - resumeT, HOLD - 0.4, 2 * DT, 'after resume the remaining hold (2.2 − 0.4 s) runs out normally');
  assert.ok(m.now() - t0 > HOLD - 2 * DT, 'the paused 10 s were not charged to the hold');
  // FLY-BACK still plays in full after the resumed expiry.
  const fbT = m.now();
  m.stepUntil(() => m.name() === 'READY');
  close(m.now() - fbT, FLY_SECONDS, 2 * DT, 'fly-back plays its full length');

  // A skip after a pause/resume works immediately.
  const s = makeFlow('perfect', { seed: 37 });
  s.playTo('RESULT');
  s.setPaused(true);
  s.step(DT);
  s.setPaused(false);
  s.advance(0.1);
  assert.equal(s.key('KeyX'), true, 'skip still works after resume');
  assert.equal(s.name(), 'FLY-BACK');
});

test('label polish: the shot label stays up as FLY-BACK begins and is hidden at READY; a MISS hides it as READY returns', () => {
  // Flying shot (natural expiry): no hideOutcome at FLY-BACK enter, one at READY enter.
  const m = makeFlow('perfect', { seed: 41 });
  m.playTo('RESULT');
  assert.equal(m.log.outcomeLabels.length, 1, 'label popped once');
  m.stepUntil(() => m.name() === 'FLY-BACK');
  const fbT = m.now();
  assert.equal(m.log.uiStates.find((e) => e.t === fbT)?.state, 'flyback', 'overlay enters flyback');
  assert.ok(!m.log.hiddenLabels.some((e) => e.t === fbT), 'label not hidden at FLY-BACK enter (CSS fades it out during the flight home)');
  assert.ok(m.log.counterResets.some((e) => e.t === fbT), 'counters still reset at FLY-BACK enter');
  m.stepUntil(() => m.name() === 'READY');
  const readyT = m.now();
  assert.ok(m.log.hiddenLabels.some((e) => e.t === readyT), 'READY hideOutcome removes the label');
  assert.equal(m.log.uiStates.find((e) => e.t === readyT)?.state, 'ready');

  // Skip mid-hold: the label is still up when the fly-back starts, hidden at READY.
  const s = makeFlow('hook', { seed: 43 });
  s.playTo('RESULT');
  s.advance(0.2);
  const hiddenBefore = s.log.hiddenLabels.length;
  assert.equal(s.key('KeyX'), true);
  assert.equal(s.log.hiddenLabels.length, hiddenBefore, 'skip does not hide the label - it fades during FLY-BACK');
  s.stepUntil(() => s.name() === 'READY');
  assert.equal(s.log.hiddenLabels.length, hiddenBefore + 1, 'hidden exactly once, at READY');
  assert.equal(s.log.hiddenLabels[s.log.hiddenLabels.length - 1]!.t, s.now(), 'logged at READY enter (same frame time)');
  assert.equal(s.log.uiStates.find((e) => e.state === 'ready' && e.t === s.now()) !== undefined, true, 'READY entered on that frame');

  // MISS: RESULT → READY hides the label as the prompt comes back.
  const w = makeFlow('miss', { seed: 47 });
  w.playTo('RESULT');
  const before = w.log.hiddenLabels.length;
  w.stepUntil(() => w.name() === 'READY');
  assert.equal(w.log.hiddenLabels.length, before + 1, 'MISS: label hidden at READY');
});

// ---------------------------------------------------------------------------
// 4. Pause on blur — camera rig freezes mid-FLY-BACK / mid-chase and resumes identically
// ---------------------------------------------------------------------------

test('pause mid-FLY-BACK: real wall-clock pause with no rig updates leaves the eased return bit-identical to a never-paused control, landing bit-exactly on the tee', async () => {
  const makeChasedRig = () => {
    const rig = createCameraRig(ASPECT, false);
    rig.setViewport(1280, 800);
    rig.armFollow();
    for (let i = 0; i < 180; i += 1) rig.update(DT, 0, BALL_R, -150); // chase a resting ball downrange
    assert.equal(rig.beginCameraFlyBack(), true);
    return rig;
  };
  const snap = (rig: ReturnType<typeof createCameraRig>) => ({
    px: rig.camera.position.x,
    py: rig.camera.position.y,
    pz: rig.camera.position.z,
    fov: rig.camera.fov,
    near: rig.fogNear,
    far: rig.fogFar,
  });

  const paused = makeChasedRig();
  const control = makeChasedRig();
  const start = snap(paused);

  // 0.5 s of fly-back on both.
  for (let i = 0; i < 30; i += 1) {
    paused.update(DT, 0, BALL_R, -150);
    control.update(DT, 0, BALL_R, -150);
  }
  const mid = snap(paused);
  assert.deepEqual(mid, snap(control), 'identical at the pause instant');
  assert.ok(mid.fov > config.camera.initial.fov && mid.fov < config.camera.follow.flightFov, 'mid fly-back: lens between 34° and 55°');
  const e25 = easeInOutCubic((30 * DT) / FLY_SECONDS);
  close(mid.fov, start.fov + (config.camera.initial.fov - start.fov) * e25, 1e-12, 'mid fly-back sits on the inOutCubic curve');

  // Blur mid-FLY-BACK: the rig is simply not updated while wall-clock time passes (main.ts frame() returns early).
  await sleep(80);

  // Resume: both rigs get the exact same remaining frame sequence (0.5 s → landing + a settle frame).
  const remaining = Math.ceil(FLY_SECONDS / DT) + 3;
  let landedAt = -1;
  for (let i = 0; i < remaining; i += 1) {
    paused.update(DT, 0, BALL_R, -150);
    control.update(DT, 0, BALL_R, -150);
    assert.deepEqual(snap(paused), snap(control), `frame ${i + 1} after resume matches the never-paused rig bit-for-bit`);
    if (landedAt < 0 && paused.camera.position.z === config.camera.initial.pos[2] && paused.camera.fov === config.camera.initial.fov) {
      landedAt = i + 1;
    }
  }
  // Landing happened on the first frame at/after the full 1.5 s of ACTIVE fly-back time (pause time excluded).
  const activeFramesAtLanding = 30 + landedAt;
  assert.ok(activeFramesAtLanding * DT >= FLY_SECONDS - 1e-9 && activeFramesAtLanding * DT <= FLY_SECONDS + DT + 1e-9, `landed after ${(activeFramesAtLanding * DT).toFixed(4)} s of active fly-back`);
  // Bit-exact tee framing + tee fog after the pause.
  assert.deepEqual(
    [paused.camera.position.x, paused.camera.position.y, paused.camera.position.z],
    [config.camera.initial.pos[0], config.camera.initial.pos[1], config.camera.initial.pos[2]],
    'position lands bit-exactly on the tee',
  );
  assert.equal(paused.camera.fov, config.camera.initial.fov, 'fov lands bit-exactly on the tee fov');
  assert.equal(paused.fogNear, config.scene.fog.nearM, 'fog near back at the tee value');
  assert.equal(paused.fogFar, config.scene.fog.farM, 'fog far back at the tee value');
});

test('pause mid-chase: the tee hold + chase only advance with active frames — an 80 ms wall-clock gap with no updates adds nothing', async () => {
  const makeRig = () => {
    const rig = createCameraRig(ASPECT, false);
    rig.setViewport(1280, 800);
    rig.armFollow();
    return rig;
  };
  const snap = (rig: ReturnType<typeof createCameraRig>) => ({
    px: rig.camera.position.x,
    py: rig.camera.position.y,
    pz: rig.camera.position.z,
    fov: rig.camera.fov,
    fogNear: rig.fogNear,
    fogFar: rig.fogFar,
    ballScale: rig.ballScale,
  });
  // Deterministic ball path: 25 m/s downrange, climbing.
  const ballAt = (t: number): readonly [number, number, number] => [0, 1 + 12 * t, -25 * t];
  const TOTAL_FRAMES = 150;
  const PAUSE_AFTER = 18; // 0.30 s of active flight: inside the 0.45 s tee-hold window

  // Control: a never-paused rig driven through every frame.
  const control = makeRig();
  const controlSnaps: ReturnType<typeof snap>[] = [];
  for (let i = 1; i <= TOTAL_FRAMES; i += 1) {
    const [x, y, z] = ballAt(i * DT);
    control.update(DT, x, y, z);
    controlSnaps.push(snap(control));
  }
  const controlFirstMoved = controlSnaps.findIndex((s) => !(s.px === config.camera.initial.pos[0] && s.py === config.camera.initial.pos[1] && s.pz === config.camera.initial.pos[2] && s.fov === config.camera.initial.fov));

  // Paused: same frame sequence, with a real 80 ms wall-clock gap after frame 18 and NO rig updates during it.
  const paused = makeRig();
  for (let i = 1; i <= PAUSE_AFTER; i += 1) {
    const [x, y, z] = ballAt(i * DT);
    paused.update(DT, x, y, z);
    assert.deepEqual(snap(paused), controlSnaps[i - 1], `frame ${i} lockstep before the pause`);
  }
  assert.equal(paused.camera.fov, config.camera.initial.fov, 'still on the tee framing inside the delay window');
  const frozen = snap(paused);
  await sleep(80);
  assert.deepEqual(snap(paused), frozen, 'no wall-clock dependence: the rig is untouched by the pause gap');
  for (let i = PAUSE_AFTER + 1; i <= TOTAL_FRAMES; i += 1) {
    const [x, y, z] = ballAt(i * DT);
    paused.update(DT, x, y, z);
    assert.deepEqual(snap(paused), controlSnaps[i - 1], `frame ${i} after resume matches the never-paused control bit-for-bit`);
  }

  // The lens only starts opening after camera.follow.delaySeconds of ACTIVE flight time has elapsed.
  assert.ok(controlFirstMoved >= 0, 'the chase engaged');
  const firstMovedSeconds = (controlFirstMoved + 1) * DT;
  assert.ok(
    firstMovedSeconds > config.camera.follow.delaySeconds && firstMovedSeconds <= config.camera.follow.delaySeconds + 2 * DT + 1e-9,
    `first lens movement at ${firstMovedSeconds.toFixed(3)} s active time (delay ${config.camera.follow.delaySeconds} s)`,
  );
  const end = snap(paused);
  assert.ok(end.fov > config.camera.initial.fov + 5, 'chase engaged and opened the lens after the delay');
  assert.ok(end.pz !== frozen.pz, 'camera moved after resuming');
  assert.ok(end.pz < frozen.pz, 'camera chased downrange toward the ball');
});
