import { config } from '../config';
import type { GameContext, GameState, GestureKind } from './game-state';

/**
 * FLY-BACK state (M6, PLAN.md §4 / §7 / §14 decision #4) — the drone flies home.
 *
 * Reached when RESULT's hold expires (RESULT → FLY-BACK → READY).
 *
 *   enter():
 *     - `ctx.startCameraFlyBack()` starts the eased return (systems/camera.ts):
 *       camera position, lookAt, FOV and fog (near/far) ease from wherever RESULT
 *       left them back to the exact tee framing / tee fog over
 *       `camera.flyBack.seconds` (1.5 s), inOutCubic, landing bit-exactly. It
 *       returns false in the arc debug view (`camera.arcPreview.enabled` /
 *       `?arc=1`), where there is no fly-back animation — the state then hands
 *       straight to READY, whose `cutCameraToTee()` is the M4.5 instant cut.
 *     - the UI resets: the shot label hides, the counters zero and hide, and the
 *       overlay enters its 'flyback' state (no prompt, no counters, no steering).
 *       The READY prompt waits for READY — input is ignored during the flight home.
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
 *   onGesture(): only the hidden R abort acts — READY's `cutCameraToTee()` snaps
 *   the camera + fog straight home and resets everything cleanly. Every other
 *   key / pointer is ignored (any-input skip is M7 and is RESULT's business).
 *
 * Blur/hide pauses the whole loop (main.ts); on resume the fly-back clock simply
 * continues where it stopped.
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
      // UI reset (PLAN §4): clean screen for the flight home; READY brings back the prompt.
      ctx.ui.setState('flyback');
      ctx.ui.hideOutcome();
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
