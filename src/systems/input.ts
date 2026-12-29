import { config } from '../config';

/**
 * Steering input (M2): arrows + WASD combined with diagonals normalised
 * (PLAN.md §5), plus relative-drag touch / mouse steering over Pointer Events
 * (decision #3). Only the first active pointer steers; extra touches are
 * ignored (open item #13). Held keys are tracked continuously from boot, so a
 * key already held when the game (or a swing) starts applies force immediately
 * (open item #11) — nothing here is consumed by a start gesture.
 *
 * Any-key start / tap-to-start belong to the M3 state machine (states/ready.ts,
 * states/swing.ts), not this module. M3 uses that to compose tap-to-start with
 * drag steering: the pointerdown that starts a swing is NOT consumed, so this
 * module still latches it as the active drag pointer — the same finger then
 * steers as soon as it moves (start + steer in one gesture). `resetDrag` clears
 * the leftover filter force when a swing begins so every swing starts at rest.
 */

/** A 2D steering vector: x right, y up, |v| ≤ 1. */
export interface SteerVector {
  x: number;
  y: number;
}

export interface InputSystem {
  /**
   * Writes the combined steering vector into `out` and advances the drag
   * filter by `dt` seconds. Allocation-free; safe to call every frame.
   */
  sample(out: SteerVector, dt: number): void;
  /**
   * M3: zeroes the drag filter and accumulated pointer travel without releasing
   * the active pointer. Called when a swing starts so a new swing begins at rest
   * (no leftover steering force from the previous swing), while a finger/mouse
   * already down (e.g. the tap that started the swing) stays the steering pointer
   * and steers as soon as it moves.
   */
  resetDrag(): void;
}

/** Held-key bits. */
const KEY_LEFT = 1;
const KEY_RIGHT = 2;
const KEY_UP = 4;
const KEY_DOWN = 8;

/** Physical key (event.code, layout independent) → held-key bit. Arrows and WASD steer the same axes. */
const KEY_BITS: Readonly<Record<string, number>> = {
  ArrowLeft: KEY_LEFT,
  KeyA: KEY_LEFT,
  ArrowRight: KEY_RIGHT,
  KeyD: KEY_RIGHT,
  ArrowUp: KEY_UP,
  KeyW: KEY_UP,
  ArrowDown: KEY_DOWN,
  KeyS: KEY_DOWN,
};

/** 1 / √2: shrinks a two-key diagonal to unit length. */
const DIAGONAL_SCALE = Math.SQRT1_2;

/** Keys whose browser default (scrolling / focused-button activation) must never fire in-game. */
function isPageScrollKey(code: string): boolean {
  return code === 'ArrowLeft' || code === 'ArrowRight' || code === 'ArrowUp' || code === 'ArrowDown' || code === 'Space';
}

/** Creates the steering input system and binds its window listeners. Call once at boot. */
export function createInput(): InputSystem {
  const { dragFullForcePxPerSec, dragSmoothing } = config.input;

  // --- Keys: a plain held-key bitmask (keydown sets, keyup clears). ----------
  let heldMask = 0;

  // --- Pointer drag: the first active pointer steers (decision #3 / item #13). ---
  let activePointerId: number | null = null;
  let lastPointerX = 0;
  let lastPointerY = 0;
  /** Pointer travel accumulated since the last sample, CSS px, y up. */
  let dragPxX = 0;
  let dragPxY = 0;
  /** Smoothed drag input vector, |v| ≤ 1. */
  let dragX = 0;
  let dragY = 0;

  const releasePointer = (): void => {
    activePointerId = null;
    dragPxX = 0;
    dragPxY = 0;
  };

  /** Blur / hide: drop every held key and the active drag so nothing sticks. */
  const clearAll = (): void => {
    heldMask = 0;
    releasePointer();
    dragX = 0;
    dragY = 0;
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (isPageScrollKey(event.code)) event.preventDefault();
    const bit = KEY_BITS[event.code];
    if (bit === undefined) return;
    heldMask |= bit; // repeat keydowns just re-assert the same bit
  };

  const onKeyUp = (event: KeyboardEvent): void => {
    const bit = KEY_BITS[event.code];
    if (bit === undefined) return;
    heldMask &= ~bit;
  };

  const onPointerDown = (event: PointerEvent): void => {
    if (activePointerId !== null) return; // an active pointer already steers; extra touches are ignored
    if (event.pointerType === 'mouse' && event.button !== 0) return; // primary mouse button only
    activePointerId = event.pointerId;
    lastPointerX = event.clientX;
    lastPointerY = event.clientY;
    dragPxX = 0;
    dragPxY = 0;
    dragX = 0; // a fresh drag starts from rest, never inheriting the previous gesture's force
    dragY = 0;
  };

  const onPointerMove = (event: PointerEvent): void => {
    if (event.pointerId !== activePointerId) return; // other pointers never steer
    if (event.pointerType === 'mouse' && (event.buttons & 1) === 0) {
      releasePointer(); // primary button was released outside the window
      return;
    }
    const dx = event.clientX - lastPointerX;
    const dy = event.clientY - lastPointerY;
    lastPointerX = event.clientX;
    lastPointerY = event.clientY;
    dragPxX += dx;
    dragPxY -= dy; // screen y grows downward; steering y grows upward
  };

  const onPointerEnd = (event: PointerEvent): void => {
    if (event.pointerId !== activePointerId) return; // an ignored extra touch ending changes nothing
    releasePointer();
  };

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerEnd);
  window.addEventListener('pointercancel', onPointerEnd);
  window.addEventListener('blur', clearAll);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clearAll();
  });

  return {
    resetDrag: (): void => {
      dragPxX = 0;
      dragPxY = 0;
      dragX = 0;
      dragY = 0;
    },

    sample: (out: SteerVector, dt: number): void => {
      // Keys: combined, two-key diagonals normalised to unit length.
      let keyX = 0;
      let keyY = 0;
      if ((heldMask & KEY_LEFT) !== 0) keyX -= 1;
      if ((heldMask & KEY_RIGHT) !== 0) keyX += 1;
      if ((heldMask & KEY_UP) !== 0) keyY += 1;
      if ((heldMask & KEY_DOWN) !== 0) keyY -= 1;
      if (keyX !== 0 && keyY !== 0) {
        keyX *= DIAGONAL_SCALE;
        keyY *= DIAGONAL_SCALE;
      }

      // Drag: pointer travel per second → steering vector, magnitude capped at 1,
      // then one-pole smoothed so a single noisy touch sample can't spike the force.
      if (dt > 0) {
        const scale = 1 / (dt * dragFullForcePxPerSec);
        let targetX = dragPxX * scale;
        let targetY = dragPxY * scale;
        const targetLength = Math.hypot(targetX, targetY);
        if (targetLength > 1) {
          targetX /= targetLength;
          targetY /= targetLength;
        }
        dragPxX = 0;
        dragPxY = 0;

        const blend = 1 - Math.exp(-dragSmoothing * dt);
        dragX += (targetX - dragX) * blend;
        dragY += (targetY - dragY) * blend;
      }

      // Keys and drag add together, then the sum is capped to the unit circle.
      let x = keyX + dragX;
      let y = keyY + dragY;
      const length = Math.hypot(x, y);
      if (length > 1) {
        x /= length;
        y /= length;
      }
      out.x = x;
      out.y = y;
    },
  };
}
