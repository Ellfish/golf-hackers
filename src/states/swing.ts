import { config } from '../config';
import { classifyOutcome, type Outcome } from '../systems/impact-model';
import type { GameContext, GameState, GestureKind } from './game-state';

/**
 * SWING state (M3, PLAN.md §4–§5) — two phases inside one state:
 *
 *   'swing'  timer draining; crosshair spawned at a random point in the start
 *            annulus, drifting under layered-sine noise, herded by input.
 *            No early lock-in (open item #7): the timer always runs out.
 *   'hold'   the timer expired, the sampled position was classified, and the
 *            big labelled outcome is on screen for `anim.outcomeHoldSeconds`.
 *            Then the state returns READY.
 *
 * --- R abort ---------------------------------------------------------------
 * A fresh R keydown at ANY point after the swing started — during the timer or
 * during the outcome hold — aborts straight back to READY. Every other gesture
 * is ignored while swinging. main.ts filters auto-repeat, so holding R aborts
 * once and does not roll into a new swing from READY; and the R keydown that
 * aborts is handled as an abort only (it never also counts as a READY start).
 *
 * --- Skip vs restart double-trigger (design trap) --------------------------
 * The outcome hold is AUTO-EXPIRE ONLY: no key or tap shortens it. That makes
 * the double-trigger impossible by construction — there is no "skip" gesture
 * that could be re-read as "start the next swing". Once the hold elapses the
 * state returns READY, and only a NEW fresh keydown / pointerdown starts the
 * next swing (auto-repeat keydowns are filtered in main.ts). M4/M7 introduce a
 * real RESULT screen where "any input skips"; that skip will need a
 * release-before-start (or blackout) guard, noted in the PLAN.
 *
 * --- Blur / hide (open item #14) -------------------------------------------
 * main.ts pauses updates while the tab is hidden or the window is blurred and
 * calls `onResume()` on refocus. Mid-timer we restart THIS swing: same random
 * start and same drift phases, zero velocity, full timer (`crosshair.restart`).
 * During the outcome hold we simply resume the remaining hold time.
 */
export interface SwingState extends GameState {
  readonly name: 'SWING';
  /** True while the timer is running (steering active); false during the outcome hold. */
  isSteering(): boolean;
}

/** Drift phases drawn per swing: 3 layers × 2 axes (must match systems/crosshair.ts). */
const DRIFT_PHASE_COUNT = 6;
const TAU = Math.PI * 2;

/** "carry 52% · apex 82%" — the would-be numbers line under the shot label (M4 turns these into real flight). */
function describeOutcome(outcome: Outcome): string {
  return `carry ${Math.round(outcome.carryPct)}% · apex ${Math.round(outcome.apexPct)}%`;
}

export function createSwingState(ctx: GameContext, ready: GameState): SwingState {
  // Reused across swings: allocated once at boot, rewritten on every start.
  const phases = new Float64Array(DRIFT_PHASE_COUNT);
  let phase: 'swing' | 'hold' = 'swing';
  let holdRemaining = 0;

  /**
   * Draws a fresh random start (uniform angle, radius in the configured
   * annulus) and six drift phases from the session RNG stream. Draw order is
   * FIXED and documented — changing it changes every `?seed=` reproduction:
   *   [0] start angle, [1] start radius, [2..7] drift phases x0,x1,x2,y0,y1,y2.
   */
  const spawn = (): void => {
    const { startRadiusMinPct, startRadiusMaxPct } = config.swing;
    const angle = ctx.rng() * TAU;
    const minR = startRadiusMinPct / 100;
    const radius = minR + ctx.rng() * (startRadiusMaxPct / 100 - minR);
    for (let i = 0; i < DRIFT_PHASE_COUNT; i += 1) phases[i] = ctx.rng() * TAU;

    ctx.startX = Math.cos(angle) * radius;
    ctx.startY = Math.sin(angle) * radius;
    ctx.crosshair.startSwing(ctx.startX, ctx.startY, phases);
  };

  /** Timer expiry: sample, classify, show the label, enter the hold phase. */
  const finishSwing = (): void => {
    // Timeout sampling (open item #10): crosshair.step() only runs whole fixed
    // substeps and stops dead on the last substep at/before timer expiry, so
    // (x, y) is already the expiry-tick position regardless of frame pacing.
    // ?zone= / config.debug.forceZone replaces it with a fixture point.
    if (ctx.forcedZone !== null) {
      ctx.crosshair.forcePosition(ctx.forcedZone.x, ctx.forcedZone.y);
    }

    const outcome = classifyOutcome(ctx.crosshair.x, ctx.crosshair.y);
    ctx.outcome = outcome;

    ctx.ui.setSteering(0, 0);
    ctx.ui.setState('hold');
    ctx.ui.showOutcome(outcome.label, config.ui.labelColors[outcome.label], describeOutcome(outcome));

    phase = 'hold';
    holdRemaining = config.anim.outcomeHoldSeconds;
  };

  return {
    name: 'SWING',

    isSteering: (): boolean => phase === 'swing',

    enter(): void {
      phase = 'swing';
      holdRemaining = 0;
      ctx.outcome = null;

      // New swing starts at rest: clear leftover drag force, but keep any active
      // pointer (the tap that started a touch swing) so it can steer straight away.
      ctx.input.resetDrag();
      spawn();

      ctx.setReticleVisible(true);
      ctx.ui.hideOutcome();
      ctx.ui.setState('swing');
      ctx.ui.updateTimerBar(1, false);
    },

    exit(): void {
      ctx.ui.setSteering(0, 0);
    },

    update(dt: number): GameState | null {
      if (phase === 'swing') {
        // M2 steering + crosshair dynamics, now only inside SWING.
        ctx.input.sample(ctx.steer, dt);
        ctx.crosshair.step(ctx.steer.x, ctx.steer.y, dt);
        if (ctx.crosshair.expired) finishSwing();
        return null;
      }

      // Outcome hold — auto-expire only (see module comment: skip/restart trap).
      holdRemaining -= dt;
      return holdRemaining <= 0 ? ready : null;
    },

    onGesture(kind: GestureKind, code: string): GameState | null {
      if (kind === 'key' && code === 'KeyR') return ready; // abort (timer or hold) → READY
      return null; // every other gesture is ignored once the swing has started
    },

    onResume(): void {
      if (phase !== 'swing') return; // hold resumes where it paused
      // Open item #14: restart the interrupted swing — same start, same drift, full timer.
      ctx.crosshair.restart();
      ctx.ui.updateTimerBar(1, false);
    },
  };
}
