import type { GameContext, GameState } from './game-state';

/**
 * READY state (M3, PLAN.md §4) — ball teed and a device-adaptive prompt
 * ("press any key to swing" / "tap to swing", see systems/ui.ts).
 *
 * Any fresh keydown (arrows and WASD included — open item #12; browser-reserved
 * keys can't be intercepted and are accepted) or primary pointerdown starts a
 * swing. R is just another any-key start here; it only means "abort" once a
 * swing has started. Key auto-repeat never starts a swing (main.ts filters
 * `event.repeat`), so a key still held from the previous swing — or a held R
 * after an abort — cannot roll straight into the next swing.
 *
 * The start gesture is NOT consumed: systems/input.ts keeps tracking held keys
 * from boot (open item #11 — a key already held applies force on the first
 * substep of the new swing) and still latches the starting pointerdown as the
 * active drag pointer (so a tap that starts the swing can carry straight on
 * into a drag to steer — start + steer in one gesture).
 */
export function createReadyState(ctx: GameContext, getSwingState: () => GameState): GameState {
  return {
    name: 'READY',

    enter(): void {
      ctx.ui.setState('ready');
      ctx.ui.hideOutcome();
      ctx.ui.setSteering(0, 0);
      ctx.setReticleVisible(false);
    },

    exit(): void {},

    update(): GameState | null {
      return null; // READY waits for a gesture
    },

    onGesture(): GameState | null {
      return getSwingState(); // any key or primary pointer starts SWING
    },

    onResume(): void {
      // Nothing in flight: READY just stays READY.
    },
  };
}
