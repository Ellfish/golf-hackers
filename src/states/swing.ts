import { config } from '../config';
import { classifyOutcome } from '../systems/impact-model';
import type { GameContext, GameState, GestureKind } from './game-state';

/**
 * SWING state (M3 minigame, M4 hands off to the flight) — PLAN.md §4–§5.
 *
 * The crosshair spawns at a random point in the start annulus, drifts under
 * layered-sine noise and is herded by input for `swing.timerSeconds`; there is
 * no early lock-in (open item #7) — the timer always runs out. On expiry the
 * crosshair position is classified (systems/impact-model.ts), the colour-coded
 * shot label pops and the aim rig (rings + impact marker) hides. Then:
 *   - any flying outcome → FLIGHT (M4: launch solver → ball flight → trail);
 *   - MISS (whiff)       → RESULT directly: no flight at all, the ball stays on
 *     the tee, counters read 0 (open item #15; the whiff animation is M5).
 * The label persists through FLIGHT / ROLL / RESULT (hidden again at READY).
 *
 * M3's in-state outcome hold (`anim.outcomeHoldSeconds`) is gone: the hold is
 * now the real FLIGHT → ROLL → RESULT sequence, ending with the auto-expiring
 * `anim.resultHoldSeconds` hold in states/result.ts. Any-input skip is M7.
 *
 * --- R abort ---------------------------------------------------------------
 * A fresh R keydown at ANY point in SWING aborts straight back to READY. main.ts
 * filters auto-repeat, so holding R aborts once and does not roll into a new
 * swing from READY; and the R keydown that aborts never also counts as a READY
 * start.
 *
 * --- Hidden P early shot (open item #7, decided; PLAN §4) --------------------
 * A fresh P keydown (KeyP, hardcoded like R) during the timer takes the shot
 * immediately at the current crosshair position: `crosshair.requestEarlyFinish()`
 * ends the swing on the NEXT COMPLETED fixed substep (substep-grid sampling, never
 * mid-substep — see systems/crosshair.ts) and the very same `finishSwing()` path
 * as timer expiry runs: sample → classify → label → FLIGHT (or straight to RESULT
 * for MISS) → ROLL → RESULT. P is desktop-only (no mobile/touch equivalent) and,
 * like R, is NEVER shown in any UI — no prompt, hint, tooltip, aria label or
 * debug readout mentions it; it is documented in source comments and PLAN only.
 * Because READY treats every fresh key as "start" (open item #12), P in READY is
 * just an any-key start, so P, P is a quick full shot. Every OTHER gesture once
 * the swing has started is ignored (only R aborts; P is handled here, and P is
 * ignored in FLIGHT / ROLL / RESULT).
 *
 * --- Blur / hide (open item #14) -------------------------------------------
 * main.ts pauses updates while the tab is hidden or the window is blurred and
 * calls `onResume()` on refocus, which restarts THIS swing: same random start
 * and same drift phases, zero velocity, full timer (`crosshair.restart`).
 */
export interface SwingState extends GameState {
  readonly name: 'SWING';
}

export interface SwingNext {
  ready(): GameState;
  flight(): GameState;
  result(): GameState;
}

/** Drift phases drawn per swing: 3 layers × 2 axes (must match systems/crosshair.ts). */
const DRIFT_PHASE_COUNT = 6;
const TAU = Math.PI * 2;

export function createSwingState(ctx: GameContext, next: SwingNext): SwingState {
  // Reused across swings: allocated once at boot, rewritten on every start.
  const phases = new Float64Array(DRIFT_PHASE_COUNT);

  /**
   * Draws a fresh random start (uniform angle, radius in the configured
   * annulus) and six drift phases from the session RNG stream. Draw order is
   * FIXED and documented — changing it changes every `?seed=` reproduction:
   *   [0] start angle, [1] start radius, [2..7] drift phases x0,x1,x2,y0,y1,y2.
   * The launch noise draws ([8], [9] — systems/ballistics.ts) happen later, at
   * swing expiry, and only for flying non-PERFECT shots.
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

  /** Timer expiry: sample, classify, show the label, hide the aim rig, hand off. */
  const finishSwing = (): GameState => {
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
    // The label pops here and stays through FLIGHT / ROLL / RESULT (hidden at READY).
    ctx.ui.showOutcome(outcome.label, config.ui.labelColors[outcome.label]);
    // Timer bar + rings + impact marker all disappear the moment the timer dies
    // (they stay hidden through FLIGHT / ROLL / RESULT and the rings re-appear at READY).
    ctx.setAimRigVisible(false);

    // Open item #15: MISS is a whiff — no flight, ball stays on the tee, counters 0.
    return outcome.region === 'miss' ? next.result() : next.flight();
  };

  return {
    name: 'SWING',

    enter(): void {
      ctx.outcome = null;
      ctx.shot = null;

      // New swing starts at rest: clear leftover drag force, but keep any active
      // pointer (the tap that started a touch swing) so it can steer straight away.
      ctx.input.resetDrag();
      spawn();

      ctx.setAimRigVisible(true);
      ctx.setMarkerVisible(true);
      ctx.ui.hideOutcome();
      ctx.ui.setState('swing');
      ctx.ui.updateTimerBar(1, false);
    },

    exit(): void {
      ctx.ui.setSteering(0, 0);
    },

    update(dt: number): GameState | null {
      // M2 steering + crosshair dynamics, now only inside SWING.
      ctx.input.sample(ctx.steer, dt);
      ctx.crosshair.step(ctx.steer.x, ctx.steer.y, dt);
      if (ctx.crosshair.expired) return finishSwing();
      return null;
    },

    onGesture(kind: GestureKind, code: string): GameState | null {
      if (kind === 'key' && code === 'KeyR') return next.ready(); // abort → READY
      if (kind === 'key' && code === 'KeyP') {
        // Hidden P early shot (open item #7, decided; PLAN §4): arm a finish at the next
        // completed fixed substep. Stay in SWING; update()'s crosshair.step() flips
        // `expired` on that substep and the common finishSwing() path runs next frame.
        // Desktop-only, never shown in any UI, documented here + PLAN only. Auto-repeat
        // is filtered in main.ts.
        ctx.crosshair.requestEarlyFinish();
        return null;
      }
      return null; // every other gesture is ignored once the swing has started
    },

    onResume(): void {
      // Open item #14: restart the interrupted swing — same start, same drift, full timer.
      ctx.crosshair.restart();
      ctx.ui.updateTimerBar(1, false);
    },
  };
}
