import { config } from '../config';

/**
 * Terrain shape (M9, PLAN §10 "The Hole" + terrain decision) — the procedural,
 * deterministic profile of the valley, shared by:
 *   - view/ground.ts: builds the heightfield mesh and feeds the SAME formulas
 *     into the ground shader (as uniforms) so the flat physics corridor and the
 *     fairway turf zone coincide exactly;
 *   - view/trees.ts: plants trees on the terrain outside the corridor;
 *   - the ground shader's zone colours (fairway edge / fringe / rough / green).
 *
 * Determinism: every curve is a seeded sine (phases from `scene.terrain.seed`
 * via an integer hash — no Math.random anywhere), and the corridor formulas are
 * plain sines so the GLSL mirror in ground.ts can match the TS bit-for-bit
 * (differences below ~1e-5 m, far inside every blend width). Value noise is
 * GLSL-side only (colour mottle) or TS-side only (height undulations) — never
 * shared, so a hash mismatch is impossible.
 *
 * The corridor (the physics plane) is EXACTLY flat at y = 0: every relief term
 * is masked to start outside the wandering fairway edge. All relief lives
 * outside the corridor with smooth blends; the valley sides steepen toward the
 * distance on both sides (PLAN §10 art direction).
 */

/** Integer hash → [0, 1): deterministic, seed-salted (mulberry-style mix). */
export function hash2i(ix: number, iy: number, seed: number): number {
  let h = Math.imul(ix | 0, 374761393) ^ Math.imul(iy | 0, 668265263) ^ Math.imul(seed | 0, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

/** Phase (radians) of profile sine `slot`, derived once from the terrain seed. */
function phase(slot: number): number {
  return hash2i(slot, 1013, config.scene.terrain.seed) * Math.PI * 2;
}

const TWO_PI = Math.PI * 2;

// Profile constants (read once at import; config is a static snapshot).
const WANDER_AMP = config.scene.turf.wanderAmpM;
const WANDER_A_K = TWO_PI / Math.max(1e-6, config.scene.turf.wanderScaleAM);
const WANDER_A_P = phase(1);
const WANDER_B_W = Math.min(0.95, Math.max(0, config.scene.turf.wanderWeightB));
const WANDER_B_AMP = WANDER_AMP * WANDER_B_W;
const WANDER_A_AMP = WANDER_AMP * (1 - WANDER_B_W);
const WANDER_B_K = TWO_PI / Math.max(1e-6, config.scene.turf.wanderScaleBM);
const WANDER_B_P = phase(2);
const EDGE_A_AMP = config.scene.turf.edgeAmpAM;
const EDGE_A_K = TWO_PI / Math.max(1e-6, config.scene.turf.edgeScaleAM);
const EDGE_A_P = phase(3);
const EDGE_B_AMP = config.scene.turf.edgeAmpBM;
const EDGE_B_K = TWO_PI / Math.max(1e-6, config.scene.turf.edgeScaleBM);
const EDGE_B_P = phase(4);
const HALF_BASE = config.scene.turf.corridorHalfWidthM;

/**
 * The corridor profile constants in one place, shared by the GLSL mirror in
 * view/ground.ts (packed into uniforms there). `amp/k/phase` per sine.
 */
export const PROFILE = {
  wanderA: { amp: WANDER_A_AMP, k: WANDER_A_K, phase: WANDER_A_P },
  wanderB: { amp: WANDER_B_AMP, k: WANDER_B_K, phase: WANDER_B_P },
  edgeA: { amp: EDGE_A_AMP, k: EDGE_A_K, phase: EDGE_A_P },
  edgeB: { amp: EDGE_B_AMP, k: EDGE_B_K, phase: EDGE_B_P },
  halfBase: HALF_BASE,
} as const;

/** Wandering centreline of the corridor at downrange position `z` (metres, +x right). TS/GLSL mirror. */
export function centerlineX(z: number): number {
  return WANDER_A_AMP * Math.sin(z * WANDER_A_K + WANDER_A_P) + WANDER_B_AMP * Math.sin(z * WANDER_B_K + WANDER_B_P);
}

/** Wandering fairway half width at downrange position `z` (metres). TS/GLSL mirror. */
export function corridorHalfWidthM(z: number): number {
  return HALF_BASE + EDGE_A_AMP * Math.sin(z * EDGE_A_K + EDGE_A_P) + EDGE_B_AMP * Math.sin(z * EDGE_B_K + EDGE_B_P);
}

/** Smoothstep on the clamped unit interval. */
function smoothstep01(s: number): number {
  if (!(s > 0)) return 0; // also catches NaN
  if (s >= 1) return 1;
  return s * s * (3 - 2 * s);
}

/** TS-side value noise (bilinear, deterministic) for the height undulations. */
function valueNoise2(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const seed = config.scene.terrain.seed;
  const a = hash2i(ix, iy, seed);
  const b = hash2i(ix + 1, iy, seed);
  const c = hash2i(ix, iy + 1, seed);
  const d = hash2i(ix + 1, iy + 1, seed);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

/**
 * Terrain height at world (x, z), metres. ZERO inside the playable corridor
 * (the physics plane — the ball lands and rolls exactly on it); relief rises
 * smoothly outside the wandering fairway edge: shallow valley walls that
 * steepen toward the distance, plus subtle undulations everywhere outside.
 */
export function terrainHeight(x: number, z: number): number {
  const t = config.scene.terrain;
  const dx = Math.abs(x - centerlineX(z));

  // --- Valley wall: smooth S-ramp from `wallStartM` outside the fairway edge ---
  const steepen =
    t.steepenFactor > 0
      ? 1 + t.steepenFactor * smoothstep01(((-z) - t.steepenFromM) / Math.max(1, t.wallBlendM))
      : 1;
  let y = t.wallHeightM * steepen * smoothstep01((dx - corridorHalfWidthM(z) - t.wallStartM) / Math.max(1, t.wallBlendM));
  // Gentle continued rise beyond the blend so the far walls never read as plateaus.
  const over = dx - corridorHalfWidthM(z) - t.wallStartM - t.wallBlendM;
  if (over > 0) y += over * t.wallRunSlopeM;

  // --- Subtle undulations, masked to start outside the corridor --------------
  const reliefMask = smoothstep01((dx - corridorHalfWidthM(z) - t.undulationEdgeM) / Math.max(1e-3, t.undulationBlendM));
  if (reliefMask > 0) {
    y += t.undulationAmpM * reliefMask * (valueNoise2(x / t.undulationScaleM, z / t.undulationScaleM) * 2 - 1);
  }
  return y;
}

/**
 * Baked vertex-colour AO (PLAN §11: baked gradients only, never a screen-space
 * pass): 1 in flat/convex spots, darkening in local dips. Samples the height
 * field at a fixed radius so the result is resolution-independent.
 */
export function terrainAO(x: number, z: number): number {
  const t = config.scene.terrain;
  if (t.aoStrength <= 0) return 1;
  const r = t.denseStepM * 2;
  const neighbours =
    (terrainHeight(x - r, z) + terrainHeight(x + r, z) + terrainHeight(x, z - r) + terrainHeight(x, z + r)) / 4;
  const dip = Math.max(0, neighbours - terrainHeight(x, z));
  // Typical dip magnitude scales with the wall height; normalise against it.
  const dipNorm = dip / Math.max(0.001, t.wallHeightM);
  return Math.max(0, 1 - t.aoStrength * Math.min(1, dipNorm * 3));
}
