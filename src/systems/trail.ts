/**
 * Trail buffer (M4, PLAN.md §8) — pooled line strip of the last N ball
 * positions. Pure data, no DOM / Three.js, so the Node unit tests can drive it.
 *
 * The buffer keeps the newest `capacity` (`anim.trail.points`) points in
 * chronological order, oldest → newest, packed as xyz triples at the front of
 * one preallocated Float32Array. `push` is allocation-free: while the buffer is
 * filling it writes at the end; once full it slides the array down by one point
 * (copyWithin) and overwrites the last slot. Dropping the oldest point is what
 * keeps the trail "the last N positions".
 *
 * Fading is done by the view (view/trail.ts): the newest point is drawn at
 * full alpha, the oldest at `anim.trail.tailOpacity` (a static gradient along
 * the ribbon), and once the ball stops the whole ribbon fades out over
 * `anim.trail.fadeSeconds` (a post-stop fade-out — chosen over age-based tail
 * decay so the arc streak stays readable during the whole flight while the
 * M4 camera is still the static tee framing).
 */
export interface TrailBuffer {
  readonly capacity: number;
  /** Number of live points, 0…capacity. */
  readonly count: number;
  /** xyz triples, oldest → newest, packed at [0, count × 3). */
  readonly positions: Float32Array;
  /** Appends a ball position; drops the oldest point when full. Allocation-free. */
  push(x: number, y: number, z: number): void;
  /** Clears the buffer (READY / new launch). */
  reset(): void;
}

export function createTrailBuffer(capacity: number): TrailBuffer {
  const cap = Math.max(2, Math.floor(capacity));
  const positions = new Float32Array(cap * 3);
  let count = 0;

  return {
    capacity: cap,
    get count(): number {
      return count;
    },
    positions,

    push(x: number, y: number, z: number): void {
      if (count === cap) {
        // Full: slide everything down one point, then overwrite the last slot.
        positions.copyWithin(0, 3, cap * 3);
        count = cap - 1;
      }
      const offset = count * 3;
      positions[offset] = x;
      positions[offset + 1] = y;
      positions[offset + 2] = z;
      count += 1;
    },

    reset(): void {
      count = 0;
    },
  };
}
