/**
 * Seeded RNG (M3) — mulberry32, PLAN.md §9 / §12.
 *
 * Drives everything random in a shot. One stream is created at boot from
 * `?seed=` (URL) → `config.debug.seed` → a random 32-bit seed. Fixed draw
 * order per swing (extended in M4; changing it changes every `?seed=`
 * reproduction):
 *   [0] start angle, [1] start radius, [2..7] six drift phases (3 layers × 2
 *   axes) — drawn at swing start in states/swing.ts;
 *   [8] carry noise, [9] apex noise — drawn at launch in systems/ballistics.ts,
 *   ONLY for flying non-PERFECT shots (PERFECT is deterministic; MISS never
 *   leaves the tee);
 *   [10] angle scatter (M7.5) — drawn at launch in systems/ballistics.ts, ONLY
 *   for flying shots outside the true centre (r > zones.trueCentrePct / 100;
 *   a dead-centre shot draws nothing and stays deterministic, MISS never flies).
 * Every swing draws from the same stream, so:
 *   - reloading with the same `?seed=n` reproduces the first swing (and every
 *     later swing) exactly;
 *   - successive swings inside one session differ (the stream keeps advancing).
 *
 * Pure, no DOM; only called at swing start (never in the per-frame hot loop).
 */

/** Returns the next uniformly distributed float in [0, 1). */
export type Rng = () => number;

/**
 * Mulberry32 PRNG. `seed` is coerced to uint32, so any integer (including
 * negative and > 2³²) is a valid seed.
 */
export function createRng(seed: number): Rng {
  let state = seed >>> 0;
  return (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A fresh random uint32 seed for unseeded sessions (uses the platform CSPRNG when present). */
export function randomSeed(): number {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj !== undefined && typeof cryptoObj.getRandomValues === 'function') {
    return cryptoObj.getRandomValues(new Uint32Array(1))[0] ?? 0;
  }
  return Math.floor(Math.random() * 4294967296) >>> 0;
}
