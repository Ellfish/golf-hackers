/**
 * Gesture routing + the double-trigger guard (M7, PLAN §4 "RESULT … any input
 * skips" + its release/blackout note) — pure TypeScript, no DOM, unit-tested.
 *
 * A "gesture" is a fresh keydown or a primary pointerdown. main.ts turns each
 * raw browser event into a GestureEvent, offers it to `routeGesture`, and
 * applies the returned transition. This module is the ONE place that decides
 * whether an event is a gesture at all, and `routeGesture` is the guarantee
 * that one gesture can never both act on the current state (e.g. skip RESULT)
 * AND start the next swing from the state it lands in:
 *
 *   1. Paused (window blurred / tab hidden) → ignored.
 *   2. Key auto-repeat (KeyboardEvent.repeat: the OS repeating a HELD key) →
 *      ignored. A key that skipped RESULT and is still held through FLY-BACK /
 *      into READY therefore never starts a swing; only a FRESH keydown does.
 *   3. Non-primary mouse buttons (right / middle) → ignored; every pointerdown
 *      that input.ts would latch as a drag (touch, pen, primary mouse button)
 *      is a gesture. The pointerdown that skips RESULT still latches in
 *      input.ts as the active drag pointer (the start+steer pattern), but
 *      latching only steers — it never queues a start; READY needs a fresh
 *      pointerdown.
 *   4. ONE delivery: `onGesture` is called on the state that is active NOW,
 *      exactly once. If that state returns the next state (RESULT → FLY-BACK
 *      for a flying shot, RESULT → READY for a MISS), the caller transitions;
 *      the target state's `enter()` runs but its `onGesture` is NOT called
 *      for the same gesture — so a skipping key/pointer can't also start SWING.
 *
 * main.ts's `transition(current.onGesture(...))` from earlier milestones was
 * already a single delivery; M7 moves the repeat / pause / primary-button
 * filtering and the one-delivery contract into this tested helper so the proof
 * lives in unit tests instead of in a closure inside main.ts.
 */

/** Input gesture kinds the state machine reacts to (structurally identical to states/game-state's GestureKind). */
export type GestureKind = 'key' | 'pointer';

/** One candidate gesture, already classified from its raw browser event. */
export interface GestureEvent {
  readonly kind: GestureKind;
  /** KeyboardEvent.code for keys; '' for pointers. */
  readonly code: string;
  /** KeyboardEvent.repeat: true while the OS auto-repeats a held key. */
  readonly repeat: boolean;
  /** Pointer gestures: true for touch / pen / the primary mouse button (what input.ts latches). */
  readonly primary: boolean;
}

/** A keydown event → gesture. `repeat` is KeyboardEvent.repeat. */
export function keyGesture(code: string, repeat: boolean): GestureEvent {
  return { kind: 'key', code, repeat, primary: true };
}

/** A pointerdown event → gesture. Only the primary mouse button counts (touch / pen are always primary). */
export function pointerGesture(pointerType: string, button: number): GestureEvent {
  return { kind: 'pointer', code: '', repeat: false, primary: pointerType !== 'mouse' || button === 0 };
}

/**
 * True when `gesture` is a fresh gesture the game should act on right now:
 * not paused, not a key auto-repeat, and a primary pointer contact.
 */
export function isFreshGesture(gesture: GestureEvent, paused: boolean): boolean {
  if (paused) return false;
  if (gesture.kind === 'key') return !gesture.repeat;
  return gesture.primary;
}

/**
 * Routes one gesture to the active state. Returns the next state the active
 * state asked for, or null when the gesture is ignored (paused / auto-repeat /
 * non-primary pointer / the state didn't react). `onGesture` is invoked at most
 * once, on `active` only — never on the state it transitions into.
 */
export function routeGesture<S>(
  gesture: GestureEvent,
  paused: boolean,
  active: S,
  onGesture: (state: S, kind: GestureKind, code: string) => S | null,
): S | null {
  if (!isFreshGesture(gesture, paused)) return null;
  return onGesture(active, gesture.kind, gesture.code);
}
