import type { GameContext, GameState, GestureKind } from './game-state';

/**
 * ROLL state (M4, PLAN.md §4 / §6.3) — the ball rolls out on the turf.
 *
 * The FLIGHT simulation continues under the same fixed substeps (and keeps
 * writing trail samples on its fixed trail clock), now with ground friction
 * (landing horizontal velocity decelerated at clubs[].rollFriction ×
 * outcomes.rollFrictionScale[rollClass]). Each frame the ball is spun about the
 * axis perpendicular to its ground velocity (cheap rolling cue) and the
 * counters keep counting. When the ball stops:
 *   - `freezeTrail()` starts the trail's post-stop fade-out over
 *     `anim.trail.fadeSeconds`;
 *   - the counters keep their final (frozen) targets and the state hands off to
 *     RESULT.
 * A 'none' roll class (chunk) is already stopped when FLIGHT lands: the first
 * ROLL frame freezes the trail and moves on to RESULT. M5: `update` also keeps
 * the club's follow-through/fade clock running (`advanceClubSwing`, a no-op
 * once the club has faded).
 *
 * R aborts to READY at any point.
 */
export interface RollNext {
  result(): GameState;
  ready(): GameState;
}

export function createRollState(ctx: GameContext, next: RollNext): GameState {
  return {
    name: 'ROLL',

    enter(): void {
      ctx.ui.setState('roll');
    },

    exit(): void {},

    update(dt: number): GameState | null {
      // M5: keep advancing the club follow-through/fade in case a very short flight outlives it.
      ctx.advanceClubSwing(dt);
      const sim = ctx.sim;
      if (sim.phase === 'roll') {
        // Spin for this frame's travel, then advance the fixed-substep roll.
        ctx.spinBall(dt, sim.vx, sim.vz);
        sim.step(dt);
      }
      ctx.ui.updateCounters(sim.distanceM, sim.apexM, dt);
      if (sim.phase === 'stopped') {
        // Ball stopped: trail begins its fade-out; distance + apex are frozen.
        ctx.freezeTrail();
        return next.result();
      }
      return null;
    },

    onGesture(kind: GestureKind, code: string): GameState | null {
      return kind === 'key' && code === 'KeyR' ? next.ready() : null; // abort → READY
    },

    onResume(): void {
      // Pause froze the simulation; it simply continues from where it stopped.
    },
  };
}
