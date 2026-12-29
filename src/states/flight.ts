import { solveLaunch } from '../systems/ballistics';
import type { GameContext, GameState, GestureKind } from './game-state';

/**
 * FLIGHT state (M4, PLAN.md §4 / §6.3; M5: entered at the contact instant) — the ball leaves the tee.
 *
 * enter(): runs at the IMPACT → FLIGHT handoff, i.e. AT CONTACT, `anim.clubSwingMs`
 *   after swing expiry. Solves the launch vector from the classified outcome
 *   (systems/ballistics.ts — draws the two noise uniforms for non-PERFECT
 *   shots, fixed RNG draw order [8], [9], then the angle-scatter uniform [10]
 *   for any flying shot outside the true centre), resets the trail buffer + fade and
 *   arms the ball simulation from the tee centre, passing the trail buffer so
 *   the simulation records the pooled trail points on its fixed substep clock —
 *   so the ball launches at the contact instant, never during IMPACT. Switches
 *   the overlay to its counter view (the label popped at contact and stays up).
 * update(): first advances the M5 club follow-through + fade + ring-flash decay
 *   (`ctx.advanceClubSwing(dt)` — the sweep-in itself ended at contact), then
 *   advances the fixed-substep simulation and damps the counters toward the live
 *   distance and latched apex. The first frame the ball has returned to ground
 *   + radius the state hands off to ROLL. (A 'none' roll class lands already
 *   stopped; ROLL then freezes the trail and moves straight on to RESULT.)
 *
 * Camera (M6): FLIGHT enter arms the session's flight camera —
 *   - default: `ctx.armCameraFollow()` arms the drone chase. The camera HOLDS
 *     the tee framing for `camera.follow.delaySeconds` (0.45 s) and only then
 *     starts the damped chase (see systems/camera.ts), so the contact flash,
 *     the club follow-through and the launch are all watched from the tee;
 *   - the M4.5 arc debug view (only when `camera.arcPreview.enabled` / `?arc=1`)
 *     is armed by `ctx.previewShot(shot)`: one eased re-aim from the fixed tee
 *     position to frame the predicted arc.
 * The two calls are mutually exclusive inside the rig (each is a no-op in the
 * other mode). Because FLIGHT is entered at contact, neither camera moves
 * during SWING / IMPACT (where the close-up club reads). R aborts to READY at
 * any point.
 */
export interface FlightNext {
  roll(): GameState;
  ready(): GameState;
}

export function createFlightState(ctx: GameContext, next: FlightNext): GameState {
  return {
    name: 'FLIGHT',

    enter(): void {
      const outcome = ctx.outcome;
      if (outcome === null || outcome.region === 'miss') {
        throw new Error('[golf-hackers] FLIGHT entered without a flying outcome');
      }

      // Launch solver: noise draws [8] (carry) and [9] (apex) happen here for
      // non-PERFECT shots, then the angle-scatter draw [10] for any shot outside
      // the true centre — the fixed draw order lives in systems/ballistics.ts.
      const shot = solveLaunch(outcome, ctx.crosshair.x, ctx.crosshair.y, ctx.rng);
      ctx.shot = shot;

      // Fresh trail: empty the pool and restore full ribbon opacity, then let the
      // simulation push the tee position + one sample per fixed trail interval.
      ctx.trail.reset();
      ctx.clearTrail();
      ctx.sim.launch(shot, ctx.trail);

      // M6 flight camera. Default: arm the drone chase — tee framing held for
      // camera.follow.delaySeconds, then the damped chase runs through FLIGHT /
      // ROLL / RESULT (driven by cameraRig.update in main.ts). Arc debug view
      // (camera.arcPreview.enabled / ?arc=1): previewShot arms the M4.5 eased
      // re-aim instead. The rig no-ops whichever call does not own the session.
      ctx.armCameraFollow();
      ctx.previewShot(shot);

      ctx.ui.resetCounters();
      ctx.ui.setState('flight');
    },

    exit(): void {},

    update(dt: number): GameState | null {
      // M5: the club's follow-through + fade and the ring-flash decay continue into early FLIGHT.
      ctx.advanceClubSwing(dt);
      const sim = ctx.sim;
      sim.step(dt);
      ctx.ui.updateCounters(sim.distanceM, sim.apexM, dt);
      // Landed = returned to ground + radius (exact crossing inside a substep).
      return sim.landed ? next.roll() : null;
    },

    onGesture(kind: GestureKind, code: string): GameState | null {
      return kind === 'key' && code === 'KeyR' ? next.ready() : null; // abort → READY
    },

    onResume(): void {
      // Pause froze the simulation; it simply continues from where it stopped.
    },
  };
}
