import type { InputSystem, SteerVector } from '../systems/input';
import type { CrosshairState } from '../systems/crosshair';
import type { UiOverlay } from '../systems/ui';
import type { Rng } from '../systems/rng';
import type { Outcome, ZoneFixture } from '../systems/impact-model';
import type { BallSim, LaunchParams } from '../systems/ballistics';
import type { TrailBuffer } from '../systems/trail';

/**
 * Minimal finite-state machine plumbing (M3, extended in M4; PLAN.md §4).
 *
 * M4 flow: READY → SWING → FLIGHT → ROLL → RESULT → READY, with two shortcuts:
 *   - MISS (whiff): SWING → RESULT directly — no flight at all (ball stays on the
 *     tee, counters read 0, label MISS, result hold, reset);
 *   - R (hidden): aborts SWING / FLIGHT / ROLL / RESULT straight to READY.
 * IMPACT (club sweep, M5) and FLY-BACK (drone camera, M6) stay scaffolding stubs;
 * RESULT hands straight back to READY (instant ball re-tee + counter/label reset;
 * M4.5 interim: the FLIGHT arc-preview re-aim is cut back to the tee framing in
 * READY). RESULT is auto-expire only in M4 — the any-input skip + its
 * double-trigger guard are M7.
 *
 * Transitions are returned by `update` (time-driven) and `onGesture`
 * (event-driven); `null` means "stay". main.ts applies the transition and routes
 * window keydown / pointerdown events here without consuming them.
 */

/** Input gesture kinds the machine reacts to. */
export type GestureKind = 'key' | 'pointer';

/** State names (debug overlay + FSM identity). */
export type GameStateName = 'READY' | 'SWING' | 'FLIGHT' | 'ROLL' | 'RESULT';

/** Shared services + per-swing scratch passed to every state (created once in main.ts). */
export interface GameContext {
  readonly input: InputSystem;
  readonly crosshair: CrosshairState;
  readonly ui: UiOverlay;
  /** Seeded RNG stream (one stream per session; fixed draw order per swing). */
  readonly rng: Rng;
  /** Shared per-frame scratch written by `input.sample` — never allocated in the loop. */
  readonly steer: SteerVector;
  /** Forced final position from `?zone=` / `config.debug.forceZone`, or null for a normal swing. */
  readonly forcedZone: ZoneFixture | null;
  /** Flight + roll simulation (systems/ballistics.ts); idle on the tee outside FLIGHT/ROLL. */
  readonly sim: BallSim;
  /** Pooled trail positions (systems/trail.ts), pushed once per rendered frame while the ball moves. */
  readonly trail: TrailBuffer;
  /** Launch plan of the current/last flying shot (null in READY / SWING / MISS). */
  shot: LaunchParams | null;
  /** Hides/reveals the whole aim rig (target rings + halo + impact marker). Hidden from expiry through RESULT; visible in READY / SWING. */
  setAimRigVisible(visible: boolean): void;
  /** Hides/reveals only the impact marker (M4.5: the round glowing orb; hidden in READY, shown while SWING). */
  setMarkerVisible(visible: boolean): void;
  /** Re-tees the ball + blob shadow at the origin (READY). */
  resetBall(): void;
  /** Spins the ball for rolling ground velocity (vx, vz) over `dt` seconds (ROLL). */
  spinBall(dt: number, vx: number, vz: number): void;
  /** Starts the trail's post-stop fade-out over `anim.trail.fadeSeconds` (ball stopped → RESULT). */
  freezeTrail(): void;
  /** Empties the trail and restores full ribbon opacity (launch / READY). */
  clearTrail(): void;
  /**
   * M4.5 interim arc preview: starts the eased tee → arc camera re-aim for a flying
   * shot (called once at FLIGHT enter with the solved launch plan; no-op for MISS /
   * disabled). Superseded by M6's drone follow.
   */
  previewShot(plan: LaunchParams): void;
  /** M4.5 interim: instant cut back to the tee framing (READY / R abort). */
  cutCameraToTee(): void;
  /** Latest classified outcome (null while a swing is in progress); null-safe for the debug overlay. */
  outcome: Outcome | null;
  /** Spawn position of the current/last swing, ring-radius units (debug overlay / tests). */
  startX: number;
  startY: number;
}

export interface GameState {
  readonly name: GameStateName;
  /** Called once on entering the state: resets UI / swing data for it. */
  enter(): void;
  /** Called once when leaving the state. */
  exit(): void;
  /** Per-frame logic; returns the next state to transition to, or null to stay. */
  update(dt: number): GameState | null;
  /**
   * A fresh keydown (`code` = KeyboardEvent.code, auto-repeat already filtered
   * by main.ts) or primary pointerdown (code = ''). Returns the next state, or
   * null to stay. Never consumes the event: steering input is unaffected.
   */
  onGesture(kind: GestureKind, code: string): GameState | null;
  /** Called when the tab/window regains focus after a hide/blur pause. */
  onResume(): void;
}
