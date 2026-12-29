import type { InputSystem, SteerVector } from '../systems/input';
import type { CrosshairState } from '../systems/crosshair';
import type { UiOverlay } from '../systems/ui';
import type { Rng } from '../systems/rng';
import type { Outcome, ZoneFixture } from '../systems/impact-model';

/**
 * Minimal finite-state machine plumbing (M3, PLAN.md §4).
 *
 * M3 implements READY → SWING → outcome hold → READY. The hold is a phase
 * inside states/swing.ts, not a separate state file. IMPACT / FLIGHT / ROLL /
 * RESULT / FLY-BACK stay scaffolding stubs (their state files are untouched).
 * M4 will replace the hold with IMPACT → FLIGHT → ROLL → RESULT → FLY-BACK.
 *
 * Transitions are returned by `update` (time-driven: swing expiry, hold
 * elapsed) and `onGesture` (event-driven: any key/tap starts from READY, R
 * aborts from SWING); `null` means "stay". main.ts applies the transition and
 * routes window keydown / pointerdown events here without consuming them.
 */

/** Input gesture kinds the machine reacts to. */
export type GestureKind = 'key' | 'pointer';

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
  /** Hides/reveals the 3D crosshair reticle (hidden in READY, shown while swinging and during the hold). */
  setReticleVisible(visible: boolean): void;
  /** Latest classified outcome (null while a swing is in progress); null-safe for the debug overlay. */
  outcome: Outcome | null;
  /** Spawn position of the current/last swing, ring-radius units (debug overlay / tests). */
  startX: number;
  startY: number;
}

export interface GameState {
  readonly name: 'READY' | 'SWING';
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
