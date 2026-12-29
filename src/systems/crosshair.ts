import { config } from '../config';

/**
 * Crosshair system (M2: steering only — drift and random start land in M3).
 *
 * PLAN.md §5 dynamics, integrated at fixed substeps so the result is
 * deterministic under frame jitter:
 *
 *   a  = inputForce · inputDir            (+ drift(t) in M3, zero here)
 *   v += a · dt;  v *= exp(−damping · dt)
 *   p += v · dt;  p  = clampToUnitCircle(p)
 *
 * Coordinates are ring-radius units: +x right, +y up, p starts at (0, 0) and
 * stays inside |p| ≤ 1 (the outer edge ring). The crosshair speed never affects
 * the outcome — only the final position will (M3).
 */

export interface CrosshairState {
  /** Normalised crosshair position, ring-radius units, |p| ≤ 1. */
  readonly x: number;
  readonly y: number;
  /** Velocity, ring-radius units per second. */
  readonly vx: number;
  readonly vy: number;
  /** Distance from the sweet spot, ring-radius units, 0…1. */
  readonly radius: number;
  /** In-plane lean from lateral velocity, radians, Three rotation.z convention (CCW positive). */
  readonly tiltRadians: number;
  /**
   * Advances the simulation by `dt` seconds under steering input
   * (`inputX`, `inputY` with |input| ≤ 1; diagonals already normalised).
   * Allocation-free; uses whole fixed substeps and carries the remainder.
   */
  step(inputX: number, inputY: number, dt: number): void;
}

const DEG_TO_RAD = Math.PI / 180;

/** Creates the crosshair simulation state, resting dead centre. */
export function createCrosshair(): CrosshairState {
  const { inputForce, damping, substepHz } = config.swing;
  const { tiltDegPerRadiusPerSec, tiltMaxDeg } = config.crosshair;

  const h = 1 / Math.max(1, substepHz);
  /** exp(−damping · h), precomputed once: the per-substep velocity retention factor. */
  const dampFactor = Math.exp(-damping * h);
  const tiltPerLateralSpeed = tiltDegPerRadiusPerSec * DEG_TO_RAD;
  const tiltMaxRad = tiltMaxDeg * DEG_TO_RAD;

  let x = 0;
  let y = 0;
  let vx = 0;
  let vy = 0;
  let accumulator = 0;

  return {
    get x(): number {
      return x;
    },
    get y(): number {
      return y;
    },
    get vx(): number {
      return vx;
    },
    get vy(): number {
      return vy;
    },
    get radius(): number {
      return Math.sqrt(x * x + y * y);
    },
    get tiltRadians(): number {
      // Moving right (vx > 0) leans clockwise, i.e. negative rotation.z.
      const lean = vx * tiltPerLateralSpeed;
      if (lean > tiltMaxRad) return -tiltMaxRad;
      if (lean < -tiltMaxRad) return tiltMaxRad;
      return -lean;
    },

    step: (inputX: number, inputY: number, dt: number): void => {
      accumulator += dt;
      const ax = inputX * inputForce; // M3 adds drift(t) here
      const ay = inputY * inputForce;

      while (accumulator >= h) {
        accumulator -= h;
        vx += ax * h;
        vy += ay * h;
        vx *= dampFactor;
        vy *= dampFactor;
        x += vx * h;
        y += vy * h;

        const r2 = x * x + y * y;
        if (r2 > 1) {
          // Rim contact: clamp to the edge ring and drop the outward radial
          // velocity (an inelastic hit). Without this the crosshair can stay
          // pinned at the rim for ~0.5 s while momentum reverses; with it,
          // steering back inward responds immediately and dropping the keys at
          // the rim still camps there (decision #16).
          const invR = 1 / Math.sqrt(r2);
          x *= invR;
          y *= invR;
          const outward = vx * x + vy * y;
          if (outward > 0) {
            vx -= outward * x;
            vy -= outward * y;
          }
        }
      }
    },
  };
}
