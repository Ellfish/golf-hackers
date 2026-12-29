import { config } from '../config';
import type { SimPhase } from './ballistics';

/**
 * Hole-out detection (M9, PLAN §10 M9) — the milestone's ONLY mechanical
 * addition, and it is bounded: it lives entirely in the FLOW layer (wired in
 * main.ts, exactly like M8's landing detection lives in the view). No sim
 * changes, no state-machine changes, no test edits.
 *
 * While the ball ROLLS or RESTS, if its ground position (sim x/z — read-only)
 * comes within `scene.hole.catchRadiusM` of the cup centre, the ball "drops
 * in": this module takes over the ball's DISPLAY pose (a short trickle-to-the-
 * lip + drop tween into the cup decal, `scene.hole.dropMs`), while the
 * simulation keeps running untouched underneath — ROLL still hands to RESULT
 * when the sim stops, then FLY-BACK → re-tee flows exactly as before (the
 * ball's re-tee via `resetBall` resets this module).
 *
 * Tuning contract: the catch radius sits BELOW the ±0.6 m lateral scatter a
 * perfect at the sweet-spot edge can draw (those must NOT hole out) and above
 * zero (a dead-straight PERFECT rests exactly on the cup at 184.90 m — it
 * must). Mid-ring perfects trickle in when their scatter keeps them inside the
 * radius — a genuine achievement gradient, not a gimme.
 *
 * Determinism: `?zone=perfect` is dead centre — no scatter draw, deterministic
 * carry + roll ⇒ the resting point IS the cup. That is the proof case.
 */

export type HoleOutPhase = 'idle' | 'drop' | 'rest';

/** Reusable pose scratch — the hot path never allocates. */
export interface HoleOutPose {
  x: number;
  y: number;
  z: number;
}

export interface HoleOut {
  /** True once the ball has been caught (dropping or resting in the cup). */
  readonly active: boolean;
  /** True while the drop tween is running (false once sunk). */
  readonly dropping: boolean;
  readonly phase: HoleOutPhase;
  /**
   * One-shot catch signal: consumes and returns true exactly on the frame the
   * catch fired (main.ts reacts: HOLED flourish + trail fade).
   */
  consumeCatch(): boolean;
  /**
   * Fills `out` with the ball's DISPLAY pose for this frame: the tweened cup
   * drop when active, otherwise untouched sim coordinates. Call every frame
   * BEFORE the normal `setBall` (or instead of it when `active`).
   */
  fillPose(out: HoleOutPose, simX: number, simY: number, simZ: number): void;
  /** Feeds the read-only sim state; call every frame while FLIGHT/ROLL runs. */
  update(dt: number, phase: SimPhase, x: number, y: number, z: number): void;
  /** Back to idle (re-tee / R abort). */
  reset(): void;
}

/** Ease-out cubic for the trickle to the lip (decelerating). */
function easeOutCubic(t: number): number {
  const c = Math.min(1, Math.max(0, t));
  return 1 - Math.pow(1 - c, 3);
}

export function createHoleOut(): HoleOut {
  const hole = config.scene.hole;
  const cupX = hole.cupCentreM[0];
  const cupZ = hole.cupCentreM[1];
  const catchRadius = Math.max(0, hole.catchRadiusM);
  const dropMs = Math.max(1, hole.dropMs);
  const sinkY = -Math.max(0, hole.dropSinkM);

  let state: HoleOutPhase = 'idle';
  let tween = 0;
  let catchX = 0;
  let catchY = 0;
  let catchZ = 0;
  let catchPending = false;

  return {
    get active(): boolean {
      return state !== 'idle';
    },
    get dropping(): boolean {
      return state === 'drop';
    },
    get phase(): HoleOutPhase {
      return state;
    },

    consumeCatch(): boolean {
      const pending = catchPending;
      catchPending = false;
      return pending;
    },

    fillPose(out: HoleOutPose, simX: number, simY: number, simZ: number): void {
      if (state === 'idle') {
        out.x = simX;
        out.y = simY;
        out.z = simZ;
        return;
      }
      if (state === 'rest') {
        out.x = cupX;
        out.y = sinkY;
        out.z = cupZ;
        return;
      }
      // Drop tween: trickle to the lip over the first 55% (decelerating), then
      // an accelerating fall into the cup from 25% on — the ball tips over the
      // edge and drops while it is still creeping forward.
      const lip = Math.min(1, tween / 0.55);
      const fall = Math.min(1, Math.max(0, (tween - 0.25) / 0.55));
      const eh = easeOutCubic(lip);
      out.x = catchX + (cupX - catchX) * eh;
      out.z = catchZ + (cupZ - catchZ) * eh;
      const ef = fall * fall; // ease-in: gravity
      out.y = catchY + (sinkY - catchY) * ef;
    },

    update(dt: number, phase: SimPhase, x: number, y: number, z: number): void {
      if (state === 'drop') {
        tween = Math.min(1, tween + (dt > 0 ? dt * 1000 : 0) / dropMs);
        if (tween >= 1) state = 'rest';
        return;
      }
      if (state === 'rest' || phase !== 'roll' && phase !== 'stopped') return;
      // Ground position circle-test (read-only sim access — no sim changes).
      const dx = x - cupX;
      const dz = z - cupZ;
      if (dx * dx + dz * dz <= catchRadius * catchRadius) {
        state = 'drop';
        tween = 0;
        catchX = x;
        catchY = y;
        catchZ = z;
        catchPending = true;
      }
    },

    reset(): void {
      state = 'idle';
      tween = 0;
      catchPending = false;
    },
  };
}
