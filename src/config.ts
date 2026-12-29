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
  /** Near clip plane, metres (the ball is framed ~0.6 m away, so this stays small). */
  nearM: number;
  /** Far clip plane, metres (fog hides everything long before this). */
  farM: number;
  /**
   * Tee framing (M1 applies it; camera is static in M1).
   * The ball is centred when `lookAt` points at the ball's centre on the tee:
   * y = scene.tee.heightM − scene.tee.seatDepthM + scene.ball.radiusM.
   */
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

/** Look of the 3D stage: fog, toon lighting, field, ball, tee, blob shadow (PLAN.md §3, §13). */
export interface SceneConfig {
  /** Black linear fog that dissolves the field into the void. */
  fog: {
    /** Distance from the camera where fog starts, metres. */
    nearM: number;
    /** Distance from the camera where geometry is fully black, metres. */
    farM: number;
  };
  /** Toon lighting rig: hemisphere fill + one key light. No shadow maps (PLAN.md §3). */
  light: {
    /** Number of hard bands in the toon gradient map. */
    toonSteps: number;
    /** Brightness (0–1) of the darkest toon band. */
    toonShadeFloor: number;
    /** Hemisphere fill colour coming from above (CSS hex, sRGB). */
    hemiSkyColor: string;
    /** Hemisphere fill colour bouncing from below (CSS hex, sRGB). */
    hemiGroundColor: string;
    /** Hemisphere fill intensity. */
    hemiIntensity: number;
    /** Key light colour (CSS hex, sRGB). */
    sunColor: string;
    /** Key light intensity. */
    sunIntensity: number;
    /** Key light position relative to the ball, metres (only the direction matters). */
    sunPosition: Vec3;
  };
  /** Ground plane: pastel green with mowing stripes (PLAN.md §3, §13). */
  ground: {
    /** Side length of the square ground plane, metres; fog hides the edges. */
    sizeM: number;
    /** Width of one mowing stripe, metres. */
    stripeWidthM: number;
    /** Stripe direction on the ground, degrees (0 = stripes run downrange, along −Z). */
    stripeAngleDeg: number;
    /** Pastel green A (CSS hex, sRGB). */
    stripeColorA: string;
    /** Pastel green B (CSS hex, sRGB) — close to A. */
    stripeColorB: string;
  };
  /** The ball at real scale (PLAN.md §13). */
  ball: {
    /** Ball radius, metres (43 mm diameter ⇒ 0.0215 m). */
    radiusM: number;
    /** Ball base colour (CSS hex, sRGB). */
    color: string;
    /** How dark the dimples are drawn, 0 (invisible) … 1 (black). */
    dimpleStrength: number;
    /** Dimples around the equator. */
    dimpleColumns: number;
    /** Dimple rows from pole to pole. */
    dimpleRows: number;
  };
  /** The tee the ball sits on. */
  tee: {
    /** Height of the tee rim above the ground, metres. */
    heightM: number;
    /** Outer radius of the flared cup at the rim, metres. */
    cupRadiusM: number;
    /** Height of the flared cup, metres. */
    cupHeightM: number;
    /** How deep the ball sits inside the cup, metres. */
    seatDepthM: number;
    /** Tee colour (CSS hex, sRGB). */
    color: string;
  };
  /** Soft blob shadow on the ground under the ball (no shadow maps, PLAN.md §3). */
  shadow: {
    /** Radius of the blob on the ground, metres. */
    radiusM: number;
    /** Peak darkness under the ball, 0–1. */
    opacity: number;
  };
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
  scene: SceneConfig;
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
    goodRadiusPct: 36.4, // decision #6 (§14): whole ball = good — 30.0 → 36.4 so the good ring equals the ball silhouette at rings radiusMultiple 2.75 (relation: goodRadiusPct = 100 / radiusMultiple)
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
    nearM: 0.05, // chosen default: ball is framed ~0.59 m away, so the near plane can sit close
    farM: 300, // chosen default: well past the fog-far distance; keeps depth precision high
    initial: {
      // M1 framing (replaces the PLAN §7 first guess [0, 1.5, 5.2] / [0, 0.9, -8] / 52°,
      // which put the 43 mm ball at ~8 px): a long-ish 34° lens ~0.59 m behind and above
      // the teed ball, pitched ~20° down so the ball spans ~12% of the viewport height
      // (centre-frame, room for the M2 target rings around it) and the striped field
      // sweeps away behind it into the fog.
      pos: [0, 0.25, 0.55],
      lookAt: [0, 0.0475, 0], // ball centre = tee.heightM − tee.seatDepthM + ball.radiusM
      fov: 34,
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

  scene: {
    fog: {
      nearM: 0.65, // chosen default: field starts dissolving just behind the ball's base
      farM: 2.9, // chosen default: fully black in the upper field, well before the horizon
    },
    light: {
      toonSteps: 3, // chosen default: dark / mid / lit bands
      toonShadeFloor: 0.35, // chosen default: darkest band sits at 35% of full key light
      hemiSkyColor: '#e6f4ff', // chosen default: pale cool sky fill
      hemiGroundColor: '#74b884', // chosen default: soft green bounce from the turf
      hemiIntensity: 0.9, // chosen default: ≈0.29 of the π-divided lighting budget
      sunColor: '#fffdf6', // chosen default: warm white key light
      sunIntensity: 2.6, // chosen default: with hemi 0.9 this lands fully lit surfaces at ≈1.0
      sunPosition: [1.4, 2.2, 1.5], // chosen default: upper right, slightly in front of the ball
    },
    ground: {
      sizeM: 300, // chosen default: edges are far beyond fog-far in every direction
      stripeWidthM: 0.12, // chosen default: chunky cartoon stripes from foreground to mid-field
      stripeAngleDeg: 0, // chosen default: stripes run straight downrange
      stripeColorA: '#a3e4a1', // chosen default: pastel green A
      stripeColorB: '#96d995', // chosen default: pastel green B (close to A)
    },
    ball: {
      radiusM: 0.0215, // PLAN default (§13): 43 mm diameter, real scale
      color: '#f8f8f2', // chosen default: warm white so the lit band doesn't clip
      dimpleStrength: 0.16, // chosen default: cartoon-subtle grey dimples
      dimpleColumns: 14, // chosen default: dimples around the equator
      dimpleRows: 8, // chosen default: dimple rows pole to pole
    },
    tee: {
      heightM: 0.03, // chosen default: chunky cartoon tee, ~1.4 ball radii tall
      cupRadiusM: 0.0135, // chosen default: flares just past the ball's waist at the rim
      cupHeightM: 0.009, // chosen default: flared cup takes the top third of the tee
      seatDepthM: 0.004, // chosen default: ball sinks 4 mm into the cup
      color: '#fdf3dd', // chosen default: warm cream
    },
    shadow: {
      radiusM: 0.055, // chosen default: ~2.5 ball radii, soft grounding blob
      opacity: 0.42, // chosen default: subtle darkening of the turf
    },
  },

  debug: {
    overlay: false, // PLAN default (§9); ?debug=1 turns it on
    // seed / forceZone are omitted here (undefined) — set via ?seed=… / ?zone=… (M3+).
  },
};
