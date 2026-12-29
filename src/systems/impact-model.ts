import { config, type ClubConfig, type ShotLabel } from '../config';

/**
 * Impact model — classification half (M3, PLAN.md §6.1 + §6.2). Pure: no DOM,
 * no simulation state. M4's launch solver (systems/ballistics.ts) builds on the
 * same outcome numbers; this module turns the sampled final crosshair position
 * into a label and the region's un-noised carry/apex percentages.
 *
 * Coordinates: p = (x, y) in ring-radius units, +x right, +y up, |p| ≤ 1.
 * Zone thresholds live in `config.zones` as % of ring radius; comparisons are
 * done in ring-radius units so boundary points resolve exactly (open item #9):
 *   - bands use STRICT `>` (and `<` on the negative side): a point exactly on a
 *     band threshold is NOT in the band;
 *   - rings use `≤`: a point exactly on a ring threshold IS in the ring.
 *
 * Precedence (PLAN §6.1): MISS > SHANK > TOP > CHUNK > HOOK > SLICE > GOOD > PERFECT,
 * then, outside the good ring with no band, the dominant flaw:
 *   |y| > |x| ⇒ TOP (y > 0, thin region) else CHUNK (y < 0, high-face region);
 *   otherwise ⇒ HOOK (x < 0, toe region) else SLICE (x > 0, heel region).
 */

/** Outcome-table region keys (mirror `config.outcomes`, PLAN §6.2). */
export type OutcomeRegion =
  | 'perfect'
  | 'good'
  | 'thin'
  | 'top'
  | 'miss'
  | 'highFace'
  | 'chunk'
  | 'heel'
  | 'slice'
  | 'shank'
  | 'toe'
  | 'hook';

export interface Outcome {
  /** Resolved outcome-table region, e.g. 'heel' (the fine zone name). */
  readonly region: OutcomeRegion;
  /** Shot label shown to the player (PLAN §8). */
  readonly label: ShotLabel;
  /** Smoothstepped severity 0…1 inside the region's §6.2 domain (0 for the flat regions perfect / miss). */
  readonly severity: number;
  /** Would-be carry as % of the active club's maxCarryM (unrounded). */
  readonly carryPct: number;
  /** Would-be apex as % of the active club's maxApexM (unrounded). */
  readonly apexPct: number;
  /** Would-be carry, metres (club maxCarryM × carryPct / 100). */
  readonly carryM: number;
  /** Would-be apex, metres (club maxApexM × apexPct / 100). */
  readonly apexM: number;
}

/** Smoothstep on the clamped unit interval: 0 at s ≤ 0, 1 at s ≥ 1. */
function smoothstep01(s: number): number {
  if (!(s > 0)) return 0; // also catches NaN
  if (s >= 1) return 1;
  return s * s * (3 - 2 * s);
}

/** Linear progress of `value` from `from` to `to` (not clamped; feed to smoothstep01). */
function progress(value: number, from: number, to: number): number {
  const span = to - from;
  return span > 0 ? (value - from) / span : 0;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Active club from `config.clubs` (falls back to the first club if the id is ever wrong). Exported for the M4 launch solver. */
export function activeClub(): ClubConfig {
  const club = config.clubs.find((c) => c.id === config.activeClubId) ?? config.clubs[0];
  if (club === undefined) {
    throw new Error('[golf-hackers] config.clubs is empty — the impact model needs a club');
  }
  return club;
}

/**
 * Classifies a final crosshair position (ring-radius units) into label,
 * zone/region, severity and would-be carry/apex. Deterministic and allocation
 * free apart from the returned record (called once per swing at expiry).
 */
export function classifyOutcome(x: number, y: number): Outcome {
  const z = config.zones;
  // Zone thresholds in ring-radius units (config is in %).
  const perfectR = z.perfectRadiusPct / 100;
  const goodR = z.goodRadiusPct / 100;
  const topR = z.topBandPct / 100;
  // `missBandPct`, `chunkBandPct`, `sliceBandPct`, `shankBandPct`, `hookBandPct`.
  const missR = z.missBandPct / 100;
  const chunkR = z.chunkBandPct / 100;
  const sliceR = z.sliceBandPct / 100;
  const shankR = z.shankBandPct / 100;
  const hookR = z.hookBandPct / 100;

  const r = Math.sqrt(x * x + y * y);
  let region: OutcomeRegion;
  let label: ShotLabel;
  let severity: number;

  // --- Bands, in precedence order (strict > / <: exact thresholds fall through) ---
  if (y > missR) {
    region = 'miss';
    label = 'MISS';
    severity = 0; // flat region
  } else if (x > shankR) {
    region = 'shank';
    label = 'SHANK';
    severity = smoothstep01(progress(x, shankR, 1)); // band entry → rim (nothing lies beyond the shank band)
  } else if (y > topR) {
    region = 'top';
    label = 'TOP';
    // Band entry → the MISS threshold: severity 1.0 is the worst TOP reachable
    // before MISS takes over (y > missR), so the table's worst values are exact
    // at the precedence handover (M3 review ruling, PLAN §6.2).
    severity = smoothstep01(progress(y, topR, missR));
  } else if (y < -chunkR) {
    region = 'chunk';
    label = 'CHUNK';
    severity = smoothstep01(progress(-y, chunkR, 1));
  } else if (x < -hookR) {
    region = 'hook';
    label = 'HOOK';
    severity = smoothstep01(progress(-x, hookR, 1));
  } else if (x > sliceR) {
    region = 'slice';
    label = 'SLICE';
    // Band entry → the SHANK threshold (SHANK takes over beyond it) — same
    // ruling as the top band: severity 1.0 = worst SLICE actually reachable.
    severity = smoothstep01(progress(x, sliceR, shankR));
  } else if (r <= perfectR) {
    // --- Rings (≤: an exact threshold resolves to the inner, milder zone) ---
    region = 'perfect';
    label = 'PERFECT';
    severity = 0; // flat region — deterministic 100% / 100%
  } else if (r <= goodR) {
    region = 'good';
    label = 'GOOD';
    severity = smoothstep01(progress(r, perfectR, goodR)); // sweet-spot edge → good-ring edge
  } else if (Math.abs(y) > Math.abs(x)) {
    // --- Outside the good ring, no band: dominant flaw (|y| > |x| ⇒ vertical) ---
    if (y > 0) {
      region = 'thin';
      label = 'TOP';
      severity = smoothstep01(progress(y, goodR, topR)); // good ring → top-band entry
    } else {
      region = 'highFace';
      label = 'CHUNK';
      severity = smoothstep01(progress(-y, goodR, chunkR)); // good ring → chunk-band entry
    }
  } else if (x < 0) {
    region = 'toe';
    label = 'HOOK';
    severity = smoothstep01(progress(-x, goodR, hookR)); // good ring → hook-band entry
  } else {
    region = 'heel';
    label = 'SLICE';
    severity = smoothstep01(progress(x, goodR, sliceR)); // good ring → slice-band entry
  }

  // --- Table lookup: pair = [region entry, worst point]; smoothstepped severity blends ---
  const shape = config.outcomes[region];
  const carryPct = lerp(shape.carryPct[0], shape.carryPct[1], severity);
  const apexPct = lerp(shape.apexPct[0], shape.apexPct[1], severity);
  const club = activeClub();

  return {
    region,
    label,
    severity,
    carryPct,
    apexPct,
    carryM: (club.maxCarryM * carryPct) / 100,
    apexM: (club.maxApexM * apexPct) / 100,
  };
}

// ---------------------------------------------------------------------------
// Test harness fixtures (`?zone=<name>`, PLAN §9 / §12)
// ---------------------------------------------------------------------------

export interface ZoneFixture {
  /** Canonical fixture name (the outcome-table region key, lower-cased). */
  readonly name: string;
  /** Forced final crosshair position, ring-radius units. */
  readonly x: number;
  readonly y: number;
  /** Region + label this point must classify to. */
  readonly region: OutcomeRegion;
  readonly label: ShotLabel;
}

/**
 * Representative final position per region. The 8 shot labels are accepted as
 * aliases (they map to the band/region fixture that produces them: `?zone=top`
 * ⇒ the TOP band point, `?zone=slice` ⇒ SLICE band, etc.).
 *
 * Deviations from the suggested list in the M3 brief (documented in the report):
 *   - `heel` is (0.5, 0) not (0.3, 0): with decision #6 `goodRadiusPct` = 36.4,
 *     r = 0.3 lies INSIDE the good ring and would label GOOD;
 *   - `toe` is (−0.5, 0) not (−0.3, 0) for the same reason.
 * (0.5, 0) is inside the heel/toe graded regions (0.364 < 0.5 ≤ 0.62), so both
 * exercise a non-degenerate mid-severity graded outcome.
 */
const ZONE_FIXTURES: readonly ZoneFixture[] = [
  { name: 'perfect', x: 0, y: 0, region: 'perfect', label: 'PERFECT' },
  { name: 'good', x: 0.2, y: 0, region: 'good', label: 'GOOD' },
  { name: 'thin', x: 0, y: 0.4, region: 'thin', label: 'TOP' },
  { name: 'top', x: 0, y: 0.8, region: 'top', label: 'TOP' },
  { name: 'miss', x: 0, y: 0.96, region: 'miss', label: 'MISS' },
  { name: 'highface', x: 0, y: -0.4, region: 'highFace', label: 'CHUNK' },
  { name: 'chunk', x: 0, y: -0.9, region: 'chunk', label: 'CHUNK' },
  { name: 'heel', x: 0.5, y: 0, region: 'heel', label: 'SLICE' },
  { name: 'slice', x: 0.75, y: 0, region: 'slice', label: 'SLICE' },
  { name: 'shank', x: 0.93, y: 0, region: 'shank', label: 'SHANK' },
  { name: 'toe', x: -0.5, y: 0, region: 'toe', label: 'HOOK' },
  { name: 'hook', x: -0.75, y: 0, region: 'hook', label: 'HOOK' },
];

/** Lower-cases, trims and drops separators so `high-face`, `high_face`, `HighFace` all match. */
function normaliseZoneKey(name: string): string {
  return name.trim().toLowerCase().replace(/[\s_-]+/g, '');
}

/**
 * Resolves a `?zone=` / `config.debug.forceZone` name to its fixture, or null
 * when the name is unknown. Accepts the 12 region names and the 8 label names
 * (labels resolve to their band / representative region fixture).
 */
export function resolveZoneFixture(name: string): ZoneFixture | null {
  const key = normaliseZoneKey(name);
  for (const fixture of ZONE_FIXTURES) {
    if (normaliseZoneKey(fixture.name) === key) return fixture;
  }
  for (const fixture of ZONE_FIXTURES) {
    if (fixture.name === 'good' || fixture.name === 'perfect') continue; // same key as their label already
    if (fixture.label.toLowerCase() === key) return fixture;
  }
  return null;
}

/** Read-only view of every fixture (for tests / tooling). */
export const zoneFixtures: readonly ZoneFixture[] = ZONE_FIXTURES;
