/**
 * Counter display math (M4, PLAN.md §8, open item #17) — pure, DOM-free.
 *
 * Distance and apex are damped toward their live targets with
 *   shown += (target − shown) · (1 − e^(−counterLerp · dt))
 * (the same frame-rate-independent damped lerp the camera will use in M6), then
 * shown as whole metres. Both targets are latched so the display can never
 * animate back down:
 *   - distance target = max over time of the live distance (it only grows
 *     anyway, the latch is defensive);
 *   - apex target = max over time of the latched apex (the game passes the
 *     simulation's latched apex; the counter latches again defensively).
 * `update` reports whether each whole-metre integer changed, so the UI only
 * writes `textContent` on a change.
 */

export interface Counters {
  /** Damped displayed distance, metres. */
  readonly distanceM: number;
  /** Damped displayed apex, metres. */
  readonly apexM: number;
  /** Whole-metre distance currently displayed. */
  readonly distanceInt: number;
  /** Whole-metre apex currently displayed. */
  readonly apexInt: number;
  /** True when the distance integer changed on the last `update` (write the DOM only then). */
  readonly distanceChanged: boolean;
  /** True when the apex integer changed on the last `update`. */
  readonly apexChanged: boolean;
  /** Zeroes everything (READY / new shot). */
  reset(): void;
  /** Advances the damped display toward the latched targets by `dt` seconds. */
  update(targetDistanceM: number, latchedApexM: number, dt: number): void;
}

const EPSILON = 1e-9;

export function createCounters(counterLerp: number): Counters {
  let shownDistance = 0;
  let shownApex = 0;
  let latchedDistance = 0;
  let latchedApex = 0;
  let distanceInt = 0;
  let apexInt = 0;
  let distanceChanged = false;
  let apexChanged = false;

  return {
    get distanceM(): number {
      return shownDistance;
    },
    get apexM(): number {
      return shownApex;
    },
    get distanceInt(): number {
      return distanceInt;
    },
    get apexInt(): number {
      return apexInt;
    },
    get distanceChanged(): boolean {
      return distanceChanged;
    },
    get apexChanged(): boolean {
      return apexChanged;
    },

    reset(): void {
      shownDistance = 0;
      shownApex = 0;
      latchedDistance = 0;
      latchedApex = 0;
      distanceInt = 0;
      apexInt = 0;
      distanceChanged = false;
      apexChanged = false;
    },

    update(targetDistanceM: number, latchedApexM: number, dt: number): void {
      if (targetDistanceM > latchedDistance) latchedDistance = targetDistanceM;
      if (latchedApexM > latchedApex) latchedApex = latchedApexM;

      if (dt > 0) {
        // 1 − e^(−k·dt): frame-rate independent damping factor.
        const k = 1 - Math.exp(-counterLerp * dt);
        shownDistance += (latchedDistance - shownDistance) * k;
        shownApex += (latchedApex - shownApex) * k;
      }

      // Whole metres (rounded); the latches above make this monotone non-decreasing.
      const nextDistance = Math.round(shownDistance + EPSILON);
      const nextApex = Math.round(shownApex + EPSILON);
      distanceChanged = nextDistance !== distanceInt;
      apexChanged = nextApex !== apexInt;
      distanceInt = nextDistance;
      apexInt = nextApex;
    },
  };
}
