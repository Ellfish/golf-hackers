import { config } from '../config';
import type { GameContext, GameState, GestureKind } from './game-state';

/**
 * RESULT state (M4, PLAN.md §4) — the final label + numbers hold, then READY.
 *
 * Reached from ROLL (ball stopped, trail fading out over
 * `anim.trail.fadeSeconds`) or straight from IMPACT on a MISS (whiff: the club
 * passed over the teed ball, no flash, no launch; counters read 0, label MISS).
 * The shot label popped at the contact instant and persists; the counters stay
 * visible and keep damping so they settle on the frozen final numbers (apex
 * never animates back down). M5: `update` keeps advancing the club's
 * follow-through + fade (`advanceClubSwing`) — for a MISS the whiff pass-over
 * finishes here; for flying shots it is a no-op once the fade ended in FLIGHT.
 *
 * M4 hold is AUTO-EXPIRE ONLY: after `anim.resultHoldSeconds` the state returns
 * to READY (instant ball re-tee, counter/label reset; M4.5 interim: the camera
 * holds the arc-preview framing through RESULT and READY cuts it back to the tee).
 * "Any input skips" + the release/blackout guard that keeps one keypress from
 * both skipping and starting the next swing is M7 — deliberately not here.
 * R (hidden) still aborts straight to READY. Blur/hide pauses; on resume the
 * remaining hold time simply continues.
 */
export interface ResultNext {
  ready(): GameState;
}

export function createResultState(ctx: GameContext, next: ResultNext): GameState {
  let holdRemaining = 0;

  return {
    name: 'RESULT',

    enter(): void {
      ctx.ui.setState('result');
      holdRemaining = config.anim.resultHoldSeconds;
    },

    exit(): void {},

    update(dt: number): GameState | null {
      // M5: the whiff club pass-over (MISS goes IMPACT → RESULT) keeps its follow-through + fade
      // running here; for flying shots this is a no-op once the fade finished in FLIGHT.
      ctx.advanceClubSwing(dt);
      // Continue damping toward the frozen targets (sim is idle for MISS → zeros).
      ctx.ui.updateCounters(ctx.sim.distanceM, ctx.sim.apexM, dt);
      holdRemaining -= dt;
      return holdRemaining <= 0 ? next.ready() : null;
    },

    onGesture(kind: GestureKind, code: string): GameState | null {
      // Only the hidden R abort; other input is ignored (any-input skip is M7).
      return kind === 'key' && code === 'KeyR' ? next.ready() : null;
    },

    onResume(): void {
      // Hold resumes its remaining time.
    },
  };
}
