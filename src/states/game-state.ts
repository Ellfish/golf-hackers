import type { InputSystem, SteerVector } from '../systems/input';
import type { CrosshairState } from '../systems/crosshair';
import type { UiOverlay } from '../systems/ui';
import type { Rng } from '../systems/rng';
import type { Outcome, ZoneFixture } from '../systems/impact-model';
import type { BallSim, LaunchParams } from '../systems/ballistics';
import type { TrailBuffer } from '../systems/trail';

/**
 * Minimal finite-state machine plumbing (M3, extended in M4/M5/M6/M7; PLAN.md §4).
 *
 * M7 flow - the full PLAN §4 loop, no stubs left:
 *   READY → SWING → IMPACT → FLIGHT → ROLL → RESULT → FLY-BACK → READY
 *                  └──── (MISS / whiff) ─────────────→ RESULT ─────────────→ READY
 *   - IMPACT lasts `anim.clubSwingMs` (the club sweep-in); the ball launches at
 *     the contact instant (IMPACT → FLIGHT: FLIGHT.enter solves + launches and
 *     arms the flight camera); MISS hands off to RESULT at the same instant
 *     with no launch.
 *   - FLIGHT → ROLL (landed) → RESULT (ball stopped). RESULT holds
 *     `anim.resultHoldSeconds`; any fresh keydown / primary pointerdown SKIPS
 *     the rest of the hold (M7, states/result.ts). One gesture is delivered to
 *     one state only (systems/gesture-guard.ts), and key auto-repeat never
 *     counts, so the gesture that skips can never also start the next swing.
 *   - After the hold (expiry or skip): a flying shot plays FLY-BACK (M6,
 *     states/flyback.ts) - the drone camera + fog ease back to the exact tee
 *     framing over `camera.flyBack.seconds`, the resting ball is re-teed once
 *     it leaves the frame, the UI resets; then READY. A MISS (whiff) never left
 *     the tee, so it skips FLY-BACK entirely and hands straight to READY (M7,
 *     Phase 1 ruling). In the arc debug view (camera.arcPreview.enabled /
 *     ?arc=1) there is no fly-back animation: FLY-BACK hands straight to READY,
 *     whose cut is the M4.5 instant cut back to the tee framing.
 *   - R (hidden): aborts SWING / IMPACT / FLIGHT / ROLL / RESULT / FLY-BACK
 *     straight to READY (instant camera cut to the tee framing + clean reset).
 *
 * Transitions are returned by `update` (time-driven) and `onGesture`
 * (event-driven); `null` means "stay". main.ts applies the transition; raw
 * window keydown / pointerdown events reach `onGesture` only through
 * systems/gesture-guard.ts (pause + auto-repeat + primary-button filtering,
 * single delivery), and are never consumed from the steering input.
 */

import type { GestureKind } from '../systems/gesture-guard';

/** Input gesture kinds the machine reacts to. */
export type { GestureKind };

/** State names (debug overlay + FSM identity). */
export type GameStateName = 'READY' | 'SWING' | 'IMPACT' | 'FLIGHT' | 'ROLL' | 'RESULT' | 'FLY-BACK';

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
  /** Hides/reveals the whole aim rig (target rings + halo + impact marker). Hidden after the contact flash through FLIGHT / ROLL / RESULT; visible in READY / SWING / IMPACT. */
  setAimRigVisible(visible: boolean): void;
  /** Hides/reveals only the impact marker (M4.5: the round glowing orb; hidden in READY, shown while SWING, hidden at expiry — M5: the club replaces it as the actor). */
  setMarkerVisible(visible: boolean): void;
  /**
   * M5: starts the club sweep at t = 0 toward the marker's final position
   * (`x`, `y` in ring-radius units, as sampled by the crosshair at expiry).
   * Called once on IMPACT enter.
   */
  startClubSwing(x: number, y: number): void;
  /**
   * M5: advances the club sweep / follow-through / fade and the ring-flash decay
   * by `dt` seconds (no-op once idle; allocation-free). IMPACT calls it with the
   * sweep time up to contact; FLIGHT / ROLL / RESULT keep calling it for the
   * follow-through + fade so the club never lingers in the arc framing.
   */
  advanceClubSwing(dt: number): void;
  /**
   * M5: flashes the target rings in `color` (the outcome's `ui.labelColors`
   * entry) at strength 1 at the contact instant; decays over `anim.impactFlashMs`
   * as `advanceClubSwing` runs, then the aim rig hides. Never called for MISS.
   */
  flashRings(color: string): void;
  /** M5: hides the club and clears any ring flash (READY / R abort). */
  resetImpactFx(): void;
  /** Re-tees the ball + blob shadow at the origin (READY). */
  resetBall(): void;
  /** Spins the ball for rolling ground velocity (vx, vz) over `dt` seconds (ROLL). */
  spinBall(dt: number, vx: number, vz: number): void;
  /** Starts the trail's post-stop fade-out over `anim.trail.fadeSeconds` (ball stopped → RESULT). */
  freezeTrail(): void;
  /** Empties the trail buffer and restores full ribbon opacity (launch / READY / FLY-BACK re-tee). */
  clearTrail(): void;
  /**
   * M6: arms the drone chase at FLIGHT enter (called once per flying shot, right
   * after launch). The camera holds the tee framing for `camera.follow.delaySeconds`
   * and then chases the ball through FLIGHT / ROLL / RESULT. No-op in the arc debug
   * view (the two flight cameras are mutually exclusive).
   */
  armCameraFollow(): void;
  /**
   * M4.5 arc debug view: starts the eased tee → arc camera re-aim for a flying
   * shot (called once at FLIGHT enter with the solved launch plan). No-op for MISS,
   * and a no-op in the default drone mode — only active when
   * `config.camera.arcPreview.enabled` or `?arc=1`.
   */
  previewShot(plan: LaunchParams): void;
  /**
   * M6 FLY-BACK: starts the drone camera + fog ease home. Returns true when the
   * animated fly-back owns the camera (drone mode: runs `camera.flyBack.seconds`);
   * false in the arc debug view, where there is no fly-back animation and the
   * FLY-BACK state hands straight to READY (whose cut is the M4.5 instant cut).
   */
  startCameraFlyBack(): boolean;
  /**
   * True while the resting ball (plus its blob disc) still overlaps the camera
   * frustum. FLY-BACK reads it to re-tee the ball once it has dropped out of
   * frame (before the tee comes into view on the way home).
   */
  isBallInFrame(): boolean;
  /** Instant cut back to the tee framing + tee fog (READY / R abort). */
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
   * by systems/gesture-guard.ts) or primary pointerdown (code = ''). Returns the
   * next state, or null to stay. Called on the state active at dispatch time
   * only — a returned transition target never sees the same gesture. Never
   * consumes the event: steering input is unaffected.
   */
  onGesture(kind: GestureKind, code: string): GameState | null;
  /** Called when the tab/window regains focus after a hide/blur pause. */
  onResume(): void;
}
