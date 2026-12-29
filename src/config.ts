/**
 * Golf Hackers — ALL tunables in one typed file (PLAN.md §9).
 *
 * Handoff rule (PLAN.md §11): every gameplay / tuning number comes from here —
 * no magic numbers in code. If you change a value, name the key(s) and their
 * old → new values in the commit message.
 *
 * Provenance of each number:
 *   - "PLAN default"   — value stated in PLAN.md (§6–§9, §13).
 *   - "chosen default" — PLAN.md names the key but gives no number; the value
 *                        below is a first guess so the config is complete and
 *                        loadable. Tune by eye (PLAN.md §7, §11).
 */

/**
 * World-space vector in metres.
 * +X = right, +Y = up, −Z = downrange (camera sits behind the ball at +Z).
 */
export type Vec3 = readonly [x: number, y: number, z: number];

export interface ClubConfig {
  /** Short id used by `activeClubId` and future club selection, e.g. '7i'. */
  id: string;
  /** Display name, e.g. '7 Iron'. */
  name: string;
  /** Perfect-shot carry, metres. */
  maxCarryM: number;
  /** Perfect-shot apex, metres. */
  maxApexM: number;
  /** Base deceleration while the ball rolls on the ground, m/s² (M4 scales it per outcome). */
  rollFriction: number;
}

/** All values are % of the target-ring radius, one decimal (PLAN.md §6.1). */
export interface ZonesConfig {
  /** Sweet spot: r ≤ perfectRadiusPct ⇒ PERFECT. */
  perfectRadiusPct: number;
  /** Good ring: r ≤ goodRadiusPct ⇒ GOOD. */
  goodRadiusPct: number;
  /** Thin/top band: y > topBandPct (strict >) ⇒ TOP. */
  topBandPct: number;
  /** Whiff band: y > missBandPct ⇒ MISS (no ball flight). */
  missBandPct: number;
  /** Fat/chunk band: y < −chunkBandPct ⇒ CHUNK. */
  chunkBandPct: number;
  /** Heel/slice band: x > sliceBandPct ⇒ SLICE. */
  sliceBandPct: number;
  /** Hosel/shank band: x > shankBandPct ⇒ SHANK. */
  shankBandPct: number;
  /** Toe/hook band: x < −hookBandPct ⇒ HOOK. */
  hookBandPct: number;
}

export interface SwingConfig {
  /** How long the crosshair minigame lasts, seconds. */
  timerSeconds: number;
  /** Acceleration applied by held keys / drag, radii/s². */
  inputForce: number;
  /** Scale of the layered-sine drift wander, radii/s². */
  driftStrength: number;
  /** Base frequency of the layered-sine drift noise, Hz. */
  driftFrequency: number;
  /** Per-second velocity damping: v *= exp(−damping · dt). */
  damping: number;
  /** Random start annulus, inner radius, % of ring radius. */
  startRadiusMinPct: number;
  /** Random start annulus, outer radius, % of ring radius. */
  startRadiusMaxPct: number;
}

export interface CameraConfig {
  /** Tee framing (M1 applies it). */
  initial: { pos: Vec3; lookAt: Vec3; fov: number };
  /** Drone chase while the ball flies (M6). */
  follow: {
    /** Wait this long after impact before the camera starts moving, seconds. */
    delaySeconds: number;
    /** Chase target = ball position + offset (behind / above). */
    offset: Vec3;
    /** Damped-lerp stiffness for camera position, 1/s. */
    posStiffness: number;
    /** Damped-lerp stiffness for the look-at target, 1/s. */
    lookStiffness: number;
    /** FOV eased to this while following, degrees. */
    flightFov: number;
  };
  /** Animated return to the tee framing after RESULT (M6). */
  flyBack: { seconds: number; easing: 'inOutCubic' };
  /** Static CSS vignette overlay (M1). */
  vignette: { strength: number };
}

export interface AnimConfig {
  /** Club-face sweep duration at impact, ms (M5). */
  clubSwingMs: number;
  /** Ring impact flash duration, ms (M5). */
  impactFlashMs: number;
  /** Shot-label pop-in duration, ms (M7). */
  labelPopMs: number;
  /** Counter smoothing rate (damped lerp), 1/s (M4). */
  counterLerp: number;
  /** How long the RESULT label + numbers hold, seconds (M7). */
  resultHoldSeconds: number;
  /** Ball flight trail (M4). */
  trail: {
    /** Number of pooled trail points. */
    points: number;
    /** Time for the trail tail to fade out, seconds. */
    fadeSeconds: number;
  };
}

export interface PhysicsConfig {
  /** Gravity, m/s². */
  gravity: number;
  /** Start-direction bulge, degrees per unit of lateral (x) crosshair offset. */
  bulgeDegPerRadius: number;
  /** Lateral in-flight acceleration per unit of curve severity, m/s². */
  curveAccelPerRadius: number;
  /** ± variance applied to carry/apex on non-PERFECT shots, percent. */
  mistakeNoisePct: number;
}

export interface GameConfig {
  /** Club table — starts with one entry: 7 Iron. */
  clubs: ClubConfig[];
  /** Id of the club in play (must match a `clubs[].id`). */
  activeClubId: string;
  zones: ZonesConfig;
  swing: SwingConfig;
  camera: CameraConfig;
  anim: AnimConfig;
  physics: PhysicsConfig;
  /**
   * `overlay` is OR-ed with the `?debug=1` URL override.
   * `seed` / `forceZone` mirror `?seed=` / `?zone=` (behaviour lands with M3+).
   */
  debug: { overlay: boolean; seed?: number; forceZone?: string };
}

export const config: GameConfig = {
  clubs: [
    {
      id: '7i',
      name: '7 Iron',
      maxCarryM: 160, // PLAN default (§6.3, §13)
      maxApexM: 30, // PLAN default (§6.3, §13)
      // chosen default: m/s². PLAN §6.3 rolls at horizontal landing speed; a perfect
      // 7-iron lands at ≈32 m/s, so 30 m/s² gives ≈17 m of roll before per-outcome scaling.
      rollFriction: 30,
    },
  ],
  activeClubId: '7i',

  zones: {
    perfectRadiusPct: 8.0, // PLAN default (§6.1)
    goodRadiusPct: 30.0, // PLAN default (§6.1)
    topBandPct: 70.0, // PLAN default (§6.1)
    missBandPct: 92.0, // PLAN default (§6.1)
    chunkBandPct: 85.0, // PLAN default (§6.1)
    sliceBandPct: 62.0, // PLAN default (§6.1)
    shankBandPct: 88.0, // PLAN default (§6.1)
    hookBandPct: 62.0, // PLAN default (§6.1)
  },

  swing: {
    timerSeconds: 3.5, // PLAN default (§6.1 / §9)
    inputForce: 2.5, // chosen default: radii/s² — with damping 2.0, ~0.7 radii of travel per second of held input
    driftStrength: 0.9, // chosen default: radii/s² — ~36% of inputForce, a real nuisance but heritable
    driftFrequency: 0.45, // chosen default: Hz — base frequency of the three-sine drift per axis
    damping: 2.0, // chosen default: 1/s — snappy response, settles quickly
    startRadiusMinPct: 40.0, // PLAN default (§6.1)
    startRadiusMaxPct: 80.0, // PLAN default (§6.1)
  },

  camera: {
    initial: {
      pos: [0, 1.5, 5.2], // PLAN default (§7)
      lookAt: [0, 0.9, -8], // PLAN default (§7)
      fov: 52, // PLAN default (§7)
    },
    follow: {
      delaySeconds: 0.45, // PLAN default (§7)
      offset: [0, 3.5, 10], // PLAN default (§7)
      posStiffness: 3.0, // PLAN default (§7)
      lookStiffness: 4.5, // PLAN default (§7)
      flightFov: 55, // PLAN default (§7)
    },
    flyBack: {
      seconds: 1.5, // PLAN default (§7: ~1.5 s)
      easing: 'inOutCubic', // PLAN default (§9)
    },
    vignette: {
      strength: 0.35, // PLAN default (§7)
    },
  },

  anim: {
    clubSwingMs: 220, // PLAN default (§9)
    impactFlashMs: 120, // PLAN default (§9)
    labelPopMs: 250, // PLAN default (§9)
    counterLerp: 8, // PLAN default (§9)
    resultHoldSeconds: 2.2, // PLAN default (§4 / §9)
    trail: {
      points: 96, // PLAN default (§9)
      fadeSeconds: 1.2, // PLAN default (§9)
    },
  },

  physics: {
    gravity: 9.81, // PLAN default (§9)
    bulgeDegPerRadius: 8.0, // chosen default: matches the §6.2 table — heel/toe start 0→±8° at the rim
    curveAccelPerRadius: 3.5, // chosen default: m/s² per unit severity — ≈40 m of bend at full severity on a 7-iron flight
    mistakeNoisePct: 2, // PLAN default (§6.3 / §9)
  },

  debug: {
    overlay: false, // PLAN default (§9); ?debug=1 turns it on
    // seed / forceZone are omitted here (undefined) — set via ?seed=… / ?zone=… (M3+).
  },
};
