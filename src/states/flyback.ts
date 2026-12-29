import { config } from '../config';
import type { GameContext, GameState, GestureKind } from './game-state';

/**
 * FLY-BACK state (M6, PLAN.md §4 / §7 / §14 decision #4; M7 skip rules) - the
 * drone flies home.
 *
 * Reached when a FLYING shot's RESULT hold ends - by natural expiry or by the
 * M7 any-input skip (RESULT → FLY-BACK → READY). A MISS (whiff) never enters
 * FLY-BACK: it never left the tee, so RESULT hands straight to READY (Phase 1
 * ruling, PLAN §10 M7). The arc debug view also passes through for one frame
 * (no animated return - READY's instant cut is the M4.5 handoff).
 *
 *   enter():
 *     - `ctx.startCameraFlyBack()` starts the eased return (systems/camera.ts):
 *       camera position, lookAt, FOV and fog (near/far) ease from wherever RESULT
 *       left them back to the exact tee framing / tee fog over
 *       `camera.flyBack.seconds` (1.5 s), inOutCubic, landing bit-exactly. It
 *       returns false in the arc debug view (`camera.arcPreview.enabled` /
 *       `?arc=1`), where there is no fly-back animation - the state then hands
 *       straight to READY, whose `cutCameraToTee()` is the M4.5 instant cut.
 *     - the UI resets: the counters zero and hide and the overlay enters its
 *       'flyback' state (no prompt, no counters, no steering). M7 polish: the
 *       shot label is NOT yanked away here - it stays up and fades out over the
 *       first ~0.3 s of the flight home via the CSS rule for
 *       `#ui-layer[data-state="flyback"] .shot-label.is-visible`; READY's
 *       `hideOutcome()` removes it for good. The READY prompt waits for READY -
 *       input is ignored during the flight home.
 *
 *   update(dt):
 *     - while the drone flies home the resting ball sits downrange (the camera
 *       flees back toward the tee still looking downrange), shrinking to its
 *       minimum apparent size and eventually dropping out of the top of the
 *       frame. The first frame the ball + its blob disc are fully out of frame
 *       (`ctx.isBallInFrame()` false), the ball is re-teed at the origin
 *       (sim.resetIdle + resetBall + clearTrail, shot cleared) — BEFORE the tee
 *       comes into view, so the tee framing settles on a ball already sitting
 *       on the tee rather than popping one in at READY. (MISS never moves off
 *       the tee, so it is never "out of frame" and is re-teed at READY instead.)
 *     - after `camera.flyBack.seconds` elapsed, hands off to READY.
 *
 *   onGesture(): only the hidden R abort acts - READY's `cutCameraToTee()` snaps
 *   the camera + fog straight home and resets everything cleanly. Every other
 *   key / pointer is ignored: the M7 any-input skip belongs to RESULT (it cuts
 *   the hold short and lands here); once the drone is flying home, gestures do
 *   nothing, so a key held from the skip cannot cut the fly-back short or start
 *   the next swing.
 *
 * Blur/hide pauses the whole loop (main.ts): neither this state's `elapsed`
 * clock nor the camera rig's fly-back clock is advanced while paused, so the
 * eased return freezes exactly where it was and resumes on the same curve.
 * `onResume` deliberately does nothing to the clock.
 */
export interface FlyBackNext {
  ready(): GameState;
}

export function createFlyBackState(ctx: GameContext, next: FlyBackNext): GameState {
  const seconds = Math.max(0, config.camera.flyBack.seconds);
  let elapsed = 0;
  /** True in the arc debug view: no animated fly-back, hand straight to READY (M4.5 cut). */
  let instantCut = false;
  /** True once the resting ball has been re-teed out of frame (or there was nothing to re-tee). */
  let reTeed = false;

  return {
    name: 'FLY-BACK',

    enter(): void {
      elapsed = 0;
      reTeed = false;
      instantCut = !ctx.startCameraFlyBack();
      // UI reset (PLAN §4): counters zero/hide and the overlay enters 'flyback'; the
      // shot label fades out via CSS as the flight home begins and READY removes it.
      // READY brings back the prompt.
      ctx.ui.setState('flyback');
      ctx.ui.setSteering(0, 0);
      ctx.ui.resetCounters();
    },

    exit(): void {},

    update(dt: number): GameState | null {
      if (instantCut) return next.ready(); // arc debug view: M4.5 instant cut at READY

      elapsed += dt > 0 ? dt : 0;

      // Re-tee the resting ball once it has fully left the frame (the camera is
      // looking downrange on the way home, so the ball exits through the top
      // before the tee enters from the same edge). READY also re-tees, as the
      // safety net for MISS / anything still in frame.
      if (!reTeed && !ctx.isBallInFrame()) {
        reTeed = true;
        ctx.sim.resetIdle();
        ctx.shot = null;
        ctx.resetBall();
        ctx.clearTrail();
      }

      return elapsed >= seconds ? next.ready() : null;
    },

    onGesture(kind: GestureKind, code: string): GameState | null {
      // Only the hidden R abort (instant cut to the tee framing + clean READY); everything else ignored.
      return kind === 'key' && code === 'KeyR' ? next.ready() : null;
    },

    onResume(): void {
      // The fly-back clock resumes its remaining time.
    },
  };
}
