import type { GameContext, GameState } from './game-state';

/**
 * READY state (M3 + M4, PLAN.md §4) — ball teed and a device-adaptive prompt
 * ("press any key to swing" / "tap to swing", see systems/ui.ts).
 *
 * M4 reset (instant, camera stays static): the ball is re-teed at the origin,
 * the blob shadow is restored, the flight/roll simulation returns to idle, the
 * trail is emptied, the distance + apex counters are zeroed and hidden, the shot
 * label is hidden, the target rings (edge ring + good-zone halo; the sweet-spot
 * ring was removed in M4.5) re-appear around the teed ball and the impact marker
 * stays hidden until a swing starts (M2/M3/M4.5 look). M5: READY also clears the
 * impact effects (`resetImpactFx`: hides the club, cancels any ring flash and
 * restores the rings' normal colours, so an R abort mid-IMPACT or a cut from
 * mid-flash lands clean). The last outcome stays
 * in `ctx.outcome` for the debug overlay (M3 behaviour). M4.5 interim: READY also
 * cuts the camera straight back to the tee framing (`ctx.cutCameraToTee()`),
 * undoing the FLIGHT arc-preview re-aim (M6 replaces this with an animated return).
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
      ctx.ui.resetCounters();
      ctx.setAimRigVisible(true); // rings re-appear at READY
      ctx.setMarkerVisible(false); // the impact marker only shows while the timer runs
      ctx.resetImpactFx(); // M5: hide the club, clear any ring flash (R abort mid-IMPACT / mid-flash)
      ctx.sim.resetIdle();
      ctx.shot = null;
      ctx.resetBall();
      ctx.clearTrail();
      // M4.5 INTERIM arc preview (M6's drone follow supersedes): arc → tee is an
      // INSTANT CUT here (matching the instant re-tee/reset), not an animated return.
      ctx.cutCameraToTee();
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
