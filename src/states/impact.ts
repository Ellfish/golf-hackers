import { config } from '../config';
import type { Outcome } from '../systems/impact-model';
import type { GameContext, GameState, GestureKind } from './game-state';

/**
 * IMPACT state (M5, PLAN.md §4 / §8 / §10) — the strike moment, between SWING
 * expiry and the ball leaving the tee.
 *
 *   SWING expiry (timer out or hidden P early shot)
 *     → IMPACT (lasts `anim.clubSwingMs`, default 220 ms)
 *         → contact: flying outcomes → FLIGHT (ball launches here)
 *                    MISS (whiff)    → RESULT  (no launch, ball stays teed)
 *
 * What happens when
 *   enter()  (at expiry, SWING.finishSwing has just classified the outcome and
 *            sampled the crosshair position):
 *     - the overlay switches to its 'impact' state (timer bar + steering gone;
 *       the marker was hidden at expiry, the target rings stay up);
 *     - the club sweep is armed toward the sampled final crosshair position
 *       `(crosshair.x, crosshair.y)` — the marker's final position — so the
 *       club's face centre will arrive exactly there (view/club.ts).
 *   update(dt) while sweeping:
 *     - `elapsed` accumulates frame time; each frame advances the club by
 *       min(dt, time left to contact), so the sweep timeline reaches contact
 *       EXACTLY at `anim.clubSwingMs` regardless of frame pacing (the view pose
 *       on the contact frame is the exact contact pose, not an overshoot);
 *     - until `elapsed >= clubSwingMs` nothing else happens: the ball is still
 *       on the tee (sim idle, counters hidden), the label is still hidden, the
 *       rings are still their normal white, the camera stays on the tee framing.
 *   update(dt) at contact (the first frame with `elapsed >= clubSwingMs`):
 *     - flying shots: `flashRings(labelColour)` paints the target rings in the
 *       outcome colour at strength 1 (decays over `anim.impactFlashMs` as
 *       FLIGHT advances the sweep), the shot label pops (`showOutcome` — the
 *       CSS pop uses `anim.labelPopMs`), and the state hands off to FLIGHT,
 *       whose enter() runs the launch solver + `sim.launch` AT THIS INSTANT
 *       (ball launches at contact) and arms the flight camera — the M6 drone
 *       follow (which holds the tee framing for `camera.follow.delaySeconds`
 *       first) or, in the arc debug view, the M4.5 eased re-aim (so the camera
 *       only moves once FLIGHT begins, never during IMPACT);
 *     - MISS (whiff): no flash, no launch — the rings are hidden and the state
 *       goes straight to RESULT with the MISS label popping at the pass-over
 *       instant (the club's own follow-through + fade keep running in RESULT
 *       via `advanceClubSwing`).
 *
 * The club's follow-through and its post-contact fade (~150–250 ms) continue
 * into early FLIGHT (or RESULT for a whiff) because FLIGHT / ROLL / RESULT call
 * `ctx.advanceClubSwing(dt)` every frame.
 *
 * R (hidden) aborts IMPACT straight to READY at any point; READY clears the
 * impact effects (`resetImpactFx`) and re-arms the rings. Blur/hide pauses the
 * whole loop (main.ts); on resume the sweep simply continues where it stopped.
 */
export interface ImpactState extends GameState {
  readonly name: 'IMPACT';
}

export interface ImpactNext {
  flight(): GameState;
  result(): GameState;
  ready(): GameState;
}

export function createImpactState(ctx: GameContext, next: ImpactNext): ImpactState {
  /** Sweep-in duration = anim.clubSwingMs, seconds. */
  const swingSeconds = Math.max(0, config.anim.clubSwingMs) / 1000;

  /** Seconds since expiry; contact once it reaches `swingSeconds`. */
  let elapsed = 0;
  /** True once contact has been applied (the state transitions on that same update). */
  let contacted = false;
  /** Outcome classified at expiry (captured on enter for a null-safe update). */
  let liveOutcome: Outcome | null = null;

  return {
    name: 'IMPACT',

    enter(): void {
      const outcome = ctx.outcome;
      if (outcome === null) {
        throw new Error('[golf-hackers] IMPACT entered without a classified outcome');
      }
      liveOutcome = outcome;
      elapsed = 0;
      contacted = false;

      ctx.ui.setState('impact');
      // Arm the club sweep toward the marker's final position (the sampled crosshair
      // position, already frozen by SWING and forcedZone if ?zone= is active).
      ctx.startClubSwing(ctx.crosshair.x, ctx.crosshair.y);
    },

    exit(): void {
      ctx.ui.setSteering(0, 0);
    },

    update(dt: number): GameState | null {
      if (contacted) return null;
      const outcome = liveOutcome;
      if (outcome === null) return null;

      const frame = dt > 0 ? dt : 0;
      // Advance the club only up to the contact instant: on the contact frame the
      // sweep timeline lands exactly on anim.clubSwingMs (the exact contact pose).
      const untilContact = swingSeconds - elapsed;
      const step = frame < untilContact ? frame : untilContact > 0 ? untilContact : 0;
      if (step > 0) ctx.advanceClubSwing(step);
      elapsed += frame;
      if (elapsed < swingSeconds) return null;

      // --- Contact instant ---------------------------------------------------
      contacted = true;
      // Session total: one shot taken per completed swing-to-contact (whiffs
      // included); R aborts before contact never count, and the total only resets
      // on a full page refresh.
      ctx.ui.recordShot();
      const color = config.ui.labelColors[outcome.label];
      if (outcome.region === 'miss') {
        // Whiff: the club passes over the ball, nothing is struck — no flash, no launch.
        ctx.setAimRigVisible(false);
        ctx.ui.showOutcome(outcome.label, color);
        return next.result();
      }

      // Struck: rings flash the outcome colour, the label pops, FLIGHT launches the ball now.
      ctx.flashRings(color);
      ctx.ui.showOutcome(outcome.label, color);
      return next.flight();
    },

    onGesture(kind: GestureKind, code: string): GameState | null {
      // Only the hidden R abort; every other key/pointer is ignored during the sweep.
      return kind === 'key' && code === 'KeyR' ? next.ready() : null;
    },

    onResume(): void {
      // Pause froze the sweep clock; it simply continues from where it stopped.
    },
  };
}
