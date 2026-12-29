import { config } from '../config';
import type { GameContext, GameState, GestureKind } from './game-state';

/**
 * RESULT state (M4; M7 any-input skip) - the final label + numbers hold, then
 * home: FLY-BACK for a flying shot, straight to READY for a whiff (MISS).
 *
 * Reached from ROLL (ball stopped, trail fading out over
 * `anim.trail.fadeSeconds`) or straight from IMPACT on a MISS (whiff: the club
 * passed over the teed ball, no flash, no launch; counters read 0, label MISS).
 * The shot label popped at the contact instant and persists; the counters stay
 * visible and keep damping so they settle on the frozen final numbers (apex
 * never animates back down). M5: `update` keeps advancing the club's
 * follow-through + fade (`advanceClubSwing`) - for a MISS the whiff pass-over
 * finishes here; for flying shots it is a no-op once the fade ended in FLIGHT.
 * M6: the flight camera keeps running through RESULT - the drone chase settles
 * behind/above the resting ball (or the arc debug view holds its framing).
 *
 * M7 exit rules (PLAN §4 + §10 M7 + the Phase 1 pre-M7 ruling):
 *   - NATURAL EXPIRY: after `anim.resultHoldSeconds` (2.2 s) the hold ends.
 *   - SKIP: any FRESH keydown or primary pointerdown cuts the hold short and
 *     exits at once. "Fresh" = the gesture the state machine receives through
 *     systems/gesture-guard.ts: auto-repeat of a held key never arrives here,
 *     and the gesture is delivered to RESULT only - it can never also start the
 *     next swing from READY (one gesture, one delivery). A pointerdown that
 *     skips still latches in input.ts as the active drag pointer, but latching
 *     only steers; nothing queues a start.
 *   - WHERE IT GOES: a flying shot still plays the animated FLY-BACK (the
 *     drone's eased return home is short and part of the experience - the skip
 *     only shortens the RESULT hold). A MISS never left the tee, so there is
 *     nothing to fly back from: on skip OR natural expiry it goes straight from
 *     RESULT to READY - no empty 1.5 s FLY-BACK wait (Phase 1 ruling).
 *   - R (hidden dev/testing abort): a fresh R keydown is still the instant
 *     abort to READY from RESULT (cuts straight to the tee framing, skipping
 *     FLY-BACK even for a flying shot).
 * Blur/hide pauses the loop; on resume the remaining hold time simply continues.
 */
export interface ResultNext {
  flyBack(): GameState;
  ready(): GameState;
}

export function createResultState(ctx: GameContext, next: ResultNext): GameState {
  let holdRemaining = 0;
  /** True when the shot was a whiff (MISS): never left the tee, so no FLY-BACK. */
  let whiff = false;

  /** Where the hold ends: flying shots fly home, whiffs go straight to READY. */
  const exitState = (): GameState => (whiff ? next.ready() : next.flyBack());

  return {
    name: 'RESULT',

    enter(): void {
      ctx.ui.setState('result');
      holdRemaining = Math.max(0, config.anim.resultHoldSeconds);
      whiff = ctx.outcome !== null && ctx.outcome.region === 'miss';
    },

    exit(): void {},

    update(dt: number): GameState | null {
      // M5: the whiff club pass-over (MISS goes IMPACT → RESULT) keeps its follow-through + fade
      // running here; for flying shots this is a no-op once the fade finished in FLIGHT.
      ctx.advanceClubSwing(dt);
      // Continue damping toward the frozen targets (sim is idle for MISS → zeros).
      ctx.ui.updateCounters(ctx.sim.distanceM, ctx.sim.apexM, dt);
      holdRemaining -= dt > 0 ? dt : 0;
      return holdRemaining <= 0 ? exitState() : null;
    },

    onGesture(kind: GestureKind, code: string): GameState | null {
      // Hidden R abort: straight to READY (instant cut home), even for a flying shot.
      if (kind === 'key' && code === 'KeyR') return next.ready();
      // M7: any other fresh keydown / primary pointerdown skips the rest of the hold.
      return exitState();
    },

    onResume(): void {
      // Hold resumes its remaining time.
    },
  };
}
