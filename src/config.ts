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
  /**
   * Dead-straight zone (M7.5, PLAN §6.3): r ≤ trueCentrePct gets zero angle
   * scatter and draws no scatter uniform — only shots outside it wander.
   */
  trueCentrePct: number;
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

/**
 * Layered-sine drift (PLAN §5: "3 sines, random phases per shot, driftFrequency,
 * scaled by driftStrength"). Per axis the drift acceleration is
 *   driftStrength · Σ_k weights[k] · sin(2π · driftFrequency · freqMultipliers[k] · t + phase_k)
 * with one random phase per layer per axis drawn at each swing start.
 */
export interface DriftLayersConfig {
  /** Frequency multipliers of the 3 sine layers relative to `driftFrequency` (layer 0 uses the base frequency). */
  freqMultipliers: readonly [number, number, number];
  /** Relative weight of each layer. Kept summing to 1 so peak |drift| per axis ≈ driftStrength. */
  weights: readonly [number, number, number];
}

export interface SwingConfig {
  /** How long the crosshair minigame lasts, seconds. */
  timerSeconds: number;
  /** Final seconds of the timer in which the bar pulses (PLAN §5). */
  timerPulseSeconds: number;
  /** Acceleration applied by held keys / drag, radii/s². */
  inputForce: number;
  /** Scale of the layered-sine drift wander, radii/s². */
  driftStrength: number;
  /** Base frequency of the layered-sine drift noise, Hz. */
  driftFrequency: number;
  /** Shape of the 3-sine drift per axis (M3). */
  driftLayers: DriftLayersConfig;
  /** Per-second velocity damping: v *= exp(−damping · dt). */
  damping: number;
  /** Fixed simulation substep rate for the crosshair dynamics, Hz (PLAN §5: 120). */
  substepHz: number;
  /** Random start annulus, inner radius, % of ring radius. */
  startRadiusMinPct: number;
  /** Random start annulus, outer radius, % of ring radius. */
  startRadiusMaxPct: number;
}

/** A stroked ring: core line plus an optional dark outline on both sides for contrast on the pastel field. */
export interface RingStrokeConfig {
  /** Core line width, metres (world scale, so it stays proportional to the ball at any viewport). */
  widthM: number;
  /** Core colour (CSS hex, sRGB). */
  color: string;
  /** Core opacity, 0–1. */
  opacity: number;
  /** Dark outline added on each side of the core, metres (0 = no outline). */
  outlineM: number;
  /** Outline colour (CSS hex, sRGB). */
  outlineColor: string;
  /** Outline opacity, 0–1. */
  outlineOpacity: number;
  /**
   * M8: soft glow band hugging the core line (Gaussian falloff, sigma = glowM / 2.5),
   * metres (0 = no glow). Tinted with the flash colour at impact like the core.
   */
  glowM: number;
  /** M8: peak opacity of the glow band, 0–1. */
  glowOpacity: number;
}

/** Target rings around the teed ball (PLAN.md §5, §8; decision #6). */
export interface RingsConfig {
  /**
   * Target-ring radius as a multiple of the ball radius (PLAN §5 M1 finding: 2.75).
   * Decision #6 relation: keep `zones.goodRadiusPct = 100 / radiusMultiple` so the
   * good zone stays exactly the ball's silhouette.
   */
  radiusMultiple: number;
  /** Outer edge ring — the target boundary the aiming marker is hard-clamped inside. */
  edge: RingStrokeConfig;
  /** Faint confirmation halo just beyond the ball silhouette (decision #6: the ball edge IS the good zone). */
  goodHalo: {
    /** Draw the halo at all; false lets the ball edge speak for itself. */
    enabled: boolean;
    /** Halo centre radius, % of ring radius (sits just outside `zones.goodRadiusPct` ≈ the ball silhouette). */
    radiusPct: number;
    /** Visible halo thickness (soft Gaussian falloff, sigma = widthM / 2.5), metres. */
    widthM: number;
    /** Halo colour (CSS hex, sRGB). */
    color: string;
    /** Peak halo opacity, 0–1. */
    opacity: number;
  };
  // M4.5: the sweet-spot ring is deliberately NOT drawn any more (PLAN §5 — the perfect zone is a
  // hidden zone, discoverable by reward only; `zones.perfectRadiusPct` still classifies PERFECT).
  // The old `rings.sweetSpot.*` keys were removed: widthM, color, opacity, outlineM, outlineColor, outlineOpacity.
}

/**
 * Aiming marker (M4.5 redesign — replaces the M2 four-arm reticle and its velocity
 * tilt with a round, glowing "impact marker": PLAN §5, §8). A white-hot core disc
 * inside a soft radial glow that breathes gently; round, so it has no orientation
 * and needs no tilt. All sizes are metres at the tee framing (converted to
 * ring-radius units by the view, so they scale with the viewport like the ball).
 */
export interface MarkerConfig {
  /** Radius of the white-hot core disc, metres. */
  coreRadiusM: number;
  /** Outer radius of the soft radial glow around the core, metres (also sizes the marker quad). */
  glowRadiusM: number;
  /**
   * Glow colour (CSS hex, sRGB): red by default, distinct from SHANK's pink-red
   * '#ff5c7a'. One-key alternative: the former sweet-spot orange '#ffb020' if red
   * is not preferred after seeing it live.
   */
  color: string;
  /**
   * Core colour (CSS hex, sRGB) — white-hot, so every dark background the marker
   * crosses reads: white core on the pastel-green field and the black void, and the
   * white core reads on the white ball too (the glow tints the ball around it, and
   * the white core keeps the marker legible for red-green colour-blind players).
   */
  coreColor: string;
  /** Opacity of the white-hot core, 0–1. */
  coreOpacity: number;
  /** Peak opacity of the glow (at the centre; it falls off radially to 0 at `glowRadiusM`), 0–1. */
  glowOpacity: number;
  /** Breathing-pulse rate, Hz (full cycles per second; 0 = steady glow). */
  pulseHz: number;
  /**
   * Breathing-pulse amplitude, 0–1: fraction by which the glow radius, the glow
   * brightness (× 0.6) and the core radius (× 0.6) swell and ebb around their
   * configured values (0 = no pulse). Free-running sin clock advanced by dt.
   */
  pulseAmplitude: number;
}

/**
 * Club & impact animation (M5, PLAN §3 / §8 / §10 / §13) — the look of the club
 * head + fading shaft stub and the sweep/follow-through choreography. The
 * timing of the sweep-in itself is `anim.clubSwingMs`; the ring flash and label
 * pop use `anim.impactFlashMs` / `anim.labelPopMs`.
 *
 * Geometry frame (view/club.ts): the club's local origin is the FACE CENTRE;
 * the face plane is local XY (width × height) with its normal pointing
 * downrange (−Z at contact), the back of the head runs toward the camera (+Z),
 * +X is the toe (right from the behind-ball camera) and −X the heel/hosel side
 * (PLAN §13: hosel on the lower-left of the clubhead from the behind-ball view).
 *
 * Sweep space: the camera-parallel target frame of the aiming rig through the
 * teed ball — x right, y up (in ring-radius units: 1 = `rings.radiusMultiple` ×
 * `scene.ball.radiusM`), z toward the camera in metres. The face centre starts
 * at (entryXRingRadii, entryYRingRadii) + `entryDepthM` toward the camera —
 * below the bottom of the tee framing — and arrives EXACTLY at the marker's
 * final position (x, y, z = 0) at contact: the impact geometry made visible
 * (marker high ⇒ club centre high ⇒ thin/top; top rim ⇒ whiff; bottom rim ⇒
 * ground-first chunk).
 */
export interface ClubSwingConfig {
  /** Chunky faceted club head (octagonal beveled slab, low-poly toon). */
  head: {
    /** Face width (heel → toe, local X), metres. */
    widthM: number;
    /** Face height (sole → top line, local Y), metres. */
    heightM: number;
    /** Head depth from the face plane (z = 0) back toward the camera (+Z), metres. */
    thicknessM: number;
    /** Corner chamfer of the octagonal outline, % of `heightM` (chunky cut corners). */
    chamferPct: number;
    /** Bevel size on the front/back edges of the slab, metres. */
    bevelM: number;
    /** Main head colour (CSS hex, sRGB). */
    color: string;
    /** Raised back-pad colour — the face of the head the camera actually sees (CSS hex, sRGB). */
    backColor: string;
    /** Back pad width, % of `widthM`. */
    backWidthPct: number;
    /** Back pad height, % of `heightM`. */
    backHeightPct: number;
    /** How far the back pad stands proud of the head's back face, metres. */
    backDepthM: number;
    /**
     * M8: baked vertex-colour AO in the head's concavities (PLAN §11: baked AO only, no
     * screen-space pass). 0–1: darkens the sole edge and the back-face seam where the
     * raised pad sinks into the body. 0 = no baked AO.
     */
    aoStrength: number;
    /** Whole-club roll about the view axis in the square (contact) pose, degrees (+ = toe up). */
    tiltDeg: number;
  };
  /** Hosel: the short faceted neck joining the head's lower-left (heel) corner to the shaft. */
  hosel: {
    /** Hosel length along the shaft axis, metres. */
    lengthM: number;
    /** Hosel radius at the head, metres. */
    radiusM: number;
    /** Hosel colour (CSS hex, sRGB). */
    color: string;
  };
  /** Shaft stub: a faceted cylinder that fades out about halfway up (vertex-alpha gradient, no post-processing). */
  shaft: {
    /** Stub length measured from the top of the hosel along the shaft axis, metres. */
    lengthM: number;
    /** Shaft radius, metres. */
    radiusM: number;
    /** Shaft colour (CSS hex, sRGB). */
    color: string;
    /** Fraction of the stub (from the hosel, %) that stays fully opaque; the alpha then eases to 0 at the tip. */
    fadeStartPct: number;
    /** Lean of the shaft from vertical toward the heel side (−X), degrees (the shaft rises up-left). */
    leanLeftDeg: number;
    /** Lean of the shaft from vertical toward the camera (+Z), degrees. */
    leanForwardDeg: number;
  };
  /** Sweep-in: entry pose below the screen → the marker's final position over `anim.clubSwingMs`. */
  sweep: {
    /** Face-centre entry X in the target frame, ring-radius units (relative to the ball centre). */
    entryXRingRadii: number;
    /** Face-centre entry Y in the target frame, ring-radius units (well below the bottom of the tee framing). */
    entryYRingRadii: number;
    /** Entry depth toward the camera (closer than the target plane), metres. */
    entryDepthM: number;
    /** Entry rotation offsets (degrees) relative to the square contact pose; all decay to 0 at contact. */
    entryRollDeg: number;
    entryYawDeg: number;
    entryPitchDeg: number;
    /** Sweep-in easing over 0 → 1: 'inQuad' (t²) or 'inCubic' (t³) — accelerating like a real downswing, full speed at contact. */
    easing: 'inQuad' | 'inCubic';
  };
  /** Follow-through: after contact the club carries on down the line, decelerating, away from the camera. */
  follow: {
    /** Follow-through travel duration after contact, ms (decelerating ease-out). */
    ms: number;
    /** Follow-through offset from the contact point in the target frame, ring-radius units (−X = left, +Y = up). */
    offsetXRingRadii: number;
    offsetYRingRadii: number;
    /** Follow-through depth away from the camera (downrange), metres. */
    awayM: number;
    /** Rotation offsets (degrees) reached at the end of the follow-through travel (from the square contact pose). */
    rollDeg: number;
    yawDeg: number;
    pitchDeg: number;
    /** Follow-through easing: 'outQuad' (1−(1−t)²) or 'outCubic' (1−(1−t)³). */
    easing: 'outQuad' | 'outCubic';
  };
  /** Whole-club fade-out after contact, ms (smoothstep alpha 1 → 0 starting at the contact instant; 0 = gone at contact). */
  fadeMs: number;
}

/** Relative-drag pointer steering (decision #3). */
export interface InputConfig {
  /** Drag speed that maps to full-strength steering (input vector magnitude 1), CSS px/s. */
  dragFullForcePxPerSec: number;
  /** One-pole smoothing rate for the drag input vector, 1/s (higher = snappier, lower = smoother). */
  dragSmoothing: number;
}

/** The eight shot labels shown by the UI (PLAN.md §8). */
export type ShotLabel = 'PERFECT' | 'GOOD' | 'TOP' | 'CHUNK' | 'SLICE' | 'HOOK' | 'SHANK' | 'MISS';

/** Timer bar colours (M3). Size / position offsets are CSS; the anchor point is the projected ring bottom. */
export interface TimerBarUiConfig {
  /** Fill colour while the timer drains normally (CSS hex, sRGB). */
  fillColor: string;
  /** Fill colour while pulsing in the final `swing.timerPulseSeconds` (CSS hex, sRGB). */
  pulseColor: string;
}

/** HTML overlay UI (PLAN.md §8). Layout and sizes are CSS; these are the tunables shared with config. */
export interface UiConfig {
  /** Fill colour of arrow-key caps while their direction is active (CSS hex, sRGB). */
  indicatorActiveColor: string;
  /** Hint shown instead of the arrow cluster on touch / coarse-pointer devices. */
  touchHint: string;
  /** Colour per shot label (M3): the big word shown at timeout is painted in its label's colour. */
  labelColors: Readonly<Record<ShotLabel, string>>;
  /**
   * READY prompt on touch / coarse-pointer devices (PLAN §4). Selected by the same
   * `(hover: none) and (pointer: coarse)` media query M2 uses to swap the arrow
   * cluster for the touch hint, and swapped live if the device mode changes.
   */
  readyPromptTouch: string;
  /** READY prompt on mouse / keyboard devices (PLAN §4). Never mentions any specific key (R-restart is hidden). */
  readyPromptKey: string;
  /**
   * M9 HOLED flourish label (the hole-out moment: the shot label's text swaps to
   * this in the gold treatment, reusing the label system — PLAN §10 M9).
   */
  holedLabel: string;
  /** M9 HOLED flourish colour (CSS hex, sRGB) — the same gold family as PERFECT. */
  holedColor: string;
  /**
   * M9.6 BUNKER flourish label: when the ball comes to rest in a fairway bunker
   * the shot label's text swaps to this in the sand treatment (same pattern as
   * HOLED — the same element, persisting through RESULT → FLY-BACK).
   */
  bunkerLabel: string;
  /** M9.6 BUNKER flourish colour (CSS hex, sRGB) — sand, matching scene.bunkers.sandColor. */
  bunkerColor: string;
  /** Timer bar colours (M3). */
  timerBar: TimerBarUiConfig;
}

/**
 * Arc debug view (M4.5; kept as a permanent optional analysis view by user decision —
 * PLAN §7 "Arc debug view"). OFF by default since M6: the drone follow
 * (`camera.follow`) is the default flight camera. When enabled (this flag or `?arc=1`)
 * the flight camera does exactly the M4.5 behaviour: the camera stays at `initial.pos`
 * and re-aims ONCE (eased pan/zoom) at the predicted flight arc, so the white trail
 * reads on the black void through FLIGHT → ROLL → RESULT. Tee fog throughout, instant
 * cut back to the tee framing at READY; MISS never re-aims; SWING is untouched. The
 * two flight cameras are mutually exclusive: with this view active the drone chase,
 * flight fog blend and animated fly-back do not run.
 */
export interface ArcPreviewConfig {
  /**
   * Master switch (default false since M6 — superseded as the DEFAULT flight camera by
   * the drone follow, not removed): false = drone follow; true = arc debug view.
   * `?arc=1` forces it on for a session without editing this file.
   */
  enabled: boolean;
  /** Narrowest vertical FOV the arc framing may use, degrees (never narrower than the tee fov, 34°). */
  fovMinDeg: number;
  /**
   * Widest vertical FOV the arc framing may use, degrees. If the full arc needs more,
   * the aim is re-centred on the apex + descent + landing and the earliest climb is
   * cropped (keeps the important half of the arc framed).
   */
  fovMaxDeg: number;
  /**
   * Headroom around the projected arc bounds, percent: the required half-frame tangent
   * is scaled by (1 + marginPct / 100), so the sampled arc fills at most ~1/(1 + margin)
   * of each frame half-size (≈ 89% at 12%).
   */
  marginPct: number;
  /** Eased tee → arc pan/zoom duration at FLIGHT enter, ms (0 = instant snap). Arc → tee at READY is always an instant cut. */
  transitionMs: number;
  /** Easing curve of the tee → arc transition (M4.5 implements 'inOutCubic', the same curve as camera.flyBack). */
  easing: 'inOutCubic';
  /**
   * Flight times before this (seconds after launch) do not bound the frame: the launch
   * moment sits at an extreme close camera angle and would blow up the span. If the
   * whole flight is shorter than this, sampling starts at launch instead.
   */
  skipFirstSeconds: number;
  /**
   * Number of closed-form flight samples from `skipFirstSeconds` to the landing time,
   * inclusive of both ends (the exact apex point is always added on top). 24–32 keeps
   * the angular envelope within a few tenths of a degree.
   */
  sampleCount: number;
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
  /** Arc debug view (M4.5; optional analysis view, default OFF since M6 — see ArcPreviewConfig). */
  arcPreview: ArcPreviewConfig;
  /** Drone chase while the ball flies (M6 — the default flight camera; mutually exclusive with `arcPreview`). */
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

/**
 * Render loop + device pixel ratio + automatic performance fallback (M7; PLAN §12
 * perf budget: 60 fps floor, pixelRatio ≤ 1.5, auto-fallback to pixelRatio 1.0).
 * M7 promotions: `pixelRatioCap`, `maxDeltaSeconds` and `debugSampleSeconds` were
 * plain constants in main.ts (MAX_PIXEL_RATIO 1.5, MAX_DELTA_SECONDS 0.05,
 * DEBUG_SAMPLE_SECONDS 0.5) — same values, now tunable here. The three
 * `fallback*` keys are new in M7.
 */
export interface RenderConfig {
  /** Device pixel ratio cap: the renderer uses min(devicePixelRatio, pixelRatioCap) (PLAN §12: ≤ 1.5). */
  pixelRatioCap: number;
  /** Longest delta a single frame may advance simulation time, seconds (clamps dt after a hitch). */
  maxDeltaSeconds: number;
  /** Debug overlay FPS / frame-time / telemetry averaging window, seconds (`?debug=1` only). */
  debugSampleSeconds: number;
  /**
   * Auto-fallback trigger: if the average FPS over a full `fallbackWindowSeconds`
   * window is below this, the session drops to `fallbackPixelRatio`. Only monitored
   * once play has begun (first SWING). Measured on real frame time (not clamped dt).
   */
  fallbackMinFps: number;
  /** Auto-fallback averaging window length, seconds (tumbling window; a paused/blurred frame is never counted). */
  fallbackWindowSeconds: number;
  /**
   * Device pixel ratio the session drops to when the fallback fires: ONE-SHOT per
   * session (never re-armed, never restored, so a slow device can't thrash between
   * ratios on resize). Clamped to `pixelRatioCap` if set higher. 1.0 = CSS pixels.
   */
  fallbackPixelRatio: number;
}

export interface AnimConfig {
  /** Club-face sweep-in duration at impact, ms (M5: SWING expiry → contact; the IMPACT state lasts exactly this long). */
  clubSwingMs: number;
  /** Ring impact flash duration, ms (M5: rings flash `ui.labelColors[label]` at strength 1 at contact, decaying linearly to 0). */
  impactFlashMs: number;
  /** Shot-label pop-in duration, ms (M5: the label pops at the contact instant; drives the CSS pop animation via `--label-pop-ms`). */
  labelPopMs: number;
  /** Counter smoothing rate (damped lerp), 1/s (M4). */
  counterLerp: number;
  /**
   * How long the RESULT state holds the final label + numbers before moving on,
   * seconds (M7: any fresh keydown / primary pointerdown SKIPS the rest of this
   * hold: flying shots go straight to FLY-BACK, MISS goes straight to READY).
   * Replaced the M3 placeholder `outcomeHoldSeconds` (removed in M4).
   */
  resultHoldSeconds: number;
  /** Ball flight trail (M4). */
  trail: {
    /** Number of pooled trail points (the last N ball positions). */
    points: number;
    /** Post-stop fade-out time of the whole trail, seconds (M4: see view/trail.ts / systems/trail.ts). */
    fadeSeconds: number;
    /**
     * Trail sample rate on the fixed simulation clock, Hz (M4): a position is pushed every
     * round(physics.substepHz / sampleHz) substeps, so the pooled trail is frame-rate
     * independent. 96 points at 15 Hz ≈ 6.4 s — long enough that one whole flight + roll
     * fits in the pool, so the near-tee part of the ribbon stays on screen through the shot.
     */
    sampleHz: number;
    /** Trail ribbon core width in CSS pixels (M4; the M8 glow skirt adds width outside it). */
    widthPx: number;
    /** Trail colour (CSS hex, sRGB; M4). */
    color: string;
    /** Alpha of the oldest trail point (the tail); the newest point is drawn at alpha 1 (M4). */
    tailOpacity: number;
    /**
     * M8: fraction of the half-width over which the core feathers to 0 (soft edge instead of
     * the M4 hard ribbon edge). 0 = the old hard edge; 0.4 ≈ a 3.6 px core with a soft rim.
     */
    edgeSoftness: number;
    /**
     * M9.5 (user review): minimum WORLD spacing between rendered ribbon points, metres.
     * In late roll the 15 Hz samples land centimetres apart — a cluster of near-coincident
     * points right behind the ball whose sub-pixel segments and noisy miter joints visibly
     * flickered. The view decimates buffer points closer than this; the virtual head always
     * attaches to the live ball. 0 = render every sample (the flickery M4 look).
     */
    minPointSpacingM: number;
    /**
     * M8: peak opacity of the glow skirt outside the core (scales with each segment's own
     * brightness, so the newest — hottest — segment blooms hardest).
     */
    glowStrength: number;
    /**
     * M9: dark ink edge on the sky. The white ribbon was designed for the black
     * void; on the M9 sky its contrast drops, so the outer part of the core
     * tints toward `inkColor` (a subtle darker edge around the hot core).
     * 0 = the M8 pure-white core (pre-M9 look).
     */
    inkStrength: number;
    /** M9: trail ink-edge colour (CSS hex, sRGB) — a deep blue that reads against both sky and turf. */
    inkColor: string;
  };
  /**
   * M8 contact punch: one pooled additive flash quad at the contact point (the ball's
   * position — it is still teed at contact). Expands and fades over `ms`; 0 ms = off.
   */
  impactBurst: {
    /** Burst lifetime, ms. */
    ms: number;
    /** Full-grown burst radius, metres (at the tee framing ~0.06 m ≈ 133 px). */
    radiusM: number;
    /** Peak additive brightness, 0–1. */
    opacity: number;
    /** Burst colour (CSS hex, sRGB) — white-hot by default. */
    color: string;
  };
  /**
   * M8 contact squash: a brief scale tween on the ball mesh at the contact instant
   * (presentation only — the ball's POSITION still follows the simulation exactly).
   * Flattens the ball along Y by `squash` and stretches it along X/Z by `stretch`,
   * easing back to round over `ms`.
   */
  impactSquash: {
    /** Squash recovery duration, ms. */
    ms: number;
    /** Y compression at t = 0, 0–1 (0 = off). */
    squash: number;
    /** X/Z stretch at t = 0, 0–1. */
    stretch: number;
  };
  /**
   * M8 landing juice (presentation only — no trajectory or roll changes): squash-and-stretch
   * on touchdown, a blob-shadow impact pulse, a pooled grass/dust puff at the landing point
   * and occasional dust kicks while rolling.
   */
  landJuice: {
    /** Touchdown squash recovery duration, ms. */
    squashMs: number;
    /** Y compression at touchdown, 0–1. */
    squash: number;
    /** X/Z stretch at touchdown, 0–1. */
    stretch: number;
    /** Blob-shadow pop at touchdown: extra scale above its height-scaled size, 0–1 (0 = off). */
    shadowPulse: number;
    /** Blob-shadow pulse recovery duration, ms. */
    shadowPulseMs: number;
    /** Dust puffs spawned at touchdown. */
    puffCount: number;
    /** Puff particle diameter, metres (rendered point sprites; tuned for the ~10.6 m chase view). */
    puffSizeM: number;
    /** Puff lifetime, seconds. */
    puffSeconds: number;
    /** Outward puff speed, m/s. */
    puffSpeedM: number;
    /** Puff rise speed, m/s. */
    puffRiseM: number;
    /** Minimum seconds between roll dust kicks (0 = every frame the speed allows). */
    rollKickIntervalS: number;
    /** Roll speed (m/s) above which dust kicks spawn. */
    rollKickMinSpeedMps: number;
    /** Puffs per dust kick. */
    rollKickPuffs: number;
    /** Puff colour (CSS hex, sRGB) — pale grass-dust. */
    color: string;
    /** Peak puff opacity, 0–1. */
    opacity: number;
  };
}

export interface PhysicsConfig {
  /** Gravity, m/s². */
  gravity: number;
  /** Lateral in-flight acceleration per unit of curve severity, m/s². */
  curveAccelPerRadius: number;
  /** ± variance applied to carry/apex on non-PERFECT shots, percent. */
  mistakeNoisePct: number;
  /**
   * Maximum angle-scatter offset at the rim, degrees (M7.5, PLAN §6.3): the
   * signed start-direction offset is uniform in ±this, scaled linearly by
   * distance from the true centre (0 at `zones.trueCentrePct`, full at r = 1).
   */
  angleScatterMaxDeg: number;
  /** Fixed flight/roll integration substep rate, Hz (M4) — same determinism pattern as `swing.substepHz`. */
  substepHz: number;
  /** Minimum solved carry, metres — clamps degenerate outcomes so the solver can never divide by zero (M4, open item #18). */
  minCarryM: number;
  /** Minimum solved apex, metres — same degenerate clamp (M4, open item #18). */
  minApexM: number;
}

/**
 * The Hole (M9) — sky. One colour owns the horizon: the linear fog dissolves
 * into it, `scene.background` and the renderer clear colour are it, so the
 * world fades seamlessly into the sky (was the black void, M0–M8).
 */
export interface SkyConfig {
  /** Sky / fog / background colour (CSS hex, sRGB). M9: was black `#000000`. */
  color: string;
}

/**
 * The Hole (M9) — distant white clouds. A handful of billboard sprites riding
 * a ring around the hole's midpoint at the far-fog ring, barely drifting.
 * One instanced draw call; `fog` is off for them (they sit beyond fog-far and
 * must read against the sky, not dissolve into it).
 */
export interface CloudsConfig {
  /** Master switch (0 count also disables). */
  enabled: boolean;
  /** Number of cloud sprites. */
  count: number;
  /** Cloud colour (CSS hex, sRGB). */
  color: string;
  /** Sprite opacity, 0–1. */
  opacity: number;
  /** Ring height above the valley floor, metres. */
  altitudeM: number;
  /** Ring centre's downrange z (the hole's midpoint), metres. */
  ringCentreZM: number;
  /** Ring radius around the hole's midpoint, metres (the far-fog ring). */
  ringRadiusM: number;
  /** Per-sprite ± jitter of the ring radius, metres. */
  radiusJitterM: number;
  /** Smallest sprite width, metres. */
  sizeMinM: number;
  /** Largest sprite width, metres. */
  sizeMaxM: number;
  /** Tangential drift speed along the ring, m/s (barely drifting). */
  driftSpeedMps: number;
}

/**
 * The Hole (M9) — valley terrain (heightfield, visuals only; PLAN §10 terrain
 * decision: the playable corridor stays EXACTLY flat at y = 0, the physics
 * plane — all relief lives outside it with smooth blends). Procedural and
 * deterministic (seeded sines + value noise; no Math.random).
 */
export interface TerrainConfig {
  /** Deterministic seed for the phases of the shared profile curves. */
  seed: number;
  /** Grid step of the dense core, metres (coarse graded rings extend to `scene.ground.sizeM`). */
  denseStepM: number;
  /** Dense core half width about the corridor axis, metres. */
  denseHalfXM: number;
  /** Dense core z range: [minZM, maxZM] (downrange end / behind the tee), metres. */
  denseMinZM: number;
  denseMaxZM: number;
  /** Growth factor per graded ring outside the dense core (reaches `scene.ground.sizeM` in a few rings). */
  gradeGrowth: number;
  /** Full height of the valley wall, metres (at the tee end, before steepening). */
  wallHeightM: number;
  /** The wall starts rising this far outside the wandering fairway edge, metres. */
  wallStartM: number;
  /** Distance over which the wall rises to full height, metres (the valley's blend). */
  wallBlendM: number;
  /** Downrange distance where the valley sides start steepening, metres. */
  steepenFromM: number;
  /** Wall-height multiplier reached at `steepenFromM + wallBlendM` and beyond (1 = no steepening). */
  steepenFactor: number;
  /** Continued rise beyond the wall blend, m per metre (keeps far walls from reading as plateaus). */
  wallRunSlopeM: number;
  /** Subtle undulation amplitude outside the corridor, metres (0 = glass-smooth). */
  undulationAmpM: number;
  /** Undulation noise cell scale, metres. */
  undulationScaleM: number;
  /** Undulations begin this far outside the wandering fairway edge, metres. */
  undulationEdgeM: number;
  /** Blend distance of the undulation ramp, metres. */
  undulationBlendM: number;
  /** Baked vertex-colour AO strength in the terrain's concavities (PLAN §11: baked only). 0 = off. */
  aoStrength: number;
}

/**
 * The Hole (M9) — grass zones, three deep: fairway (the wandering corridor,
 * with mower stripes that follow the corridor line) → fringe (a ring of
 * visibly higher grass) → rough everywhere else. All procedural in the
 * ground shader; the corridor is the physics plane (exactly flat, y = 0).
 */
export interface TurfConfig {
  /** Half width of the playable corridor about its wandering centreline, metres. */
  corridorHalfWidthM: number;
  /** Along-corridor distance where the corridor fades in (behind the tee), metres. */
  corridorStartM: number;
  corridorStartBlendM: number;
  /** Along-corridor distance where the corridor ends — the green's far edge; the fringe ring closes behind it, metres. */
  corridorEndM: number;
  /** Fairway edge wander: amplitude + wavelengths of two centreline sines, metres / metres. */
  wanderAmpM: number;
  wanderScaleAM: number;
  wanderScaleBM: number;
  /** Weight of the second wander sine (the first carries 1 − this). */
  wanderWeightB: number;
  /** Fine contour variation on the edge: amplitude + wavelength of two edge sines, metres / metres. */
  edgeAmpAM: number;
  edgeScaleAM: number;
  edgeAmpBM: number;
  edgeScaleBM: number;
  /** Fringe ring width outside the fairway edge, metres (blends over `fringeBlendM`). */
  fringeWidthM: number;
  fringeBlendM: number;
  /** Rough blend beyond the fringe ring, metres. */
  roughBlendM: number;
  /** Width of one mower stripe, metres (stripes run downrange, following the wander). */
  stripeWidthM: number;
  /** Fairway stripe colours (CSS hex, sRGB) — the M1 pastel pair, re-homed from `scene.ground`. */
  fairwayColorA: string;
  fairwayColorB: string;
  /** Fringe colour (CSS hex, sRGB) — visibly higher, deeper grass. */
  fringeColor: string;
  /** Rough colour (CSS hex, sRGB). */
  roughColor: string;
  /** Tuft/mottle noise cell scale, metres. */
  mottleScaleM: number;
  /** Fairway mottle strength, 0–1 (subtle). */
  fairwayMottleStrength: number;
  /** Fringe tuft strength, 0–1. */
  fringeTuftStrength: number;
  /** Rough tuft strength, 0–1 (coarsest). */
  roughTuftStrength: number;
}

/**
 * The Hole (M9) — the green, the cup and the flag. The green is an oval around
 * the cup centre (painted in the ground shader with its own fine mow pattern);
 * the cup is a rimmed dark decal at the same centre. Cup placement defaults to
 * the perfect-shot resting point so a dead-straight PERFECT rolls in (M9's
 * bounded hole-out detection: PLAN §10).
 */
export interface HoleConfig {
  /** Cup centre (x, z), metres. Default = the perfect-shot resting point (184.90 m, lateral 0). */
  cupCentreM: readonly [number, number];
  /** Putting-green oval radii (lateral / downrange), metres. */
  greenRadiusXM: number;
  greenRadiusYM: number;
  /** Fringe collar blending the green into its surroundings, metres. */
  greenFringeM: number;
  /** Putting-green colour (CSS hex, sRGB). */
  greenColor: string;
  /** Fine mow-pattern stripe width on the green, metres. */
  greenStripeWidthM: number;
  /** Fine mow-pattern strength, 0–1. */
  greenStripeStrength: number;
  /**
   * Cup decal radius, metres. HONESTY NOTE: a real cup is 108 mm across
   * (r = 0.054); at chase distance that is ~5 px, so the cartoon decal is
   * scaled up to read. `catchRadiusM` is the physics-side catch.
   */
  cupRadiusM: number;
  /** Light rim ring width around the cup decal, metres. */
  cupRimWidthM: number;
  /** Cup interior colour (CSS hex, sRGB). */
  cupColor: string;
  /** Cup rim colour (CSS hex, sRGB). */
  cupRimColor: string;
  /**
   * Hole-out catch radius, metres: while the ball rolls or rests, a ground
   * position within this distance of the cup centre drops in. Tuned BELOW the
   * ±0.6 m lateral scatter of a perfect at the sweet-spot edge (so edge perfects
   * do NOT hole out) while dead-centre perfects (resting exactly on the cup) do.
   */
  catchRadiusM: number;
  /** Drop tween duration into the cup, ms (a trickle to the lip + a drop). */
  dropMs: number;
  /** How far below the ground the ball sinks into the cup, metres (visual only). */
  dropSinkM: number;
  /** The flag: pole + waving cloth at the cup (reads from the tee framing + both flight cameras; fog off). */
  flag: {
    /** Pole height above the green, metres. */
    poleHeightM: number;
    /** Pole radius, metres. */
    poleRadiusM: number;
    /** Pole colour (CSS hex, sRGB). */
    poleColor: string;
    /** Cloth length (downwind direction), metres. */
    clothLengthM: number;
    /** Cloth height, metres. */
    clothHeightM: number;
    /** Cloth colour (CSS hex, sRGB) — classic red reads on green + sky. */
    clothColor: string;
    /** Cloth sway amplitude at the free edge, metres. */
    swayAmpM: number;
    /** Cloth sway frequency, Hz. */
    swayHz: number;
    /**
     * M9.6: in-material distance fade toward `scene.sky.color` (replaces the blanket
     * `fog: false` exemption, which made the flag shout from 100+ m). Full colour while
     * the camera is within `fadeStartM` of the flag, then mixing to the sky colour out to
     * `fadeGoneM`, where the flag is essentially invisible — it materialises as the drone
     * approaches the green.
     */
    fadeStartM: number;
    fadeGoneM: number;
  };
}

/** One sand bunker oval on the ground plane (+X right, −Z downrange; metres). */
export interface BunkerOvalConfig {
  /** Oval centre (x, z), metres. */
  centreM: readonly [number, number];
  /** Oval half-width ACROSS the fairway (lateral, X), metres. */
  radiusXM: number;
  /** Oval half-length DOWNRANGE (Z), metres. */
  radiusZM: number;
}

/**
 * Fairway bunkers (M9.6) — sand ovals, one each side of the corridor, placed
 * where slices and hooks actually land. ONE block feeds both the sim capture
 * (systems/ballistics.ts: point-in-ellipse test, sand friction, landing plug)
 * and the ground-shader paint (view/ground.ts), so what you see is exactly
 * what catches the ball. Pure geometry + numbers: deterministic, no RNG.
 */
export interface BunkersConfig {
  /** Master switch: false = no sand capture and no sand paint (pre-M9.6 behaviour). */
  enabled: boolean;
  /**
   * The bunker ovals. The sim tests every oval; the ground shader paints the
   * first 4 (MAX_PAINTED_BUNKERS in view/ground.ts).
   */
  ovals: readonly BunkerOvalConfig[];
  /** Sand floor colour (CSS hex, sRGB) — the pale sand key. */
  sandColor: string;
  /** Inner-wall shade colour (CSS hex, sRGB) — the darker sand the shadowed wall band blends to. */
  sandRimColor: string;
  /**
   * M9.6 concave read (painted shading ONLY — the terrain mesh stays exactly flat in
   * the corridor): radial depth of the dish, 0–1. The floor darkens smoothly from the
   * rim crest toward the centre of the bowl, so the oval reads as a hollow dish instead
   * of a flat decal. 0 = flat sand disc.
   */
  sandDepthStrength: number;
  /** Soft shadow band on the inner wall facing the camera / up-sun, 0–1 (blends the rim toward `sandRimColor`). */
  sandWallShade: number;
  /** Subtle bright lip crest on the far rim (as if light catches the edge), 0–1. */
  sandLipHighlight: number;
  /** Inner wall / lip width as a fraction of the oval radius, 0–1 (the outer ring of the oval that slopes up to the turf). */
  sandRimWidth: number;
  /** Outer blend into the surrounding turf, as a fraction of the oval radius (0 = hard edge). */
  sandEdgeBlend: number;
  /** Organic edge wobble as a fraction of the oval radius, 0–1 (0 = ruler-drawn ellipse). */
  sandEdgeWobble: number;
  /** Sand grain / mottle strength, 0–1. */
  sandGrainStrength: number;
  /**
   * Sand roll friction: a ball ROLLING inside a bunker oval decelerates at
   * `clubs[].rollFriction × bunkerFrictionMultiplier` (the outcome roll-class
   * scale does not apply — sand is sand). Large on purpose: 5 × 30 m/s² =
   * 150 m/s² on the 7-iron, so a ball rolling in at ~20 m/s stops in ≈1.3 m.
   */
  bunkerFrictionMultiplier: number;
  /**
   * Landing plug factor, 0–1: a ball LANDING inside a bunker oval has its
   * horizontal landing speed MULTIPLIED by this (0.25 = the sand eats three
   * quarters of the landing speed; 0 = dead stop, 1 = no cut). Its roll then
   * continues under the sand friction above.
   */
  bunkerLandingSpeedCut: number;
}

/**
 * The Hole (M9) — instanced low-poly toon trees (2 archetypes, 2 draw calls
 * total). They line both sides of the wandering corridor with density variation
 * and clearings, plus a backdrop band behind the green; placed only inside the
 * visible fog range. Deterministic (seeded placement noise + PRNG jitter).
 */
export interface TreesConfig {
  /** Master switch. */
  enabled: boolean;
  /** Placement seed (independent of terrain.seed so the two can be dialled apart). */
  seed: number;
  /** Farthest along-corridor distance trees are placed, metres (≈ the visible fog range). */
  rangeM: number;
  /** Along-corridor spacing between lining candidates, metres. */
  spacingM: number;
  /** Density-noise cell scale, metres (large = broad groves and clearings). */
  densityScaleM: number;
  /** Density below this clears the spot (0 = wall-to-wall forest). */
  densityThreshold: number;
  /** Lining starts this far outside the wandering fairway edge, metres. */
  edgeOffsetM: number;
  /** ± depth jitter of the lining band, metres. */
  edgeJitterM: number;
  /** Rows of lining trees deep into the rough on each side (M9.3: a forest band, not a single row). */
  liningDepthRows: number;
  /** Spacing between lining rows outward into the rough, metres. */
  liningRowSpacingM: number;
  /** Per-tree scale range (× the archetype's base size). */
  scaleMin: number;
  scaleMax: number;
  /** Per-instance colour jitter strength, 0–0.5 (brightness + hue nudge). */
  colourJitter: number;
  /** Backdrop band behind the green: half width / depth beyond green + 12 m, metres. */
  backdropWidthM: number;
  backdropDepthM: number;
  /** Backdrop grid spacing — much tighter than the lining (a wall of forest), metres. */
  backdropSpacingM: number;
  /** Backdrop density floor — independent of the lining's clearings (low = near-solid). */
  backdropDensityThreshold: number;
  /** Share of the blob archetype (rest are conifers). */
  blobShare: number;
}

/** Look of the 3D stage: fog, toon lighting, field, ball, tee, blob shadow (PLAN.md §3, §13). */
export interface SceneConfig {
  /**
   * Linear fog that dissolves the field into the sky (M9: the void became the
   * sky — see `scene.sky`). Two tuning sets (M6): the tee fog (`nearM`/`farM`,
   * tuned to the ~0.6 m tee framing) and the flight fog
   * (`flightNearM`/`flightFarM`, tuned to the drone chase's 10 m+ view). The
   * camera rig blends tee ↔ flight with the chase (opens over the first
   * second of the chase, closes again during FLY-BACK); the arc debug view keeps
   * the tee fog for the whole shot. Colours: M0–M8 both dissolved to black
   * (`#000000`); M9 both dissolve to `scene.sky.color`.
   */
  fog: {
    /** Tee fog: distance from the camera where the field starts dissolving, metres. */
    nearM: number;
    /** Tee fog: distance from the camera where the field is fully black, metres. */
    farM: number;
    /** Flight fog (M6): fog-near while the drone chases, metres. Keep well inside `camera.farM`. */
    flightNearM: number;
    /** Flight fog (M6): fog-far while the drone chases, metres (the horizon dissolves to black here; ≤ `camera.farM`). */
    flightFarM: number;
  };
  /** M9 sky (The Hole): one colour for the fog dissolve + background + clear colour. */
  sky: SkyConfig;
  /** M9 distant white clouds (one instanced draw call, fog off, barely drifting). */
  clouds: CloudsConfig;
  /** Toon lighting rig: hemisphere fill + one key light. No shadow maps (PLAN.md §3). */
  light: {    /** Number of hard bands in the toon gradient map. */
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
  /**
   * Ground (M9: the flat plane became the valley heightfield — see `terrain`
   * and `turf`). `sizeM` keeps the PLAN §12 invariant "ground covers every
   * shot": it is the terrain footprint's side length (a graded-density
   * heightfield reaches this far in every direction). `stripeWidthM`,
   * `stripeAngleDeg` and the stripe colours MOVED to `scene.turf` (stripes now
   * follow the wandering corridor line, so the fixed angle key is obsolete).
   */
  ground: {
    /**
     * Terrain footprint side length, metres (±sizeM/2 in x and z; fog hides
     * every edge long before it). Was the flat plane's side (M6: 300 → 2000).
     */
    sizeM: number;
    /**
     * M8: baked ambient-occlusion gradient disc under the tee (texture gradient, PLAN §11 —
     * never a screen-space pass). One soft radial darkening centred on the tee that grounds
     * the near field. `opacity` 0 = off.
     */
    teeAo: {
      /** AO disc radius, metres. */
      radiusM: number;
      /** Peak opacity of the AO disc, 0–1. */
      opacity: number;
    };
  };
  /** M9 valley terrain (visuals only — the corridor stays exactly flat, PLAN §10 terrain decision). */
  terrain: TerrainConfig;
  /** M9 grass zones: fairway → fringe → rough, procedural in the ground shader. */
  turf: TurfConfig;
  /** M9 instanced forest: corridor lining + backdrop band behind the green. */
  trees: TreesConfig;
  /** M9 green + cup + flag + the bounded hole-out catch (PLAN §10 M9). */
  hole: HoleConfig;
  /** M9.6 fairway bunkers: the sand ovals, their paint and the sim capture dials. */
  bunkers: BunkersConfig;
  /** The ball at real scale (PLAN.md §13). */
  ball: {
    /** Ball radius, metres (43 mm diameter ⇒ 0.0215 m). */
    radiusM: number;
    /** Ball base colour (CSS hex, sRGB). */
    color: string;
    /** How dark the dimples are drawn in the colour map, 0 (invisible) … 1 (black). M8: reduced from 0.16 — the dimples now shade primarily through the baked normal map. */
    dimpleStrength: number;
    /** Dimples around the equator. M8: 14 → 20 (denser bake for the ~100 px close-up). */
    dimpleColumns: number;
    /** Dimple rows from pole to pole. M8: 8 → 11. */
    dimpleRows: number;
    /**
     * M8: strength of the baked tangent-space dimple normal map (applied as the material's
     * `normalScale`), 0 = flat shading (the M1 look). Bakes each dimple as a smooth spherical
     * depression so the key light models them instead of a flat grey dot.
     */
    dimpleNormalStrength: number;
    /**
     * M8: stylised rim light — a cartoon edge glow that lifts the ball's silhouette off the
     * void and the green (in-material addition to the toon output; no post-processing).
     */
    rimColor: string;
    /** Rim light strength, 0–1 (0 = off). */
    rimStrength: number;
    /** Rim light falloff power (higher = a tighter edge line). */
    rimPower: number;
    /**
     * M8: stylised gloss — a small sharp specular sheen from the key light (view-space
     * reflect · view dot, in-material). 0 = off.
     */
    glossStrength: number;
    /** Gloss tightness (specular power). */
    glossPower: number;
    /** Gloss colour (CSS hex, sRGB) — the sheen's tint. */
    glossColor: string;
    /**
     * Minimum on-screen diameter of the ball, CSS pixels (M6, PLAN §10 M4 finding: at the
     * ~10.6 m chase distance the 43 mm ball renders ~3 px — thinner than its 6 px trail).
     * The camera rig computes `scale = max(1, minApparentPx / apparentDiameterPx)` every
     * frame and the ball view applies it to the ball mesh and its blob shadow; 1 at the
     * tee framing (~96 px at 800 px viewport height) and back to 1 as the camera returns.
     * Applies in both the drone chase and the arc debug view. 0 disables the floor.
     */
    minApparentPx: number;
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
    /** Peak darkness under the ball, 0–1 (at ground level; the blob shrinks/fades with height, M4). */
    opacity: number;
    /** Height of the ball's bottom above the ground (metres) at which the blob reaches its flight minimums (M4). */
    flightFadeHeightM: number;
    /** Blob scale at/above `flightFadeHeightM` (1 at ground level; M4). */
    flightMinScale: number;
    /** Blob opacity at/above `flightFadeHeightM` (`opacity` at ground level; M4). */
    flightMinOpacity: number;
  };
}

/** Roll classes (§6.2). M4 scales the club's rollFriction by `outcomes.rollFrictionScale`; 'none' stops on landing. */
export type RollClass = 'long' | 'medium' | 'short' | 'tiny' | 'none';

/**
 * Shot shape for one outcome region (PLAN §6.2). Percentages scale the active
 * club's maxCarryM / maxApexM. Pairs are [at region entry, at the region's
 * worst point]; severity (§6.2 domains) smoothsteps between them.
 */
export interface OutcomeShapeConfig {
  /** Carry % of club max. */
  carryPct: readonly [number, number];
  /** Apex % of club max. */
  apexPct: readonly [number, number];
  /** Start direction, degrees; negative = left of downrange. For top/chunk this is a magnitude cap — M4 applies the sign of x. */
  startDirDeg: readonly [number, number];
  /** In-flight curve severity 0..1 (magnitude; `curveDir` gives the side). */
  curve: readonly [number, number];
  /** Curve side: −1 left, 0 none, +1 right (decision #1 signs). */
  curveDir: -1 | 0 | 1;
  /** Roll class. */
  roll: RollClass;
}

/**
 * Outcome tables (PLAN §6.2) — locked by Phase 1 pre-M3. Severity domains:
 * 'good' runs sweet-spot edge → good-ring edge; graded regions (thin /
 * highFace / heel / toe) run good ring → band entry; bands (top / chunk /
 * slice / shank / hook) run band entry → the next band's precedence cutoff —
 * top ends at the miss threshold, slice at the shank threshold, while chunk,
 * shank and hook run to the geometric rim; 'perfect' and 'miss' are flat.
 */
export interface OutcomesConfig {
  perfect: OutcomeShapeConfig;
  good: OutcomeShapeConfig;
  /** Thin (y > 0 outside the good ring) — labels TOP. */
  thin: OutcomeShapeConfig;
  top: OutcomeShapeConfig;
  miss: OutcomeShapeConfig;
  /** High-face (y < 0 outside the good ring) — labels CHUNK. */
  highFace: OutcomeShapeConfig;
  chunk: OutcomeShapeConfig;
  /** Heel (x > 0 outside the good ring) — labels SLICE. */
  heel: OutcomeShapeConfig;
  slice: OutcomeShapeConfig;
  shank: OutcomeShapeConfig;
  /** Toe (x < 0 outside the good ring) — labels HOOK. */
  toe: OutcomeShapeConfig;
  hook: OutcomeShapeConfig;
  /** Roll-friction multipliers per class (M4); 'none' stops dead. */
  rollFrictionScale: { long: number; medium: number; short: number; tiny: number };
}

export interface GameConfig {
  /** Club table — starts with one entry: 7 Iron. */
  clubs: ClubConfig[];
  /** Id of the club in play (must match a `clubs[].id`). */
  activeClubId: string;
  zones: ZonesConfig;
  rings: RingsConfig;
  swing: SwingConfig;
  /** Aiming marker look (M4.5 — replaces the M2 `crosshair` view block; the steering sim stays systems/crosshair.ts). */
  marker: MarkerConfig;
  /** Club view + impact choreography (M5 — replaces the IMPACT stub; timing of the sweep is `anim.clubSwingMs`). */
  club: ClubSwingConfig;
  input: InputConfig;
  camera: CameraConfig;
  anim: AnimConfig;
  /** Render loop, pixel-ratio cap and the M7 one-shot FPS auto-fallback (PLAN §12). */
  render: RenderConfig;
  physics: PhysicsConfig;
  outcomes: OutcomesConfig;
  scene: SceneConfig;
  ui: UiConfig;
  /**
   * `overlay` is OR-ed with the `?debug=1` URL override.
   * `seed` / `forceZone` are the config mirrors of `?seed=` / `?zone=` (M3 test
   * harness, systems/rng.ts + systems/impact-model.ts fixtures); the URL param wins
   * when present, and `seed` undefined means a fresh random seed each load.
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
    trueCentrePct: 1.0, // PLAN default (§6.3 / §10 M7.5): dead-straight zone — 1% of ring radius
    goodRadiusPct: 36.4, // decision #6 (§14): whole ball = good — 30.0 → 36.4 so the good ring equals the ball silhouette at rings radiusMultiple 2.75 (relation: goodRadiusPct = 100 / radiusMultiple)
    topBandPct: 70.0, // PLAN default (§6.1)
    missBandPct: 92.0, // PLAN default (§6.1)
    chunkBandPct: 85.0, // PLAN default (§6.1)
    sliceBandPct: 62.0, // PLAN default (§6.1)
    shankBandPct: 88.0, // PLAN default (§6.1)
    hookBandPct: 62.0, // PLAN default (§6.1)
  },

  rings: {
    radiusMultiple: 2.75, // PLAN default (§5 M1 finding): target ring = 2.75 × ball radius ≈ 59 mm, fits the middle third on desktop and 390 px portrait
    edge: {
      widthM: 0.0016, // chosen default: ~3.6 px core at the 1280×800 tee framing — thin but clearly visible
      color: '#ffffff', // chosen default: clean white edge ring
      opacity: 0.95, // chosen default
      outlineM: 0.0006, // chosen default: ~1.3 px dark halo each side keeps the ring crisp on the pastel green
      outlineColor: '#0b1c11', // chosen default: deep green-black ink
      outlineOpacity: 0.32, // chosen default: subtle, not a hard cartoon stroke
      glowM: 0.0035, // M8 new key: soft Gaussian glow outside the core, ~7.8 px sigma at 1280×800 (0 = off)
      glowOpacity: 0.3, // M8 new key: peak glow opacity — a soft halo that keeps the ring from reading as a hard 3 px line
    },
    goodHalo: {
      enabled: true, // chosen default: faint confirmation halo just outside the ball edge (decision #6)
      radiusPct: 38.6, // chosen default: ~2 pp beyond zones.goodRadiusPct (36.4) ⇒ ~3 px outside the silhouette
      widthM: 0.0018, // chosen default: soft glow ≈ 4 px wide (sigma = width / 2.5)
      color: '#ffffff', // chosen default
      opacity: 0.3, // chosen default: very faint — the ball edge is the real good-zone marker
    },
    // M4.5: `sweetSpot` REMOVED — the sweet-spot ring is no longer drawn (hidden perfect zone, PLAN §5).
    // Removed keys: rings.sweetSpot.widthM (0.0011), .color ('#ffb020'), .opacity (1.0),
    // .outlineM (0.00045), .outlineColor ('#1b1206'), .outlineOpacity (0.8).
  },

  swing: {
    timerSeconds: 3.5, // PLAN default (§6.1 / §9)
    timerPulseSeconds: 0.5, // PLAN default (§5 — "pulses in the last ~0.5s")
    inputForce: 2.5, // chosen default: radii/s² — with damping 2.0, ~0.7 radii of travel per second of held input
    driftStrength: 0.9, // chosen default: radii/s² — ~36% of inputForce, a real nuisance but heritable
    driftFrequency: 0.45, // chosen default: Hz — base frequency of the three-sine drift per axis
    // M3 chosen defaults: three incommensurate layers (1×, ~1.9×, ~3.2× base ⇒ 0.45 / 0.855 / 1.44 Hz)
    // so the wander never visibly repeats; weights sum to 1 so peak |drift| per axis = driftStrength.
    driftLayers: {
      freqMultipliers: [1, 1.9, 3.2], // chosen default: layer 0 is the base frequency
      weights: [0.55, 0.3, 0.15], // chosen default: 0.55 + 0.30 + 0.15 = 1
    },
    damping: 2.0, // chosen default: 1/s — snappy response, settles quickly
    substepHz: 120, // PLAN default (§5): fixed 120 Hz substeps, deterministic under frame jitter
    startRadiusMinPct: 40.0, // PLAN default (§6.1)
    startRadiusMaxPct: 80.0, // PLAN default (§6.1)
  },

  // M4.5 redesign: the M2 chunky four-arm reticle + velocity tilt are REPLACED by the round glowing
  // impact marker. Removed `crosshair.*` keys (old values): reachM (0.0074), armHalfWidthM (0.00105),
  // gapM (0.0026), dotRadiusM (0.001), outlineM (0.00055), fillColor ('#ffffff'), fillOpacity (0.98),
  // outlineColor ('#05080c'), outlineOpacity (0.92), tiltDegPerRadiusPerSec (9.0), tiltMaxDeg (14.0).
  marker: {
    coreRadiusM: 0.0016, // chosen default: ~3.5 px radius white-hot core at 1280×800 (7 px across)
    glowRadiusM: 0.0095, // chosen default: ~21 px glow radius at 1280×800 (~42 px across) — solid orange inner glow + soft fade, well inside the ball's 48 px silhouette
    color: '#ffb020', // user decision (post-M4.5 review): warm orange glow — red '#ff4438' was tried first and felt too intense; softer one-key alternatives: gold '#ffd84a', cool cyan '#7dd3fc'
    coreColor: '#ffffff', // M4.5 chosen default: white-hot core — reads on the white ball, the pastel-green field and the black void
    coreOpacity: 1.0, // chosen default: solid white-hot centre
    glowOpacity: 0.95, // chosen default: glow opacity of the saturated inner glow (full out to 42% of the pulsing radius, then fading smoothly to 0 at glowRadiusM)
    pulseHz: 0.8, // chosen default: gentle breath every 1.25 s (≈2.8 cycles in the 3.5 s swing timer)
    pulseAmplitude: 0.15, // chosen default: glow radius ±15%, glow brightness ±9%, core radius ±9% — subtle, still visible in motion
  },

  // M5: the club (chunky toon head + fading shaft stub) and its sweep choreography. All geometry is in
  // metres at real world scale (like the ball/tee); target-frame offsets are in ring-radius units
  // (1 = 0.059125 m at the defaults). The sweep-in duration is anim.clubSwingMs (220 ms), the ring
  // flash anim.impactFlashMs (120 ms). Tune these by eye (PLAN §11: feel tuning is config edits).
  club: {
    head: {
      widthM: 0.072, // chosen default: ~1.7 ball diameters wide (~161 px at 1280×800) — chunky, clearly wider than the ball, fits inside the 264 px target ring
      heightM: 0.038, // chosen default: ~0.9 ball diameters tall (~85 px); at the top-rim whiff the head's bottom edge clears the ball, at the bottom rim its top edge sits below the ball (see below)
      thicknessM: 0.03, // chosen default: deep slab — the face plane sits at the marker plane and the body runs back toward the camera past the ball's radius
      chamferPct: 22, // chosen default: octagonal cut corners (22% of height) read as a chunky cartoon iron head
      bevelM: 0.004, // chosen default: 4 mm chamfers on the front/back edges catch the toon bands
      color: '#8fa6bd', // chosen default: cool mid steel-blue body — reads on both the pastel field and the black void
      backColor: '#e6eef6', // chosen default: bright raised back pad (the face toward the camera) — two-tone chunky look
      backWidthPct: 60, // chosen default: back pad = 60% of head width
      backHeightPct: 56, // chosen default: back pad = 56% of head height
      backDepthM: 0.011, // chosen default: pad stands 11 mm proud of the back face
      aoStrength: 0.5, // M8 new key: baked vertex-colour AO in the concavities (pad seam + sole); 0 = off
      tiltDeg: 10, // chosen default: toe sits 10° up at contact (classic iron address look, breaks the boxy symmetry)
    },
    hosel: {
      lengthM: 0.016, // chosen default: short neck from the heel corner up the shaft axis
      radiusM: 0.005, // chosen default: ~9 px radius at 1280×800 — chunky but clearly thinner than the head
      color: '#6f8499', // chosen default: darker steel than the head so the joint reads
    },
    shaft: {
      lengthM: 0.1, // chosen default: ~223 px along the shaft axis at 1280×800 — a stub, not a full shaft (PLAN §3)
      radiusM: 0.0036, // chosen default: ~6.4 px radius, slimmer than the hosel
      color: '#2f3a46', // chosen default: dark graphite — pops on the pastel field; the upper fade leans on the shaft reading as a fading stub
      fadeStartPct: 38, // chosen default: opaque for the first 38% of the stub, then vertex alpha eases to 0 at the tip ("fades out halfway up")
      leanLeftDeg: 28, // chosen default: shaft rises up-left toward the golfer's hands (PLAN §13: hosel on the lower-left)
      leanForwardDeg: 10, // chosen default: leans slightly toward the camera (+Z) so the stub reads in front of the head
    },
    sweep: {
      entryXRingRadii: -0.45, // chosen default: enters slightly left of centre, sweeps up-right into the ball
      entryYRingRadii: -3.8, // chosen default: 3.8 ring radii below the ball (screen bottom is ~2.84) — fully off-screen at t = 0
      entryDepthM: 0.1, // chosen default: 10 cm closer to the camera at entry (~1.2× bigger on screen), receding to the ball plane at contact
      entryRollDeg: -26, // chosen default: arrives laid back (toe down 26°) and squares up at contact
      entryYawDeg: -18, // chosen default: arrives slightly open, squares at contact
      entryPitchDeg: 10, // chosen default: slight sole-first pitch at entry, squares at contact
      easing: 'inCubic', // M8 changed value: 'inQuad' → 'inCubic' — a sharper arrival snap (slower start, full-speed contact); t² was the M5 default
    },
    follow: {
      ms: 160, // chosen default: decelerating carry-through after contact (~10 frames at 60 fps)
      offsetXRingRadii: -0.8, // chosen default: club head carries up-left around the body (~106 px left)
      offsetYRingRadii: 0.9, // chosen default: and rises ~0.9 ring radii (~119 px up)
      awayM: 0.16, // chosen default: 16 cm away from the camera (downrange) — the "hit forwards, away from the camera" read
      rollDeg: 28, // chosen default: turns over toe-up through the follow-through
      yawDeg: -22, // chosen default: head wraps around (toe swings toward the camera)
      pitchDeg: 8, // chosen default: slight forward pitch as it goes
      easing: 'outCubic', // chosen default: 1−(1−t)³ — fast at contact, gently decelerating
    },
    fadeMs: 220, // chosen default: smoothstep fade over 220 ms from contact — gone well before the 0.45 s drone chase delay / 250 ms arc-debug ease ends, so it never lingers in a flight framing
  },

  input: {
    dragFullForcePxPerSec: 900, // chosen default: a brisk ~15 px/frame swipe at 60 fps gives full steering force
    dragSmoothing: 25, // chosen default: 1/s one-pole filter (≈40 ms time constant) — smooth drags, ~0.1 s to stop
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
    // Arc debug view (M4.5; kept as an optional analysis view — PLAN §7 "Arc debug view").
    // OFF by default since M6: the drone follow above is the default flight camera. When
    // enabled (this flag or `?arc=1`) the camera keeps `initial.pos` and eases once to the
    // framing that fits the predicted closed-form arc, with tee fog, cut back to the tee at
    // READY; the drone chase does not run in that mode. MISS never re-aims in either mode.
    arcPreview: {
      enabled: false, // M6 changed value: true → false — superseded as the DEFAULT flight camera by the drone follow (still available as the arc debug view: set true or add ?arc=1)
      fovMinDeg: 34, // M4.5 chosen default: the tee fov — short arcs (top, chunk, shank) stay at 34° and only re-aim
      fovMaxDeg: 60, // M4.5 chosen default: cap; widest real fixture on a 390×844 portrait viewport needs ≈48° (hook), desktop ≈46–52° (high-face)
      marginPct: 12, // M4.5 chosen default: arc fills ≤ ~89% of each frame half-size — headroom for the roll-out past the landing point and UI overlays
      transitionMs: 250, // M4.5 chosen default: quick eased pan/zoom at launch, ~15 frames at 60 fps
      easing: 'inOutCubic', // M4.5 chosen default: same curve as camera.flyBack (PLAN §7: eased in-out cubic)
      skipFirstSeconds: 0.1, // M4.5 chosen default: excludes the launch point (20° below the tee aim at 0.55 m) that would inflate the span; apex time is ≥ 0.2 s for every valid shot, so it is always inside the window
      sampleCount: 28, // M4.5 chosen default: 28 uniform closed-form samples (+ exact apex) — within the 24–32 guidance
    },
    follow: {
      delaySeconds: 0.45, // PLAN default (§7)
      offset: [0, 3.5, 10], // PLAN default (§7)
      posStiffness: 3.0, // PLAN default (§7)
      lookStiffness: 4.5, // PLAN default (§7)
      flightFov: 55, // PLAN default (§7)
    },
    // M6 FLY-BACK: after RESULT, position + lookAt + FOV + fog ease back to the exact tee
    // framing / tee fog (inOutCubic, bit-exact landing), then READY. In the arc debug view
    // the fly-back is skipped: READY's instant cut is the M4.5 handoff.
    flyBack: {
      seconds: 1.5, // PLAN default (§7: ~1.5 s)
      easing: 'inOutCubic', // PLAN default (§9)
    },
    vignette: {
      strength: 0.35, // PLAN default (§7)
    },
  },

  anim: {
    clubSwingMs: 220, // PLAN default (§9) — M5: sweep-in duration = IMPACT state duration (expiry → contact)
    impactFlashMs: 120, // PLAN default (§9) — M5: ring flash decay
    labelPopMs: 250, // PLAN default (§9) — M5: label pop-in at contact
    counterLerp: 8, // PLAN default (§9)
    resultHoldSeconds: 2.2, // PLAN default (§4 / §9) — M7: any fresh key/pointerdown skips the remainder (fly-back still plays for flying shots; MISS goes straight to READY)
    // M4: M3's placeholder `outcomeHoldSeconds` (1.6 s) is REMOVED — SWING now hands off to FLIGHT → ROLL → RESULT.
    trail: {
      points: 96, // PLAN default (§9)
      fadeSeconds: 1.2, // PLAN default (§9): post-stop fade-out time of the whole trail (M4 chose fade-out over age-based tail decay)
      sampleHz: 15, // M4 chosen default: 8 substeps @120 Hz; 96 points ≈ 6.4 s = one whole flight + roll in the pool
      widthPx: 6, // M4 chosen default: chunky cartoon ribbon, 6 CSS px wide (WebGL lines alone are stuck at 1 px)
      color: '#ffffff', // M4 chosen default: clean white, same family as the ball
      tailOpacity: 0.5, // M4 chosen default: static gradient along the ribbon — oldest point (the in-frame near-tee part at the static M4 camera) at 50% alpha, newest 100%
      edgeSoftness: 0.4, // M8 new key: core feathers to 0 over the outer 40% of the half-width (0 = the M4 hard edge)
      minPointSpacingM: 0.25, // M9.5 (user review): view-side decimation — ribbon points closer than this (world, m) are collapsed; kills the near-coincident-sample cluster behind a slow-rolling ball whose sub-pixel segments flickered. 0 = render every sample
      glowStrength: 0.35, // M8 new key: glow-skirt opacity outside the core, scaling with each segment's brightness so the newest segment reads hottest
      inkStrength: 0.45, // M9 new key: dark ink edge on the sky — pixel probe: white-on-sky core/sky ratio was 1.196 (chase) / 1.224 (arc) at 0; 0.45 gives the ribbon a readable dark rim on the sky (see M9 report)
      inkColor: '#0d2b40', // M9 new key: trail ink-edge colour — deep blue, reads against sky and turf alike
    },
    // M8 contact punch (new keys): one pooled additive burst quad at the contact point + a brief
    // ball squash. Presentation only — the ball's position still follows the simulation exactly.
    impactBurst: {
      ms: 150, // M8 chosen default: ~9 frames at 60 fps, fading inside the 450 ms drone-chase hold
      radiusM: 0.06, // M8 chosen default: ~2.8 ball radii ≈ 133 px full-grown at 1280×800
      opacity: 0.85, // M8 chosen default: hot but not a full whiteout of the club + rings
      color: '#ffffff', // M8 chosen default: white-hot
    },
    impactSquash: {
      ms: 110, // M8 chosen default: ~7 frames — a snap, not a wobble
      squash: 0.26, // M8 chosen default: Y compression at t = 0 (recovers eased to round)
      stretch: 0.12, // M8 chosen default: X/Z stretch at t = 0
    },
    // M8 landing juice (new keys): touchdown squash + blob-shadow pulse + pooled dust puffs at the
    // landing point and occasional kicks while rolling. Presentation only — the sim is untouched.
    landJuice: {
      squashMs: 130, // M8 chosen default: a touch slower than the contact squash (a settle, not a snap)
      squash: 0.22, // M8 chosen default: Y compression at touchdown
      stretch: 0.12, // M8 chosen default: X/Z stretch at touchdown
      shadowPulse: 0.5, // M8 chosen default: blob pops to 1.5× its height-scaled size, then settles
      shadowPulseMs: 160, // M8 chosen default: pulse recovery, ~10 frames
      puffCount: 14, // M8 chosen default: a full soft ring of dust on touchdown
      puffSizeM: 0.09, // M8 chosen default: ~11 px per particle at the ~10.6 m chase distance (cartoon-oversized vs a 43 mm ball)
      puffSeconds: 0.55, // M8 chosen default: puff lingers ~33 frames
      puffSpeedM: 0.5, // M8 chosen default: outward drift, m/s
      puffRiseM: 0.35, // M8 chosen default: upward drift, m/s
      rollKickIntervalS: 0.16, // M8 chosen default: at most ~6 kicks/s while rolling
      rollKickMinSpeedMps: 4, // M8 chosen default: kicks stop as the ball slows (last metres are clean)
      rollKickPuffs: 2, // M8 chosen default: a small kick, not a new ring
      color: '#e9f2d8', // M8 chosen default: pale grass-dust, close to the turf family
      opacity: 0.7, // M8 chosen default: soft but readable at chase distance
    },
  },

  // M7 render loop + perf fallback (PLAN §12). pixelRatioCap / maxDeltaSeconds / debugSampleSeconds are
  // PROMOTED from main.ts constants (MAX_PIXEL_RATIO 1.5, MAX_DELTA_SECONDS 0.05, DEBUG_SAMPLE_SECONDS 0.5)
  // — same values, now documented tunables. fallbackMinFps / fallbackWindowSeconds / fallbackPixelRatio are
  // new in M7: once play has begun (first SWING), average FPS is measured over tumbling fallbackWindowSeconds
  // windows of REAL frame time; the first full window averaging below fallbackMinFps drops the renderer's
  // pixel ratio to fallbackPixelRatio for the rest of the session (one-shot, never restored, no thrash).
  render: {
    pixelRatioCap: 1.5, // PLAN §12 budget: pixelRatio ≤ 1.5 protects integrated GPUs (was main.ts MAX_PIXEL_RATIO)
    maxDeltaSeconds: 0.05, // chosen default: dt clamp after a hitch / tab return (was main.ts MAX_DELTA_SECONDS)
    debugSampleSeconds: 0.5, // chosen default: debug overlay FPS / frame-ms averaging window, ~2 Hz text updates (was main.ts DEBUG_SAMPLE_SECONDS)
    fallbackMinFps: 50, // M7 chosen default: a full window averaging under 50 fps = sustained dip below the 60 fps floor
    fallbackWindowSeconds: 3, // M7 chosen default: 3 s of frames (≈180 at 60 fps) before judging
    fallbackPixelRatio: 1.0, // PLAN §12 auto-fallback target: CSS-pixel rendering (≈2.25× fewer fragments than 1.5 on a 1.5 DPR cap)
  },

  physics: {
    gravity: 9.81, // PLAN default (§9)
    // M4.5 slice/hook boost (3.5 → 4.0, +14.3%): the slice read too much like a standard fade and the hook
    // too much like a standard draw, so the GLOBAL curve scale was raised and every non-slice/hook curve pair
    // compensated ×0.875 (rounded) to keep its pre-boost effective acceleration. Slice/hook pairs are already at
    // the severity-1 clamp, so only this global scale can lift them (unchanged [0.6, 1]: 2.1 → 2.4 m/s² at band
    // entry, 3.5 → 4.0 m/s² at worst). ≈46 m of bend at full severity on a 7-iron flight (was ≈40 m at 3.5).
    curveAccelPerRadius: 4.0, // chosen default: m/s² per unit severity
    mistakeNoisePct: 2, // PLAN default (§6.3 / §9)
    angleScatterMaxDeg: 3.0, // PLAN default (§6.3 / §10 M7.5): ± scatter at the rim, linear from zones.trueCentrePct
    substepHz: 120, // M4 chosen default: fixed 120 Hz flight/roll substeps, mirroring swing.substepHz
    minCarryM: 1, // PLAN open item #18: degenerate solver clamp
    minApexM: 0.2, // PLAN open item #18: degenerate solver clamp
  },

  // Outcome tables (§6.2, locked pre-M3; pairs = [region entry, worst]).
  // Signs per decision #1: heel/slice start LEFT then curve RIGHT; toe/hook mirror; shank hard right.
  outcomes: {
    perfect: { carryPct: [100, 100], apexPct: [100, 100], startDirDeg: [0, 0], curve: [0, 0], curveDir: 0, roll: 'long' }, // deterministic max
    good: { carryPct: [100, 84], apexPct: [100, 88], startDirDeg: [0, 0], curve: [0, 0], curveDir: 0, roll: 'medium' },
    thin: { carryPct: [85, 55], apexPct: [75, 45], startDirDeg: [0, 0], curve: [0, 0], curveDir: 0, roll: 'long' }, // low runner
    top: { carryPct: [35, 12], apexPct: [8, 2], startDirDeg: [0, 3], curve: [0, 0.13], curveDir: 0, roll: 'long' }, // mostly roll; startDir = magnitude cap, sign follows x (M4); M4.5 curve [0, 0.15] → [0, 0.13] (×0.875, −1.0% vs pre-boost effective accel at the 4.0 global scale)
    miss: { carryPct: [0, 0], apexPct: [0, 0], startDirDeg: [0, 0], curve: [0, 0], curveDir: 0, roll: 'none' }, // the whiff
    highFace: { carryPct: [85, 55], apexPct: [100, 115], startDirDeg: [0, 0], curve: [0, 0], curveDir: 0, roll: 'short' }, // floaty high, short (research)
    chunk: { carryPct: [18, 5], apexPct: [35, 2], startDirDeg: [0, 3], curve: [0, 0.13], curveDir: 0, roll: 'none' }, // pop-up → dribble (decision #5); M4.5 curve [0, 0.15] → [0, 0.13] (×0.875, −1.0% vs pre-boost effective accel at the 4.0 global scale)
    heel: { carryPct: [85, 65], apexPct: [95, 85], startDirDeg: [0, -8], curve: [0.13, 0.53], curveDir: 1, roll: 'medium' }, // starts LEFT, curves RIGHT; M4.5 curve [0.15, 0.6] → [0.13, 0.53] (×0.875, −0.95% / +0.95% vs pre-boost effective accel at the 4.0 global scale)
    slice: { carryPct: [65, 45], apexPct: [90, 75], startDirDeg: [-5, -10], curve: [0.6, 1], curveDir: 1, roll: 'short' }, // M4.5 slice/hook boost: pair unchanged, effective accel 2.1 → 2.4 (entry) and 3.5 → 4.0 (worst) m/s² under curveAccelPerRadius 4.0
    shank: { carryPct: [20, 8], apexPct: [15, 5], startDirDeg: [25, 35], curve: [0.18, 0.35], curveDir: 1, roll: 'tiny' }, // hard right, low, tiny; M4.5 curve [0.2, 0.4] → [0.18, 0.35] (×0.875, +2.9% / 0% vs pre-boost effective accel at the 4.0 global scale)
    toe: { carryPct: [88, 70], apexPct: [100, 90], startDirDeg: [0, 8], curve: [0.13, 0.53], curveDir: -1, roll: 'medium' }, // starts RIGHT, curves LEFT; M4.5 curve [0.15, 0.6] → [0.13, 0.53] (×0.875, −0.95% / +0.95% vs pre-boost effective accel at the 4.0 global scale)
    hook: { carryPct: [70, 50], apexPct: [95, 80], startDirDeg: [5, 10], curve: [0.6, 1], curveDir: -1, roll: 'short' }, // M4.5 slice/hook boost: pair unchanged, effective accel −2.1 → −2.4 (entry) and −3.5 → −4.0 (worst) m/s² under curveAccelPerRadius 4.0
    rollFrictionScale: { long: 0.7, medium: 1, short: 1.6, tiny: 3 }, // chosen defaults; 'none' stops dead
  },

  scene: {
    fog: {
      nearM: 0.5, // M8 changed value: 0.65 → 0.5 — the near-field dissolve starts earlier so it reads as a gradient, not a step (arc debug view keeps this for the whole shot)
      farM: 3.4, // M8 changed value: 2.9 → 3.4 — a longer falloff softens the tee framing's dissolve into the void
      // M6 flight fog (new keys; PLAN §10 M6 fog note — the tee fog renders the whole world black once the
      // drone camera leaves the tee). Tuned by screenshot at the chase view (+3.5 m up, 10 m behind the ball,
      // 55° lens): the field reads clearly around the ball and dissolves to black toward the horizon.
      flightNearM: 30, // M6 chosen default (starting guess 40): full-colour turf out to ~30 m from the drone camera
      flightFarM: 190, // M6 chosen default (starting guess 250): fully black at ~190 m — horizon dissolves well inside camera.farM (300)
    },
    // M9 sky + clouds (The Hole): the fog dissolve, the scene background and the
    // renderer clear colour all share scene.sky.color (was black, M0–M8). Clouds
    // are a handful of billboard sprites on a ring at the far-fog distance.
    sky: {
      color: '#a9d7f2', // M9 changed value (colour of the void): #000000 → '#a9d7f2' soft sky blue
    },
    clouds: {
      enabled: true, // M9 new key: distant clouds on/off
      count: 7, // M9 new key: cloud sprite count (one instanced draw call)
      color: '#ffffff', // M9 new key: cloud colour (subtle white)
      opacity: 0.85, // M9 new key: sprite opacity, 0–1
      altitudeM: 70, // M9 new key: ring height above the valley floor, metres
      ringCentreZM: -110, // M9 new key: ring centre's downrange z, metres (the hole's midpoint)
      ringRadiusM: 235, // M9 new key: ring radius around the hole's midpoint, metres (beyond flight fog far 190 — fog is off for clouds)
      radiusJitterM: 25, // M9 new key: per-sprite ± ring-radius jitter, metres
      sizeMinM: 45, // M9 new key: smallest sprite width, metres
      sizeMaxM: 85, // M9 new key: largest sprite width, metres
      driftSpeedMps: 1.2, // M9 new key: tangential drift along the ring, m/s (barely drifting)
    },
    light: {
      toonSteps: 4, // M8 changed value: 3 → 4 — an extra band so the normal-mapped dimples read as curved surfaces at the ~100 px close-up
      toonShadeFloor: 0.42, // M8 changed value: 0.35 → 0.42 — a brighter floor lifts the dark band so the ball's shadow side keeps detail on screen
      hemiSkyColor: '#e6f4ff', // chosen default: pale cool sky fill
      hemiGroundColor: '#74b884', // chosen default: soft green bounce from the turf
      hemiIntensity: 0.78, // M8 changed value: 0.9 → 0.78 — less flat fill, more directional read now that the ball carries rim + gloss
      sunColor: '#fffdf6', // chosen default: warm white key light
      sunIntensity: 2.6, // chosen default: with hemi 0.78 this keeps fully lit surfaces at ≈ 1.0
      sunPosition: [1.4, 2.2, 1.5], // chosen default: upper right, slightly in front of the ball
    },
    ground: {
      sizeM: 2000, // M9 RE-HOMED key: terrain footprint side (±1000 m in x and z via a graded-density heightfield; was the flat plane's side). PLAN §12 invariant "ground covers every shot" holds — see tests/camera.test.ts
      teeAo: {
        radiusM: 0.9, // M8 new key: AO disc radius (~42 ball diameters — grounds the tee area without reading as a dirt patch)
        opacity: 0.16, // M8 new key: peak baked-AO opacity at the tee; 0 = off
      },
    },
    // M9 valley terrain (new keys): a shallow valley around the flat corridor —
    // walls rise outside the wandering fairway edge (start + blend), steepen toward
    // the distance, with seeded undulations and baked vertex AO. Deterministic:
    // seeded sines + value noise (terrain.seed), no Math.random.
    terrain: {
      seed: 11, // M9 new key: phase seed of the shared profile curves (corridor wander/edge + noise)
      denseStepM: 3, // M9 new key: dense-core grid step, metres (triangle budget: see §12)
      denseHalfXM: 120, // M9 new key: dense core half width about the corridor axis, metres
      denseMinZM: -300, // M9 new key: dense core downrange end, metres (past fog far — everything farther is sky)
      denseMaxZM: 35, // M9 new key: dense core end behind the tee, metres
      gradeGrowth: 1.3, // M9 new key: per-ring growth of the graded outer rings (reaches ground.sizeM in ~9 rings)
      wallHeightM: 9, // M9 new key: full valley-wall height at the tee end, metres (shallow)
      wallStartM: 2, // M9 new key: wall rise starts this far outside the wandering fairway edge, metres
      wallBlendM: 70, // M9 new key: distance over which the wall reaches full height, metres
      steepenFromM: 80, // M9 new key: downrange distance where the sides start steepening, metres
      steepenFactor: 1.2, // M9 new key: wall-height multiplier far downrange (2.2 ⇒ ≈20 m walls behind the green)
      wallRunSlopeM: 0.02, // M9 new key: continued rise beyond the wall blend, m per metre
      undulationAmpM: 0.5, // M9 new key: subtle relief amplitude outside the corridor, metres
      undulationScaleM: 26, // M9 new key: undulation noise cell scale, metres
      undulationEdgeM: 3, // M9 new key: undulations begin this far outside the fairway edge, metres
      undulationBlendM: 14, // M9 new key: blend distance of the undulation ramp, metres
      aoStrength: 0.4, // M9 new key: baked vertex-colour AO in the terrain's dips (PLAN §11 — baked only); 0 = off
    },
    // M9 grass zones (new keys): fairway (the wandering corridor + corridor-following
    // mower stripes) → fringe (visibly higher grass ring) → rough. Colours A/B are the
    // M1 pastel pair re-homed from scene.ground (same values).
    turf: {
      corridorHalfWidthM: 27, // M9 new key: playable corridor half width about the wandering centreline, metres (the physics plane)
      corridorStartM: 0, // M9 new key: corridor fade-in along the hole, metres (0 = the tee; rough behind the tee)
      corridorStartBlendM: 10, // M9 new key: corridor fade-in blend, metres
      corridorEndM: 197.5, // M9.2 (user review): a thin ~6 m fairway COLLAR behind the green (far edge 191.4) so the fairway wraps right around it — green -> fairway collar -> fringe -> rough -> the forest wall. M9.1 briefly closed it AT the green; the collar looked better. corridorEndBlendM stays removed (the end uses the same fringe/rough blends as the sides)
      wanderAmpM: 9, // M9 new key: fairway edge wander amplitude, metres (peak offset of the centreline)
      wanderScaleAM: 60, // M9 new key: wander sine A wavelength, metres
      wanderScaleBM: 37, // M9 new key: wander sine B wavelength, metres
      wanderWeightB: 0.38, // M9 new key: weight of wander sine B (A carries 1 − this)
      edgeAmpAM: 1.6, // M9 new key: fine edge contour sine A amplitude, metres
      edgeScaleAM: 21, // M9 new key: fine edge sine A wavelength, metres
      edgeAmpBM: 0.9, // M9 new key: fine edge contour sine B amplitude, metres
      edgeScaleBM: 11, // M9 new key: fine edge sine B wavelength, metres
      fringeWidthM: 2.6, // M9 new key: fringe ring width outside the fairway edge, metres
      fringeBlendM: 1.4, // M9 new key: fairway→fringe blend distance, metres
      roughBlendM: 2.2, // M9 new key: fringe→rough blend distance, metres
      stripeWidthM: 3.0, // M9 RE-HOMED key: scene.ground.stripeWidthM 3.0 (user decision, unchanged value) — stripes run downrange and FOLLOW the corridor's wander (scene.ground.stripeAngleDeg 0 removed: obsolete)
      fairwayColorA: '#a3e4a1', // M9 RE-HOMED key: scene.ground.stripeColorA (same value)
      fairwayColorB: '#96d995', // M9 RE-HOMED key: scene.ground.stripeColorB (same value)
      fringeColor: '#8cc978', // M9 new key: fringe colour — visibly higher, deeper grass
      roughColor: '#6faa68', // M9 new key: rough colour — darker, less saturated
      mottleScaleM: 1.7, // M9 new key: tuft/mottle noise cell scale, metres
      fairwayMottleStrength: 0.05, // M9 new key: fairway mottle strength, 0–1 (subtle)
      fringeTuftStrength: 0.18, // M9 new key: fringe tuft strength, 0–1
      roughTuftStrength: 0.26, // M9 new key: rough tuft strength, 0–1 (coarsest)
    },
    // M9 instanced forest (new keys): 2 archetypes (blob / conifer), 2 draw calls total,
    // fog-culled visually — placed only inside the visible fog range.
    trees: {
      enabled: true, // M9 new key: forest on/off
      seed: 7, // M9 new key: placement seed (density noise + jitter; terrain.seed is separate)
      rangeM: 245, // M9 new key: farthest tree distance, metres (≈ the visible fog range; farther trees would never be seen)
      spacingM: 5.5, // M9 new key: along-corridor lining spacing, metres
      densityScaleM: 34, // M9 new key: density-noise cell scale, metres (groves + clearings)
      densityThreshold: 0.38, // M9 new key: density below this clears the spot (0 = wall-to-wall)
      edgeOffsetM: 4, // M9 new key: lining starts this far outside the fairway edge, metres
      edgeJitterM: 6, // M9 new key: ± depth jitter of the lining band, metres
      liningDepthRows: 7, // M9.3 (user review): rows of trees deep into the rough on each side — a forest band framing the fairway (was a single row with a 40% second)
      liningRowSpacingM: 6.5, // M9.3 (user review): spacing between rows outward into the rough, metres
      scaleMin: 0.8, // M9 new key: per-tree minimum scale (× archetype base)
      scaleMax: 1.35, // M9 new key: per-tree maximum scale
      colourJitter: 0.18, // M9 new key: per-instance colour jitter, 0–0.5
      backdropWidthM: 55, // M9 new key: backdrop band half width behind the green, metres
      backdropDepthM: 26, // M9 new key: backdrop band depth beyond green + 12 m, metres
      backdropSpacingM: 4.5, // M9.1 (user review): backdrop grid spacing, metres — much tighter than the lining (a jittered columns x rows grid now, not one sparse row)
      backdropDensityThreshold: 0.15, // M9.1 (user review): backdrop density floor (the lining keeps 0.38 with clearings; 0.15 = near-solid wall, rare gaps only)
      blobShare: 0.62, // M9 new key: share of the blob archetype (rest conifers)
    },
    // M9 green + cup + flag + the bounded hole-out catch (new keys; PLAN §10 M9).
    hole: {
      cupCentreM: [0, -184.9], // M9 new key: cup centre (x, z) — the perfect-shot resting point (160 m carry + 24.9 m roll, deterministic)
      greenRadiusXM: 13, // M9 new key: green oval lateral radius, metres
      greenRadiusYM: 9.5, // M9 new key: green oval downrange radius, metres
      greenFringeM: 2.2, // M9 new key: green collar blend, metres
      greenColor: '#b4ec96', // M9 new key: putting-green colour (lighter, finer than the fairway)
      greenStripeWidthM: 1.6, // M9 new key: fine mow-pattern stripe width on the green, metres (diagonal, subtle)
      greenStripeStrength: 0.1, // M9 new key: fine mow-pattern strength, 0–1
      cupRadiusM: 0.3, // M9 new key: cup decal radius, metres (HONESTY: real cup r = 0.054 — cartoon-scaled ~5.6× to read at chase distance; the physics catch below stays honest)
      cupRimWidthM: 0.09, // M9 new key: light rim ring width, metres
      cupColor: '#26371c', // M9 new key: cup interior colour (near-black green)
      cupRimColor: '#dcedc2', // M9 new key: cup rim colour (pale lip)
      catchRadiusM: 0.35, // M9 new key: hole-out catch radius, metres — below the ±0.6 m scatter of an edge perfect (those must NOT hole out) and above 0 (dead-centre perfects DO)
      dropMs: 480, // M9 new key: drop tween duration into the cup, ms (trickle to the lip + drop)
      dropSinkM: 0.1, // M9 new key: how far below the ground the ball sinks into the cup, metres (visual only)
      flag: {
        poleHeightM: 2.4, // M9 new key: pole height above the green, metres (reads ~17 px tall from the tee framing)
        poleRadiusM: 0.022, // M9 new key: pole radius, metres
        poleColor: '#f6f6f2', // M9 new key: pole colour (warm white)
        clothLengthM: 0.85, // M9 new key: flag cloth length, metres
        clothHeightM: 0.55, // M9 new key: flag cloth height, metres
        clothColor: '#d94f45', // M9 new key: flag cloth colour — classic red reads on green + sky
        swayAmpM: 0.09, // M9 new key: cloth sway amplitude at the free edge, metres
        swayHz: 1.1, // M9 new key: cloth sway frequency, Hz
        fadeStartM: 50, // M9.6 new key: flag distance fade — full colour within this camera distance, metres
        fadeGoneM: 180, // M9.6 new key: flag distance fade — fully mixed into the sky colour at this camera distance, metres (never shouts from the tee/arc view)
      },
    },
    // M9.6 fairway bunkers (new keys): two sand ovals, one each side of the corridor,
    // placed from measured seeded landings (7-iron, noise-neutral): a slice lands at
    // ≈ (+21.4 m, 85.4 m) and rests at ≈ (+24.2 m, 90.2 m) → the RIGHT bunker sits at
    // (+22, −90); a hook lands at ≈ (−20.5 m, 101.3 m) and rests at ≈ (−23.3 m, 107.0 m)
    // → the LEFT bunker sits at (−22, −105). Both ovals are 9 m across × 16 m along.
    // The sim (sand friction + landing plug) and the ground shader read this block.
    bunkers: {
      enabled: true, // M9.6 new key: bunkers on/off (false = pre-M9.6 fairway behaviour)
      ovals: [
        { centreM: [-22, -105], radiusXM: 4.5, radiusZM: 8 }, // M9.6 new key: LEFT bunker — catches the hook (lands ≈ −20.5 m, 101 m; straddles the left fairway edge)
        { centreM: [22, -90], radiusXM: 4.5, radiusZM: 8 }, // M9.6 new key: RIGHT bunker — catches the slice (lands ≈ +21.4 m, 85 m; the fairway edge bulges right here, so it sits on the right side of the fairway)
      ],
      sandColor: '#e6d7a3', // M9.6 new key: pale sand floor colour
      sandRimColor: '#b49b63', // M9.6 new key: inner-wall shade colour (the shadowed rim band blends to this)
      sandDepthStrength: 0.32, // M9.6 new key: concave read — radial darkening at the centre of the dish, 0–1 (painted shading only; terrain stays flat)
      sandWallShade: 0.62, // M9.6 new key: concave read — shadow band strength on the inner wall facing the camera / up-sun, 0–1
      sandLipHighlight: 0.55, // M9.6 new key: concave read — bright lip crest strength on the far rim, 0–1
      sandRimWidth: 0.3, // M9.6 new key: inner wall width as a fraction of the oval radius
      sandEdgeBlend: 0.1, // M9.6 new key: outer blend into the surrounding turf, fraction of the oval radius
      sandEdgeWobble: 0.03, // M9.6 new key: organic edge wobble, fraction of the oval radius (0 = ruler-drawn ellipse)
      sandGrainStrength: 0.07, // M9.6 new key: sand grain / mottle strength, 0–1
      bunkerFrictionMultiplier: 5, // M9.6 new key: sand roll decel = clubs[].rollFriction × this (30 × 5 = 150 m/s²: a ball rolling in at ~20 m/s stops in ≈1.3 m)
      bunkerLandingSpeedCut: 0.25, // M9.6 new key: horizontal landing speed multiplier inside a bunker oval (0.25 = plugs: 23 m/s → 5.8 m/s)
    },
    ball: {
      radiusM: 0.0215, // PLAN default (§13): 43 mm diameter, real scale
      color: '#f8f8f2', // chosen default: warm white so the lit band doesn't clip
      dimpleStrength: 0.1, // M8 changed value: 0.16 → 0.1 — the flat grey ink recedes; dimples now shade mainly through the baked normal map
      dimpleColumns: 20, // M8 changed value: 14 → 20 — denser dimple bake for the ~100 px close-up
      dimpleRows: 11, // M8 changed value: 8 → 11
      dimpleNormalStrength: 1.0, // M8 new key: baked tangent-space dimple normal-map strength (material normalScale); 0 = the M1 flat look
      rimColor: '#dfeaff', // M8 new key: stylised rim-light colour (cool pale blue — a cartoon edge glow against the void and the green)
      rimStrength: 0.55, // M8 new key: rim-light strength, 0–1 (0 = off)
      rimPower: 2.6, // M8 new key: rim falloff power — higher = a tighter edge line
      glossStrength: 0.5, // M8 new key: stylised gloss sheen strength, 0–1 (0 = off)
      glossPower: 24, // M8 new key: gloss tightness (specular power)
      glossColor: '#ffffff', // M8 new key: gloss tint
      minApparentPx: 9, // M6: minimum ball diameter on screen, CSS px — ≥ 1.5× the 6 px trail width, so the ball never reads thinner than its own trail at the ~10.6 m chase distance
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
      flightFadeHeightM: 14, // M4 chosen default: above ~14 m the blob has shrunk/faded to its minimums
      flightMinScale: 0.3, // M4 chosen default: blob shrinks to 30% at height
      flightMinOpacity: 0.05, // M4 chosen default: blob fades to 5% opacity at height
    },
  },

  ui: {
    indicatorActiveColor: '#ffd84a', // chosen default: warm yellow keycap fill — matches the sweet-spot gold family
    touchHint: 'drag to steer', // PLAN §8 wording
    // M3 chosen defaults: one distinct hue per label, all bright enough to read on the
    // dark translucent label pill over the pastel field. Text is always shown too (open item #20).
    labelColors: {
      PERFECT: '#ffd84a', // gold — matches the sweet-spot ring
      GOOD: '#7dff8a', // fresh green
      TOP: '#7dd3fc', // sky blue — thin/low runner
      CHUNK: '#d2a165', // turf brown
      SLICE: '#ff9a3c', // orange
      HOOK: '#c08cff', // violet
      SHANK: '#ff5c7a', // hot red-pink
      MISS: '#c3ccd6', // cool grey
    },
    // M3 chosen defaults: device-adaptive READY prompt (PLAN §4) — exact wording.
    // The R-restart key is a hidden testing convenience (PLAN §10 M3) — never advertised
    // in any on-screen surface.
    readyPromptTouch: 'tap to swing',
    readyPromptKey: 'press any key to swing',
    // M9 hole-out flourish: the shot label swaps to HOLED in the gold treatment when the ball drops in.
    holedLabel: 'HOLED', // M9 new key: flourish label text (reuses the label system)
    holedColor: '#ffd84a', // M9 new key: flourish colour — the same gold family as PERFECT
    // M9.6 bunker flourish: the shot label swaps to BUNKER in the sand treatment when the ball rests in a bunker.
    bunkerLabel: 'BUNKER', // M9.6 new key: flourish label text (reuses the label system)
    bunkerColor: '#e6d7a3', // M9.6 new key: flourish colour — sand, matching scene.bunkers.sandColor
    timerBar: {
      fillColor: '#ffffff', // chosen default: clean white fill on the dark track, readable over turf and void
      pulseColor: '#ffd84a', // chosen default: warm gold while pulsing in the last swing.timerPulseSeconds
    },
  },

  debug: {
    overlay: false, // PLAN default (§9); ?debug=1 turns it on
    // seed / forceZone are omitted here (undefined) — set via ?seed=… / ?zone=… (M3+).
  },
};
