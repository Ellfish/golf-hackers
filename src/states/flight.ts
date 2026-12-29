import { solveLaunch } from '../systems/ballistics';
import type { GameContext, GameState, GestureKind } from './game-state';

/**
 * FLIGHT state (M4, PLAN.md §4 / §6.3) — the ball leaves the tee.
 *
 * enter(): solves the launch vector from the classified outcome
 *   (systems/ballistics.ts — draws the two noise uniforms for non-PERFECT
 *   shots, fixed RNG draw order [8], [9]), resets the trail buffer + fade and
 *   arms the ball simulation from the tee centre, passing the trail buffer so
 *   the simulation records the pooled trail points on its fixed substep clock.
 *   Switches the overlay to its counter view (the label stays up).
 * update(): advances the fixed-substep simulation and damps the counters
 *   toward the live distance and latched apex. The first frame the ball has
 *   returned to ground + radius the state hands off to ROLL. (A 'none' roll
 *   class lands already stopped; ROLL then freezes the trail and moves straight
 *   on to RESULT.)
 *
 * Camera: M4 kept it static (the trail, blob shadow and counters carried the
 * flight); M4.5 INTERIM adds `ctx.previewShot(shot)` here — one eased re-aim
 * from the fixed tee position to frame the predicted arc, static for the rest of
 * the shot. M6's drone follow supersedes it. R aborts to READY at any point.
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
      // non-PERFECT shots — the fixed draw order lives in systems/ballistics.ts.
      const shot = solveLaunch(outcome, ctx.crosshair.x, ctx.rng);
      ctx.shot = shot;

      // Fresh trail: empty the pool and restore full ribbon opacity, then let the
      // simulation push the tee position + one sample per fixed trail interval.
      ctx.trail.reset();
      ctx.clearTrail();
      ctx.sim.launch(shot, ctx.trail);

      // M4.5 INTERIM arc preview (M6's drone follow supersedes): re-aim the camera
      // once at the predicted arc so the whole ribbon reads in frame. No-op for
      // MISS (never reaches FLIGHT) / disabled; the eased transition runs on the
      // render loop in main.ts (cameraRig.update).
      ctx.previewShot(shot);

      ctx.ui.resetCounters();
      ctx.ui.setState('flight');
    },

    exit(): void {},

    update(dt: number): GameState | null {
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
