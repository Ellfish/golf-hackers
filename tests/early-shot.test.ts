import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config, type ShotLabel } from '../src/config.ts';
import { createCrosshair } from '../src/systems/crosshair.ts';
import { createRng } from '../src/systems/rng.ts';
import { classifyOutcome, resolveZoneFixture } from '../src/systems/impact-model.ts';
import { createSwingState } from '../src/states/swing.ts';
import { createReadyState } from '../src/states/ready.ts';
import { createFlightState } from '../src/states/flight.ts';
import { createRollState } from '../src/states/roll.ts';
import { createResultState } from '../src/states/result.ts';
import type { GameContext, GameState, GameStateName } from '../src/states/game-state.ts';

/**
 * Hidden P early shot (open item #7, decided; PLAN §4): a fresh KeyP during the
 * SWING timer finishes the swing at the current crosshair position on the next
 * COMPLETED fixed substep, through the same finish path as timer expiry.
 *
 * The swing state machine is driven headlessly with a minimal fake GameContext
 * (real systems/crosshair.ts + seeded systems/rng.ts, recording UI stubs), so the
 * assertions cover the actual state + clock code.
 */

const SEED = 20261229;
const SUBSTEPS_PER_SECOND = config.swing.substepHz;
const H = 1 / SUBSTEPS_PER_SECOND;
const SWING_TICKS = Math.floor(config.swing.timerSeconds * SUBSTEPS_PER_SECOND + 1e-9);

interface UiLog {
  states: string[];
  labels: { label: ShotLabel; color: string }[];
  aimRig: boolean[];
  reticle: boolean[];
}

interface Harness {
  state: GameState;
  crosshair: ReturnType<typeof createCrosshair>;
  ctx: GameContext;
  log: UiLog;
  flight: GameState;
  result: GameState;
  ready: GameState;
}

function fakeState(name: GameStateName): GameState {
  return {
    name,
    enter(): void {},
    exit(): void {},
    update(): GameState | null {
      return null;
    },
    onGesture(): GameState | null {
      return null;
    },
    onResume(): void {},
  };
}

function makeHarness(seed = SEED): Harness {
  const crosshair = createCrosshair();
  const log: UiLog = { states: [], labels: [], aimRig: [], reticle: [] };
  const flight = fakeState('FLIGHT');
  const result = fakeState('RESULT');
  const ready = fakeState('READY');
  const roll = fakeState('ROLL');
  const steer = { x: 0, y: 0 };
  const ctx = {
    crosshair,
    rng: createRng(seed),
    steer,
    forcedZone: null,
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
      hideOutcome(): void {},
      setState(state: string): void {
        log.states.push(state);
      },
      updateTimerBar(): void {},
      setSteering(): void {},
      showOutcome(label: ShotLabel, color: string): void {
        log.labels.push({ label, color });
      },
    },
    setAimRigVisible(visible: boolean): void {
      log.aimRig.push(visible);
    },
    setReticleVisible(visible: boolean): void {
      log.reticle.push(visible);
    },
  } as unknown as GameContext;
  const state = createSwingState(ctx, { ready: () => ready, flight: () => flight, result: () => result });
  state.enter();
  return { state, crosshair, ctx, log, flight, result, ready };
}

/** A reference harness stepped `ticks` fixed substeps at exactly h per frame, never pressing P. */
function referenceAt(ticks: number, seed = SEED): { x: number; y: number } {
  const h = makeHarness(seed);
  for (let i = 0; i < ticks; i += 1) {
    assert.equal(h.state.update(H), null, 'reference swing is still running before expiry');
  }
  return { x: h.crosshair.x, y: h.crosshair.y };
}

test('P during the timer finishes on the next completed fixed substep with the substep-grid position', () => {
  const P_TICK = 90; // 0.75 s into the 3.5 s timer
  const a = makeHarness();
  for (let i = 0; i < P_TICK; i += 1) assert.equal(a.state.update(H), null);
  assert.equal(a.crosshair.substeps, P_TICK);
  assert.equal(a.crosshair.expired, false);
  assert.equal(a.crosshair.expiryTick, SWING_TICKS, 'the timer still has its full length before P');

  // P gesture: stays in SWING, nothing is sampled at the gesture instant (no mid-substep finish).
  assert.equal(a.state.onGesture('key', 'KeyP'), null, 'P keeps SWING until the next completed substep');
  assert.equal(a.crosshair.expired, false, 'not finished at the gesture instant');
  assert.equal(a.crosshair.substeps, P_TICK);
  assert.equal(a.log.labels.length, 0, 'no label until the substep completes');

  // The next frame carries TWO substeps of frame time: the shot must be taken after the FIRST one.
  const next = a.state.update(2 * H);
  assert.equal(next, a.flight, 'P hands off to FLIGHT through the same finish path as expiry');
  assert.equal(a.crosshair.substeps, P_TICK + 1, 'sampled on the next completed fixed substep');
  assert.equal(a.crosshair.expiryTick, P_TICK + 1, 'the swing ends at that tick');
  assert.equal(a.crosshair.expired, true);
  assert.equal(a.crosshair.remainingSeconds, 0, 'timer reads empty');
  assert.equal(a.crosshair.timerFraction, 0);

  // The sampled position is EXACTLY the substep-grid state at tick P_TICK + 1 …
  const atNextTick = referenceAt(P_TICK + 1);
  assert.equal(a.crosshair.x, atNextTick.x, 'x = reference tick P_TICK+1 (bit-identical)');
  assert.equal(a.crosshair.y, atNextTick.y, 'y = reference tick P_TICK+1 (bit-identical)');
  // … and not the position at other ticks: neither mid-substep at the request tick nor after the second substep.
  const atRequestTick = referenceAt(P_TICK);
  const atSecondSubstep = referenceAt(P_TICK + 2);
  assert.ok(Math.hypot(a.crosshair.x - atRequestTick.x, a.crosshair.y - atRequestTick.y) > 1e-9, 'not the request-tick position');
  assert.ok(Math.hypot(a.crosshair.x - atSecondSubstep.x, a.crosshair.y - atSecondSubstep.y) > 1e-9, 'the rest of the frame was discarded');

  // Same finish path as an expired shot: classification from the sampled position, label + colour, loop hidden.
  const outcome = classifyOutcome(a.crosshair.x, a.crosshair.y);
  assert.equal(a.ctx.outcome?.region, outcome.region);
  assert.equal(a.ctx.outcome?.label, outcome.label);
  assert.equal(a.log.labels.length, 1);
  assert.deepEqual(a.log.labels[0], { label: outcome.label, color: config.ui.labelColors[outcome.label] });
  assert.equal(a.log.aimRig[a.log.aimRig.length - 1], false, 'aim rig hidden at expiry, like a timer finish');

  // Frozen afterwards: further clock steps never move the sampled position, and requestEarlyFinish is a no-op.
  a.crosshair.requestEarlyFinish();
  a.crosshair.step(1, 1, 0.5);
  assert.equal(a.crosshair.substeps, P_TICK + 1);
  assert.equal(a.crosshair.x, atNextTick.x);
  assert.equal(a.crosshair.y, atNextTick.y);
});

test('P waits for a substep to COMPLETE when the request frame is shorter than one substep', () => {
  const P_TICK = 50;
  const a = makeHarness();
  for (let i = 0; i < P_TICK; i += 1) assert.equal(a.state.update(H), null);
  assert.equal(a.state.onGesture('key', 'KeyP'), null);

  // Half a substep of frame time: no substep completes, so the swing must stay alive.
  assert.equal(a.state.update(H / 2), null, 'no finished substep yet → still SWING');
  assert.equal(a.crosshair.substeps, P_TICK);
  assert.equal(a.crosshair.expired, false);
  assert.equal(a.log.labels.length, 0);

  // The next half completes exactly one substep → the early finish lands on tick P_TICK + 1.
  assert.equal(a.state.update(H / 2), a.flight);
  assert.equal(a.crosshair.substeps, P_TICK + 1);
  assert.equal(a.crosshair.expiryTick, P_TICK + 1);
  const ref = referenceAt(P_TICK + 1);
  assert.equal(a.crosshair.x, ref.x);
  assert.equal(a.crosshair.y, ref.y);
});

test('P immediately at swing start still executes one full substep (never a zero-tick sample)', () => {
  const a = makeHarness();
  assert.equal(a.state.onGesture('key', 'KeyP'), null);
  assert.equal(a.state.update(H), a.flight);
  assert.equal(a.crosshair.substeps, 1);
  assert.equal(a.crosshair.expiryTick, 1);
  const ref = referenceAt(1);
  assert.equal(a.crosshair.x, ref.x);
  assert.equal(a.crosshair.y, ref.y);
});

test('without P the swing runs the full configured timer; P after expiry is a no-op', () => {
  const a = makeHarness();
  for (let i = 0; i < SWING_TICKS - 1; i += 1) assert.equal(a.state.update(H), null);
  assert.equal(a.crosshair.expired, false);
  assert.equal(a.state.update(H), a.flight, 'expires at the configured timer tick');
  assert.equal(a.crosshair.substeps, SWING_TICKS);
  assert.equal(a.crosshair.expiryTick, SWING_TICKS);
  assert.equal(a.log.labels.length, 1);

  const before = { x: a.crosshair.x, y: a.crosshair.y };
  a.crosshair.requestEarlyFinish();
  a.crosshair.step(1, 1, 1);
  assert.equal(a.crosshair.substeps, SWING_TICKS, 'no extra substeps after expiry');
  assert.deepEqual({ x: a.crosshair.x, y: a.crosshair.y }, before, 'position frozen after expiry');
});

test('restart (blur/refocus, open item #14) clears a pending P request: the restarted swing runs its full timer', () => {
  const a = makeHarness();
  for (let i = 0; i < 30; i += 1) a.state.update(H);
  a.state.onGesture('key', 'KeyP'); // pending, not yet processed
  a.state.onResume(); // crosshair.restart(): clock reset, timer full again
  assert.equal(a.crosshair.substeps, 0);
  assert.equal(a.crosshair.expiryTick, SWING_TICKS);
  assert.equal(a.crosshair.expired, false);

  // Stepping past the original request tick must NOT finish the swing any more.
  for (let i = 0; i < 200; i += 1) assert.equal(a.state.update(H), null);
  assert.equal(a.crosshair.substeps, 200);
  assert.equal(a.crosshair.expired, false);
  assert.equal(a.log.labels.length, 0);

  // It still ends normally at the configured timer.
  let finished: GameState | null = null;
  for (let i = 200; i < SWING_TICKS + 5 && finished === null; i += 1) finished = a.state.update(H);
  assert.equal(finished, a.flight);
  assert.equal(a.crosshair.substeps, SWING_TICKS);
  assert.equal(a.crosshair.expiryTick, SWING_TICKS);
});

test('P with a forced MISS fixture goes straight to RESULT (no flight), label MISS — like an expired whiff', () => {
  const a = makeHarness();
  a.ctx.forcedZone = resolveZoneFixture('miss');
  assert.notEqual(a.ctx.forcedZone, null);
  for (let i = 0; i < 40; i += 1) assert.equal(a.state.update(H), null);

  assert.equal(a.state.onGesture('key', 'KeyP'), null);
  const next = a.state.update(H);
  assert.equal(next, a.result, 'MISS skips FLIGHT and goes straight to RESULT');
  assert.equal(a.ctx.outcome?.region, 'miss');
  assert.equal(a.ctx.outcome?.label, 'MISS');
  assert.equal(a.log.labels.length, 1);
  assert.equal(a.log.labels[0]?.label, 'MISS');
  assert.equal(a.log.labels[0]?.color, config.ui.labelColors.MISS);
  assert.equal(a.crosshair.expired, true);
  assert.equal(a.crosshair.substeps, 41, 'forced position applied on the completed substep, after 40 steps + 1');
});

test('P in READY is an ordinary any-key start; P is ignored in FLIGHT / ROLL / RESULT (only R aborts)', () => {
  const h = makeHarness();
  const ready = fakeState('READY');
  const flight = fakeState('FLIGHT');
  const roll = fakeState('ROLL');
  const result = fakeState('RESULT');
  const swing = fakeState('SWING');

  // READY: any fresh key (P included) starts SWING — so P, P = start + immediate shot.
  const readyState = createReadyState(h.ctx, () => swing);
  assert.equal(readyState.onGesture('key', 'KeyP'), swing);
  assert.equal(readyState.onGesture('pointer', ''), swing);

  // FLIGHT / ROLL / RESULT: P does nothing; R still aborts to READY.
  const flightState = createFlightState(h.ctx, { roll: () => roll, ready: () => ready });
  const rollState = createRollState(h.ctx, { result: () => result, ready: () => ready });
  const resultState = createResultState(h.ctx, { ready: () => ready });
  for (const [name, state] of [['FLIGHT', flightState], ['ROLL', rollState], ['RESULT', resultState]] as const) {
    assert.equal(state.onGesture('key', 'KeyP'), null, `${name}: P is ignored`);
    assert.equal(state.onGesture('key', 'KeyW'), null, `${name}: steering keys are ignored`);
    assert.equal(state.onGesture('key', 'KeyR'), ready, `${name}: R still aborts to READY`);
  }
  assert.equal(flightState.name, 'FLIGHT');
  assert.equal(rollState.name, 'ROLL');
  assert.equal(resultState.name, 'RESULT');
  assert.ok(flight !== null && result !== null);
});
