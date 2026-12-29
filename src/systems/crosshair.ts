import { config } from '../config';

/**
 * Crosshair system (M2 steering dynamics + M3 drift, random-start host and
 * timeout clock).
 *
 * PLAN.md §5 dynamics, integrated at fixed substeps so the result is
 * deterministic under frame jitter:
 *
 *   a  = inputForce · inputDir + drift(t)
 *   v += a · dt;  v *= exp(−damping · dt)
 *   p += v · dt;  p  = clampToUnitCircle(p)   (inelastic rim, M2-approved)
 *
 * Coordinates are ring-radius units: +x right, +y up, |p| ≤ 1 (the outer edge
 * ring). The crosshair speed never affects the outcome — only the position at
 * timeout does.
 *
 * --- Timeout sampling (open item #10) ---------------------------------------
 * The timer and the crosshair share ONE fixed-substep clock. `startSwing` sets
 *   expiryTick = floor(timerSeconds / h)        (h = 1 / substepHz, 1/120 s)
 * i.e. the index of the LAST fixed substep at or before timer expiry. `step`
 * runs whole substeps of exactly h seconds from the frame-time accumulator and
 * STOPS the moment `substeps` reaches `expiryTick`, discarding any leftover
 * frame time. The outcome position is therefore `x, y` at the end of substep
 * `expiryTick` — the same numbers whether the frame rate was 144 Hz, 60 Hz, or
 * one 50 ms hitch, because frame time only decides HOW MANY substeps run per
 * frame, never how long a substep is or when the swing ends. Drift is evaluated
 * at t = substeps · h, so it is frame-rate independent too.
 *
 * --- Hidden P early shot (open item #7, decided; PLAN §4) --------------------
 * `requestEarlyFinish()` arms an early finish. It is processed at the next
 * COMPLETED fixed substep: the first substep that finishes inside `step()`
 * after the request sets `expiryTick = substeps` and stops the clock, so the
 * outcome position is always a substep-grid state (never mid-substep) and the
 * timer bar / remaining time read zero from that tick on. If no substep
 * completes in the frame that sees the request (accumulator < h), the request
 * stays pending until one does. A swing restart (blur/refocus, open item #14)
 * clears a pending request: the restarted swing runs its full timer again.
 */

export interface CrosshairState {
  /** Normalised crosshair position, ring-radius units, |p| ≤ 1. */
  readonly x: number;
  readonly y: number;
  /** Velocity, ring-radius units per second. */
  readonly vx: number;
  readonly vy: number;
  /** Distance from the sweet spot, ring-radius units, 0…1. */
  readonly radius: number;
  /** In-plane lean from lateral velocity, radians, Three rotation.z convention (CCW positive). */
  readonly tiltRadians: number;

  // --- M3: swing clock -----------------------------------------------------
  /** Fixed substeps executed since the current swing (re)started. */
  readonly substeps: number;
  /** Total substeps in a swing: the last fixed substep at/before timer expiry. */
  readonly expiryTick: number;
  /** True once the expiry substep has been executed (outcome position is final). */
  readonly expired: boolean;
  /** Timer bar fraction, 1 at swing start → 0 at expiry (drains one tick per substep). */
  readonly timerFraction: number;
  /** Remaining timer seconds on the substep clock: (expiryTick − substeps) · h. */
  readonly remainingSeconds: number;

  /**
   * Spawns the crosshair at (x0, y0) at rest, copies the six drift phases
   * (`phases[0..2]` x-axis layers, `phases[3..5]` y-axis layers, radians), resets
   * the clock and arms the timer at `config.swing.timerSeconds`.
   */
  startSwing(x0: number, y0: number, phases: Float64Array): void;
  /**
   * Re-runs the SAME swing from the top: same spawn point and drift phases,
   * zero velocity, clock reset, timer full (open item #14 — refocus mid-swing).
   */
  restart(): void;
  /**
   * Teleports the crosshair to a forced final position (test harness `?zone=`),
   * zeroing velocity. Used at expiry, just before classification.
   */
  forcePosition(x: number, y: number): void;
  /**
   * Advances the simulation by `dt` seconds under steering input (`inputX`,
   * `inputY` with |input| ≤ 1; diagonals already normalised). Whole fixed
   * substeps only; never runs past `expiryTick`. Allocation-free.
   */
  step(inputX: number, inputY: number, dt: number): void;
  /**
   * Hidden P early shot (open item #7, decided): ends the swing at the NEXT
   * COMPLETED fixed substep — `step()` sets `expiryTick = substeps` right after the
   * first substep that finishes after this call, so the sampled position is the
   * exact substep-grid state and `expired` / `remainingSeconds` / `timerFraction`
   * behave exactly as if the timer had run out at that tick. No-op once expired.
   */
  requestEarlyFinish(): void;
}

const DEG_TO_RAD = Math.PI / 180;
const TAU = Math.PI * 2;
/** Number of layered sines per axis (PLAN §5: 3 sines per axis). */
const DRIFT_LAYERS = 3;
/** Phase count for both axes: 3 layers × 2 axes. */
const DRIFT_PHASE_COUNT = DRIFT_LAYERS * 2;
/** Float slack when converting timerSeconds to a whole tick count (3.5 × 120 = 420.00000000000006 ⇒ 420). */
const TICK_EPSILON = 1e-9;

/** Creates the crosshair simulation state, resting dead centre with no swing armed. */
export function createCrosshair(): CrosshairState {
  const { inputForce, damping, substepHz, driftStrength, driftFrequency, driftLayers, timerSeconds } = config.swing;
  const { tiltDegPerRadiusPerSec, tiltMaxDeg } = config.crosshair;

  const h = 1 / Math.max(1, substepHz);
  /** exp(−damping · h), precomputed once: the per-substep velocity retention factor. */
  const dampFactor = Math.exp(-damping * h);
  const tiltPerLateralSpeed = tiltDegPerRadiusPerSec * DEG_TO_RAD;
  const tiltMaxRad = tiltMaxDeg * DEG_TO_RAD;

  // Drift layers (per axis): weight[k], and angular advance per substep for layer k.
  const w0 = driftLayers.weights[0];
  const w1 = driftLayers.weights[1];
  const w2 = driftLayers.weights[2];
  const dPhi0 = TAU * driftFrequency * driftLayers.freqMultipliers[0] * h;
  const dPhi1 = TAU * driftFrequency * driftLayers.freqMultipliers[1] * h;
  const dPhi2 = TAU * driftFrequency * driftLayers.freqMultipliers[2] * h;

  /** Whole timer ticks in one swing: the last fixed substep at/before expiry. */
  const swingTicks = Math.max(1, Math.floor(timerSeconds / h + TICK_EPSILON));

  let x = 0;
  let y = 0;
  let vx = 0;
  let vy = 0;
  let accumulator = 0;
  let substeps = 0;
  let expiryTick = Number.POSITIVE_INFINITY;
  /** Hidden P early shot: a finish request waiting for the next completed fixed substep. */
  let earlyFinishRequested = false;

  // Spawn data for the current swing (reused by restart()).
  let spawnX = 0;
  let spawnY = 0;
  const phases = new Float64Array(DRIFT_PHASE_COUNT); // [x0, x1, x2, y0, y1, y2]

  const resetClockAndState = (): void => {
    x = spawnX;
    y = spawnY;
    vx = 0;
    vy = 0;
    accumulator = 0;
    substeps = 0;
    earlyFinishRequested = false; // a restarted swing (blur/refocus) runs its full timer again
  };

  return {
    get x(): number {
      return x;
    },
    get y(): number {
      return y;
    },
    get vx(): number {
      return vx;
    },
    get vy(): number {
      return vy;
    },
    get radius(): number {
      return Math.sqrt(x * x + y * y);
    },
    get tiltRadians(): number {
      // Moving right (vx > 0) leans clockwise, i.e. negative rotation.z.
      const lean = vx * tiltPerLateralSpeed;
      if (lean > tiltMaxRad) return -tiltMaxRad;
      if (lean < -tiltMaxRad) return tiltMaxRad;
      return -lean;
    },

    get substeps(): number {
      return substeps;
    },
    get expiryTick(): number {
      return expiryTick;
    },
    get expired(): boolean {
      return substeps >= expiryTick;
    },
    get timerFraction(): number {
      if (!Number.isFinite(expiryTick) || expiryTick <= 0) return 1;
      const f = 1 - substeps / expiryTick;
      return f < 0 ? 0 : f;
    },
    get remainingSeconds(): number {
      if (!Number.isFinite(expiryTick)) return timerSeconds;
      const remaining = (expiryTick - substeps) * h;
      return remaining > 0 ? remaining : 0;
    },

    startSwing: (x0: number, y0: number, startPhases: Float64Array): void => {
      spawnX = x0;
      spawnY = y0;
      for (let i = 0; i < DRIFT_PHASE_COUNT; i += 1) phases[i] = startPhases[i] ?? 0;
      expiryTick = swingTicks;
      resetClockAndState();
    },

    restart: (): void => {
      resetClockAndState();
    },

    forcePosition: (forcedX: number, forcedY: number): void => {
      x = forcedX;
      y = forcedY;
      vx = 0;
      vy = 0;
    },

    requestEarlyFinish: (): void => {
      if (substeps >= expiryTick) return; // already over: position is frozen
      earlyFinishRequested = true;
    },

    step: (inputX: number, inputY: number, dt: number): void => {
      if (substeps >= expiryTick) return; // swing over: position frozen at the expiry tick
      accumulator += dt;

      while (accumulator >= h && substeps < expiryTick) {
        accumulator -= h;

        // Drift(t): 3 layered sines per axis at t = substeps · h (dPhi·substeps = 2π·f·m·t),
        // with the random phases drawn at swing start.
        const driftX =
          w0 * Math.sin(dPhi0 * substeps + phases[0]!) +
          w1 * Math.sin(dPhi1 * substeps + phases[1]!) +
          w2 * Math.sin(dPhi2 * substeps + phases[2]!);
        const driftY =
          w0 * Math.sin(dPhi0 * substeps + phases[3]!) +
          w1 * Math.sin(dPhi1 * substeps + phases[4]!) +
          w2 * Math.sin(dPhi2 * substeps + phases[5]!);

        const ax = inputX * inputForce + driftStrength * driftX;
        const ay = inputY * inputForce + driftStrength * driftY;

        vx += ax * h;
        vy += ay * h;
        vx *= dampFactor;
        vy *= dampFactor;
        x += vx * h;
        y += vy * h;

        const r2 = x * x + y * y;
        if (r2 > 1) {
          // Rim contact: clamp to the edge ring and drop the outward radial
          // velocity (an inelastic hit, M2-approved). Without this the crosshair
          // can stay pinned at the rim for ~0.5 s while momentum reverses; with
          // it, steering back inward responds immediately and dropping the keys
          // at the rim still camps there (decision #16).
          const invR = 1 / Math.sqrt(r2);
          x *= invR;
          y *= invR;
          const outward = vx * x + vy * y;
          if (outward > 0) {
            vx -= outward * x;
            vy -= outward * y;
          }
        }

        substeps += 1;

        // Hidden P early shot: end the swing on the first COMPLETED substep after
        // the request (never mid-substep). expiryTick becomes this tick, so the
        // outcome position is the substep-grid state and everything downstream
        // (expired, remainingSeconds, timerFraction) behaves as a timer expiry here.
        if (earlyFinishRequested) {
          expiryTick = substeps;
          earlyFinishRequested = false;
          break;
        }
      }
      // Any frame time left once `substeps === expiryTick` is discarded on the
      // next call's early return — the outcome is the state after `expiryTick`.
      if (substeps >= expiryTick) accumulator = 0;
    },
  };
}
