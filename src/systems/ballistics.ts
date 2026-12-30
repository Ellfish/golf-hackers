import { config, type RollClass } from '../config';
import { activeClub, type Outcome, type OutcomeRegion } from './impact-model';
import type { Rng } from './rng';
import type { TrailBuffer } from './trail';

/**
 * Ballistics (M4, PLAN.md §6.3) — launch solver + flight/roll simulation.
 * Pure TypeScript, NO DOM and NO Three.js imports, so the Node unit tests can
 * import it directly.
 *
 * --- Launch solver (outcome → launch vector) --------------------------------
 * Consumes the locked §6.2 `config.outcomes` table; no table numbers live here.
 *   1. Table lookup by `outcome.region`; severity clamped to 0…1.
 *   2. `tableCarryM = outcome.carryM`, `tableApexM = outcome.apexM`
 *      (club max × table % / 100, already computed by systems/impact-model.ts).
 *   3. Noise: every flying, non-PERFECT shot draws two uniforms u from the
 *      session RNG (see the fixed draw order below) and scales
 *        carryNoise = 1 + (2u₁ − 1) · mistakeNoisePct / 100
 *        apexNoise  = 1 + (2u₂ − 1) · mistakeNoisePct / 100
 *      PERFECT and MISS draw nothing for noise (PERFECT keeps deterministic
 *      carry/apex; MISS never flies).
 *   3b. Angle scatter (M7.5, PLAN §6.3): every flying shot OUTSIDE the true
 *      centre r > r_tc (r = hypot(x, y) in ring-radius units, r_tc =
 *      zones.trueCentrePct / 100) draws ONE uniform u₃ and adds
 *        scatterDeg = (2u₃ − 1) · angleScatterMaxDeg · clamp01((r − r_tc) / (1 − r_tc))
 *      degrees to the start direction (signed: either side; zero at r = r_tc,
 *      max at the rim r = 1). r ≤ r_tc and MISS draw nothing — a dead-centre
 *      shot is fully deterministic. PERFECT keeps deterministic carry/apex.
 *   4. Degenerate clamps (open item #18, applied AFTER noise):
 *        C = max(minCarryM, tableCarryM · carryNoise)
 *        A = max(minApexM,  tableApexM  · apexNoise)
 *   5. Vacuum parabola with pinned carry (launched from the teed ball centre):
 *        v_y = √(2·g·A)                          (apex A above the tee)
 *        T   = (v_y + √(v_y² + 2·g·h_tee)) / g   (flight time; h_tee = tee clearance)
 *        v_h = √(max(0, C² − (½·a·T²)²)) / T     (pinned: touchdown distance = C exactly)
 *        θ = atan2(v_y, v_h),  v₀ = √(v_y² + v_h²), horizontal along the start azimuth.
 *   6. Start direction = lerp(pair[0], pair[1], severity) degrees, negative =
 *      left of downrange (−X), positive = right (+X). For `top` and `chunk` the
 *      table value is a magnitude cap: the sign of the crosshair x is applied
 *      (0 when x = 0). The M7.5 scatter offset (3b) is then added: startDirDeg
 *      = table direction + scatterDeg.
 *   7. Curve: curveMag = clamp01(lerp(curve[0], curve[1], severity));
 *      curveSeverity = clamp(curveDir · curveMag, −1, 1); lateral acceleration
 *      a = curveAccelPerRadius · curveSeverity along the horizontal axis
 *      perpendicular to the start azimuth, RIGHT = (cos δ, 0, sin δ). For
 *      δ = 0 that is world +X; |curveSeverity| ≤ 1 keeps the bend bounded.
 *   8. Roll friction: rollDecel = clubs[].rollFriction ×
 *      outcomes.rollFrictionScale[roll] for long/medium/short/tiny, and 0 for
 *      'none' (stops dead on landing).
 *
 * --- Fixed RNG draw order (extends M3; keeps `?seed=` reproducible) ----------
 * One RNG stream per session. Per swing:
 *   [0]     start angle                    (states/swing.ts spawn)
 *   [1]     start radius                   (states/swing.ts spawn)
 *   [2..7]  six drift phases x0 x1 x2 y0 y1 y2 (states/swing.ts spawn)
 *   [8]     carry noise uniform u₁         (here, at launch — only if flying & not PERFECT)
 *   [9]     apex noise uniform u₂          (here, at launch — only if flying & not PERFECT)
 *   [10]    angle scatter uniform u₃       (here, at launch — only if flying & r > trueCentre, r = √(x²+y²))
 * The next swing's [0] continues the stream after these. MISS draws nothing;
 * a flying shot at/below the true centre draws no scatter uniform [10].
 *
 * --- Flight + roll simulation (fixed substeps) ------------------------------
 * Fixed substep h = 1 / physics.substepHz with a frame-time accumulator (the
 * same determinism pattern as the M3 crosshair clock), so frame pacing only
 * decides how many substeps run per frame, never the resulting trajectory.
 *
 * FLIGHT — exact constant-acceleration kinematics per substep:
 *   x += vx·h + ½·ax·h²     z += vz·h + ½·az·h²     y += vy·h − ½·g·h²
 *   vx += ax·h              vz += az·h              vy −= g·h
 * The ball launches from the tee centre (0, teeCentreY, 0) and lands when its
 * centre returns to ground + radius (y = ball radius). When a substep would
 * cross that plane the exact crossing time τ inside the substep is solved, and
 * position/velocity are evaluated at τ (carry is exact; the sub-substep
 * remainder is dropped). Apex is latched analytically at the peak crossing.
 * Note: the solver's A is the rise above the launch (tee) height, so the latched
 * height above the ground is A + (teeCentreY − ball radius) — a constant
 * `tee.heightM − tee.seatDepthM` offset (26 mm with the default tee).
 *
 * ROLL — starts at the landing point with the horizontal landing velocity
 * (including the curve's lateral velocity) and decelerates at `rollDecel`
 * against its direction of travel:
 *   v ← v · (1 − f·h/speed),  displacement along the travel direction is
 *   ½·(speed + speed′)·h (exact for constant deceleration); a substep whose
 *   remaining speed ≤ f·h finishes the roll analytically at v²/(2f).
 * `rollDecel = 0` ('none') stops dead on landing. Distance = horizontal
 * distance from the tee (√(x² + z²)) and is frozen once stopped; lateral offset
 * = x. Apex = latched max of (y − radius), never decreases.
 *
 * --- Bunker surface (M9.6) --------------------------------------------------
 * Two fairway bunker ovals live in `config.scene.bunkers.ovals` (centre + radii
 * on the ground plane). The surface test is a pure point-in-ellipse check —
 * ((x−cx)/rx)² + ((z−cz)/rz)² ≤ 1 — deterministic, no RNG, no state:
 *   - LANDING: a ball whose touchdown point is inside an oval has its horizontal
 *     landing velocity multiplied by `bunkerLandingSpeedCut` (sand plugs) before
 *     the roll starts.
 *   - ROLLING: inside an oval the deceleration is
 *     `clubs[].rollFriction × bunkerFrictionMultiplier` (not roll-class scaled);
 *     outside it is the plan's `rollDecel` as before. The roll direction never
 *     changes, so the path is a straight segment: when a substep's segment
 *     crosses an oval boundary the crossing distance is solved exactly from the
 *     ellipse quadratic and the rest of the substep is finished on the other
 *     surface. A ball that stops inside the substep stops analytically at
 *     v²/(2f) with that surface's f — frame pacing never changes the result.
 * Everything else (flight, outcomes, counters, RNG draw order) is untouched:
 * a bunkered shot's distance counter simply stops sooner.
 *
 * --- Trail sampling (M4) ----------------------------------------------------
 * If a TrailBuffer is passed to `launch`, the simulation pushes the ball
 * position into it on the fixed substep clock: the tee position at launch, then
 * one point every round(physics.substepHz / anim.trail.sampleHz) substeps
 * (8 at the defaults = 15 Hz), and the exact resting position on stop. The
 * pooled trail is therefore frame-rate independent and deterministic too.
 */

export type SimPhase = 'idle' | 'flight' | 'roll' | 'stopped';

/** Launch plan for one shot: every number the FLIGHT/ROLL simulation consumes. */
export interface LaunchParams {
  /** Outcome-table region the shot came from. */
  readonly region: OutcomeRegion;
  /** False only for MISS (the whiff never leaves the tee — no solver, no RNG draws). */
  readonly hasFlight: boolean;
  /** Roll class from the outcome table. */
  readonly rollClass: RollClass;
  /** Carry / apex straight from the table (club max × table % / 100), metres, before noise & clamps. */
  readonly tableCarryM: number;
  readonly tableApexM: number;
  /** Noise factors applied to carry / apex (1 = none: PERFECT and MISS). */
  readonly carryNoise: number;
  readonly apexNoise: number;
  /** Target carry / apex after noise and the open-item-#18 clamps, metres. */
  readonly carryM: number;
  readonly apexM: number;
  /** Applied angle-scatter offset (M7.5), degrees, signed (0 for dead centre / MISS). */
  readonly scatterDeg: number;
  /** Signed start direction, degrees (negative = left of downrange, positive = right): table value + scatterDeg. */
  readonly startDirDeg: number;
  /** Signed in-flight curve severity, −1…+1 (negative = curves left, positive = curves right). */
  readonly curveSeverity: number;
  /** Lateral in-flight acceleration along the right axis, m/s² (signed). */
  readonly lateralAccel: number;
  /** Launch angle θ, radians (0 for MISS). */
  readonly launchAngleRad: number;
  /** Launch speed v₀, m/s (0 for MISS). */
  readonly launchSpeed: number;
  /** Launch velocity, m/s (+X right, +Y up, −Z downrange). */
  readonly vx: number;
  readonly vy: number;
  readonly vz: number;
  /** Roll deceleration, m/s²; 0 = roll class 'none' (stops dead on landing). */
  readonly rollDecel: number;
}

const DEG_TO_RAD = Math.PI / 180;

function clamp01(value: number): number {
  if (!(value > 0)) return 0; // also catches NaN
  if (value >= 1) return 1;
  return value;
}

function clampSignedUnit(value: number): number {
  if (!(value > -1)) return value < 0 ? -1 : 0; // NaN → 0
  if (value > 1) return 1;
  return value;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Bunker surface (M9.6): pure point-in-ellipse test against `config.scene.bunkers.ovals`
 * on the ground plane (x, z in metres, +X right, −Z downrange). An oval with centre
 * (cx, cz) and radii (rx, rz) contains the point when ((x−cx)/rx)² + ((z−cz)/rz)² ≤ 1
 * (boundary included). Disabled bunkers (`scene.bunkers.enabled = false`) or non-positive
 * radii never capture. Deterministic, no RNG. Shared by the sim (sand friction + landing
 * plug) and the flow layer (the BUNKER flourish reads the ball's resting point).
 */
export function inBunker(x: number, z: number): boolean {
  const bunkers = config.scene.bunkers;
  if (!bunkers.enabled) return false;
  const ovals = bunkers.ovals;
  for (let i = 0; i < ovals.length; i += 1) {
    const oval = ovals[i]!;
    const rx = oval.radiusXM;
    const rz = oval.radiusZM;
    if (!(rx > 0) || !(rz > 0)) continue;
    const dx = (x - oval.centreM[0]) / rx;
    const dz = (z - oval.centreM[1]) / rz;
    if (dx * dx + dz * dz <= 1) return true;
  }
  return false;
}

/** Tee clearance = launch height above the ground-contact plane (tee.heightM − tee.seatDepthM), metres. */
function teeClearanceM(): number {
  return config.scene.tee.heightM - config.scene.tee.seatDepthM;
}

/** Teed ball centre height = launch height above the ground, metres (ground contact = ball radius). */
export function teeCentreHeight(): number {
  return teeClearanceM() + config.scene.ball.radiusM;
}

/**
 * Flight time T (PLAN §6.3) for a launch whose apex is `apexM` above the tee:
 *   v_y = √(2·g·A);  T = (v_y + √(v_y² + 2·g·h_tee)) / g
 * Shared by the launch solver and the closed-form flight helpers below so the
 * apex-preview framing can never drift from the simulation.
 */
function flightTimeForApex(apexM: number): number {
  const g = config.physics.gravity;
  const vy = Math.sqrt(2 * g * apexM);
  return (vy + Math.sqrt(Math.max(0, vy * vy + 2 * g * teeClearanceM()))) / g;
}

/**
 * Solves the launch vector for a classified outcome at crosshair position (x, y)
 * (ring-radius units). `x` signs the top/chunk start-direction magnitude cap;
 * (x, y) give the distance r = hypot(x, y) from the centre for the M7.5 angle
 * scatter. Draws from `rng`: [8] carry noise + [9] apex noise for flying
 * non-PERFECT shots, then [10] angle scatter for every flying shot with
 * r > zones.trueCentrePct / 100 — see the module comment for the fixed draw order.
 */
export function solveLaunch(outcome: Outcome, x: number, y: number, rng: Rng): LaunchParams {
  const physics = config.physics;
  const shape = config.outcomes[outcome.region];
  const hasFlight = outcome.region !== 'miss';
  const severity = clamp01(outcome.severity);

  const tableCarryM = outcome.carryM;
  const tableApexM = outcome.apexM;

  // --- Noise: two RNG draws, non-PERFECT flying shots only -------------------
  let carryNoise = 1;
  let apexNoise = 1;
  if (hasFlight && outcome.region !== 'perfect') {
    const amp = physics.mistakeNoisePct / 100;
    carryNoise = 1 + (rng() * 2 - 1) * amp;
    apexNoise = 1 + (rng() * 2 - 1) * amp;
  }

  // --- Angle scatter (M7.5): draw [10], flying shots outside the true centre -
  // Linear falloff from the true centre (zero) to the rim r = 1 (angleScatterMaxDeg).
  // Dead-centre shots (r ≤ trueCentre) and MISS draw nothing and stay deterministic.
  const r = Math.hypot(x, y);
  const trueCentre = clamp01(config.zones.trueCentrePct / 100);
  let scatterDeg = 0;
  if (hasFlight && r > trueCentre && trueCentre < 1) {
    const magnitudeDeg = physics.angleScatterMaxDeg * clamp01((r - trueCentre) / (1 - trueCentre));
    scatterDeg = (rng() * 2 - 1) * magnitudeDeg;
  }

  // --- Open item #18: degenerate clamps (after noise) ------------------------
  const carryM = hasFlight ? Math.max(physics.minCarryM, tableCarryM * carryNoise) : 0;
  const apexM = hasFlight ? Math.max(physics.minApexM, tableApexM * apexNoise) : 0;

  // --- Start direction: table lerp; top/chunk are magnitude caps signed by x -
  let startDirDeg = lerp(shape.startDirDeg[0], shape.startDirDeg[1], severity);
  if (outcome.region === 'top' || outcome.region === 'chunk') {
    startDirDeg = x < 0 ? -startDirDeg : x > 0 ? startDirDeg : 0;
  }
  startDirDeg += scatterDeg; // M7.5 angle scatter (0 at/below the true centre)

  // --- In-flight curve: bounded by the unit severity domain ------------------
  const curveMagnitude = clamp01(lerp(shape.curve[0], shape.curve[1], severity));
  const curveSeverity = clampSignedUnit(shape.curveDir * curveMagnitude);
  const lateralAccel = hasFlight ? physics.curveAccelPerRadius * curveSeverity : 0;

  // --- Roll friction: club base × roll-class scale ('none' = 0 → stops dead) -
  const rollClass = shape.roll;
  const rollDecel =
    rollClass === 'none' ? 0 : activeClub().rollFriction * config.outcomes.rollFrictionScale[rollClass];

  if (!hasFlight) {
    return {
      region: outcome.region,
      hasFlight: false,
      rollClass,
      tableCarryM,
      tableApexM,
      carryNoise,
      apexNoise,
      carryM: 0,
      apexM: 0,
      scatterDeg: 0,
      startDirDeg: 0,
      curveSeverity: 0,
      lateralAccel: 0,
      launchAngleRad: 0,
      launchSpeed: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      rollDecel: 0,
    };
  }

  // --- Vacuum parabola with pinned carry (M4 review ruling, PLAN §6.3) -------
  // Vertical launch is fixed by the apex: v_y = √(2gA); the flight time T follows
  // from the tee clearance. The horizontal speed is then solved so the touchdown
  // distance equals the table carry C EXACTLY, lateral curve drift included
  // (real-golf carry semantics — carry is the tee-to-landing distance):
  //     |v_h·T·u + ½·a·T²·p| = C   with u ⊥ p   ⇒   v_h = √(C² − (½aT²)²) / T
  // Without the pin the lateral curve landed curved shots ~5% long (M4 report).
  const g = physics.gravity;
  const vy = Math.sqrt(2 * g * apexM);
  const flightTime = flightTimeForApex(apexM);
  const drift = 0.5 * lateralAccel * flightTime * flightTime; // lateral displacement at touchdown (signed)
  const horizontalSpeed = Math.sqrt(Math.max(0, carryM * carryM - drift * drift)) / flightTime;
  const launchSpeed = Math.sqrt(horizontalSpeed * horizontalSpeed + vy * vy);
  const launchAngleRad = Math.atan2(vy, horizontalSpeed);
  const dirRad = startDirDeg * DEG_TO_RAD;
  const vx = horizontalSpeed * Math.sin(dirRad);
  const vz = -horizontalSpeed * Math.cos(dirRad);

  return {
    region: outcome.region,
    hasFlight: true,
    rollClass,
    tableCarryM,
    tableApexM,
    carryNoise,
    apexNoise,
    carryM,
    apexM,
    scatterDeg,
    startDirDeg,
    curveSeverity,
    lateralAccel,
    launchAngleRad,
    launchSpeed,
    vx,
    vy,
    vz,
    rollDecel,
  };
}

/** Simulation state exposed to the game (read-only views of closure numbers). */
export interface BallSim {
  readonly phase: SimPhase;
  /** Ball centre, world metres (+X right, +Y up, −Z downrange). */
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** Velocity, m/s. */
  readonly vx: number;
  readonly vy: number;
  readonly vz: number;
  /** Horizontal distance from the tee, √(x² + z²), metres — frozen once stopped. */
  readonly distanceM: number;
  /** Latched apex: highest ball-centre height above the ground reached so far, metres (never decreases). */
  readonly apexM: number;
  /** Signed lateral (X) offset from the tee, metres (+ right). */
  readonly lateralM: number;
  /** True once the ball has returned to ground + radius. */
  readonly landed: boolean;
  /** Puts the ball back on the tee at rest (READY). */
  resetIdle(): void;
  /**
   * Arms a launch from the tee; a non-flying (MISS) launch leaves the ball idle
   * on the tee. When `trail` is given the ball positions are also written into
   * it on the fixed substep clock (see the module comment) — the caller resets
   * the buffer first.
   */
  launch(plan: LaunchParams, trail?: TrailBuffer | null): void;
  /** Advances by `dt` seconds using whole fixed `physics.substepHz` substeps. Allocation-free. */
  step(dt: number): void;
}

export function createBallSim(): BallSim {
  const g = config.physics.gravity;
  const substepHz = Math.max(1, config.physics.substepHz);
  const h = 1 / substepHz;
  const radius = config.scene.ball.radiusM;
  /** Ground contact height of the ball centre. */
  const groundY = radius;
  /** Teed ball centre height = launch height (same helper the closed-form flight preview uses). */
  const teeY = teeCentreHeight();
  /** Trail sample interval in fixed substeps (8 at the defaults: 120 Hz / 15 Hz). */
  const sampleEverySubsteps = Math.max(1, Math.round(substepHz / Math.max(1e-6, config.anim.trail.sampleHz)));

  // --- M9.6 bunker surface: snapshot the configured ovals + dials once ----------
  // (config is a static snapshot; keeping them in closures keeps the hot path
  // allocation-free and immune to accidental config mutation mid-shot.)
  interface SandOval {
    readonly cx: number;
    readonly cz: number;
    readonly rx: number;
    readonly rz: number;
  }
  const sandOvals: SandOval[] = [];
  const bunkerCfg = config.scene.bunkers;
  if (bunkerCfg.enabled) {
    for (let i = 0; i < bunkerCfg.ovals.length; i += 1) {
      const o = bunkerCfg.ovals[i]!;
      if (o.radiusXM > 0 && o.radiusZM > 0) {
        sandOvals.push({ cx: o.centreM[0], cz: o.centreM[1], rx: o.radiusXM, rz: o.radiusZM });
      }
    }
  }
  /** Sand roll deceleration, m/s²: clubs[].rollFriction × bunkerFrictionMultiplier (kept > 0: no divide-by-zero). */
  const sandDecel = Math.max(1e-6, activeClub().rollFriction * Math.max(0, bunkerCfg.bunkerFrictionMultiplier));
  /** Horizontal landing speed factor inside a bunker oval, 0–1 (0.25 = plugs). */
  const landingCut = Math.min(1, Math.max(0, bunkerCfg.bunkerLandingSpeedCut));

  /** Point-in-oval test against the snapshotted ovals (same rule as `inBunker`). */
  const insideSand = (x: number, z: number): boolean => {
    for (let i = 0; i < sandOvals.length; i += 1) {
      const o = sandOvals[i]!;
      const dx = (x - o.cx) / o.rx;
      const dz = (z - o.cz) / o.rz;
      if (dx * dx + dz * dz <= 1) return true;
    }
    return false;
  };

  /**
   * Fraction (0…1] of a straight roll segment (start point, unit direction, length
   * `dist`) at which the ball first crosses a bunker boundary. `inside` = surface at
   * the start: an outside start returns the earliest ellipse ENTRY; an inside start
   * returns the latest EXIT out of every oval the start point lies in (sand ends only
   * once the ball is outside all of them). Returns 1 when the surface never changes.
   */
  const sandCrossing = (x: number, z: number, ux: number, uz: number, dist: number, inside: boolean): number => {
    let crossing = 1;
    let exit = 0;
    for (let i = 0; i < sandOvals.length; i += 1) {
      const o = sandOvals[i]!;
      // q(s) = (start − centre)/radius + s·(dir/radius); |q(s)|² = 1 at the boundary.
      const ox = (x - o.cx) / o.rx;
      const oz = (z - o.cz) / o.rz;
      const vx = ux / o.rx;
      const vz = uz / o.rz;
      const A = vx * vx + vz * vz;
      if (A <= 0) continue;
      const B = 2 * (ox * vx + oz * vz);
      const C = ox * ox + oz * oz - 1;
      const disc = B * B - 4 * A * C;
      if (!inside) {
        if (C <= 0 || disc <= 0) continue; // already inside this oval, or the ray misses it
        const s = (-B - Math.sqrt(disc)) / (2 * A); // near root = entry distance
        if (s > 0 && s < dist) {
          const fraction = s / dist;
          if (fraction < crossing) crossing = fraction;
        }
      } else {
        if (C > 0 || disc <= 0) continue; // not inside this oval, or it never leaves it
        const s = (-B + Math.sqrt(disc)) / (2 * A); // far root = exit distance
        if (s < dist) {
          const fraction = s / dist;
          if (fraction > exit) exit = fraction;
        }
      }
    }
    return inside && exit > 0 ? exit : crossing;
  };

  let phase: SimPhase = 'idle';
  let px = 0;
  let py = teeY;
  let pz = 0;
  let pvx = 0;
  let pvy = 0;
  let pvz = 0;
  /** Lateral acceleration components (constant while airborne). */
  let ax = 0;
  let az = 0;
  let rollDecel = 0;
  let apexM = 0;
  let landed = false;
  let accumulator = 0;
  /** Trail sampling state (M4): optional pooled buffer + substep counter + last pushed point. */
  let trail: TrailBuffer | null = null;
  let substepsSinceSample = 0;
  let lastPushX = NaN;
  let lastPushY = NaN;
  let lastPushZ = NaN;

  /** Pushes the exact current position into the trail buffer (no-op without a buffer / if unchanged). */
  const pushSample = (): void => {
    if (trail === null) return;
    if (px === lastPushX && py === lastPushY && pz === lastPushZ) return;
    trail.push(px, py, pz);
    lastPushX = px;
    lastPushY = py;
    lastPushZ = pz;
  };

  /** Back to rest on the tee with zeroed latches (READY / start of a launch). */
  const resetState = (): void => {
    phase = 'idle';
    px = 0;
    py = teeY;
    pz = 0;
    pvx = 0;
    pvy = 0;
    pvz = 0;
    ax = 0;
    az = 0;
    rollDecel = 0;
    apexM = 0;
    landed = false;
    accumulator = 0;
    trail = null;
    substepsSinceSample = 0;
    lastPushX = NaN;
    lastPushY = NaN;
    lastPushZ = NaN;
  };

  /** One fixed flight substep (exact constant-acceleration kinematics). */
  const stepFlight = (): void => {
    const yBefore = py;
    const vyBefore = pvy;
    // Exact positions/velocities at the end of the substep.
    const nextX = px + pvx * h + 0.5 * ax * h * h;
    const nextZ = pz + pvz * h + 0.5 * az * h * h;
    const nextY = py + pvy * h - 0.5 * g * h * h;
    const nextVx = pvx + ax * h;
    const nextVz = pvz + az * h;
    const nextVy = pvy - g * h;

    if (nextY <= groundY) {
      // Ground contact inside this substep: solve the exact crossing time τ.
      const disc = vyBefore * vyBefore + 2 * g * (yBefore - groundY);
      const tau = Math.min(h, (vyBefore + Math.sqrt(Math.max(0, disc))) / g);
      px += pvx * tau + 0.5 * ax * tau * tau;
      pz += pvz * tau + 0.5 * az * tau * tau;
      py = groundY;
      pvx += ax * tau;
      pvz += az * tau;
      pvy = vyBefore - g * tau;
      landed = true;
      // M9.6 landing plug: touchdown inside a bunker oval multiplies the horizontal
      // landing speed by bunkerLandingSpeedCut before the roll starts.
      if (sandOvals.length > 0 && insideSand(px, pz)) {
        pvx *= landingCut;
        pvz *= landingCut;
      }
      if (rollDecel > 0) {
        phase = 'roll';
      } else {
        // 'none' roll class (chunk, miss): stops dead on landing.
        pvx = 0;
        pvy = 0;
        pvz = 0;
        phase = 'stopped';
      }
      return;
    }

    px = nextX;
    py = nextY;
    pz = nextZ;
    pvx = nextVx;
    pvy = nextVy;
    pvz = nextVz;

    // Apex latch — exact when the peak falls inside this substep.
    if (vyBefore > 0) {
      const peakY = nextVy <= 0 ? yBefore + (vyBefore * vyBefore) / (2 * g) : nextY;
      const height = peakY - groundY;
      if (height > apexM) apexM = height;
    }
  };

  /**
   * One fixed roll substep (constant deceleration along the travel direction, per
   * surface — M9.6: turf `rollDecel` outside bunker ovals, `sandDecel` inside).
   * The roll direction never changes, so the substep travel is a straight segment;
   * a bunker-boundary crossing inside it is solved exactly and the remaining time
   * is spent on the other surface. Coming to rest inside the substep is analytic
   * (v²/(2f) with the current surface's f) so frame pacing never changes the result.
   */
  const stepRoll = (): void => {
    let remaining = h;
    let inside = sandOvals.length > 0 && insideSand(px, pz);
    // pass = surface phase within this substep (grass → sand, or sand → grass);
    // the cap keeps the loop bounded for pathological overlapping-oval configs.
    for (let pass = 0; pass < 4 && remaining > 0; pass += 1) {
      const speed = Math.sqrt(pvx * pvx + pvz * pvz);
      if (speed <= 0) {
        pvx = 0;
        pvz = 0;
        pvy = 0;
        phase = 'stopped';
        return;
      }
      const decel = inside ? sandDecel : rollDecel;
      const stopTime = speed / decel; // whole-substep time to rest on this surface
      const travelTime = stopTime < remaining ? stopTime : remaining;
      const nextSpeed = speed - decel * travelTime;
      const dist = 0.5 * (speed + nextSpeed) * travelTime;
      const ux = pvx / speed;
      const uz = pvz / speed;
      // Exact boundary crossing (only when the segment actually reaches one).
      const lam = sandOvals.length > 0 ? sandCrossing(px, pz, ux, uz, dist, inside) : 1;
      if (lam < 1) {
        const d = dist * lam;
        const speedAfter = Math.sqrt(Math.max(0, speed * speed - 2 * decel * d));
        const t = (speed - speedAfter) / decel;
        px += ux * d;
        pz += uz * d;
        pvx = ux * speedAfter;
        pvz = uz * speedAfter;
        remaining -= t;
        inside = !inside; // crossed the boundary exactly: finish the substep on the other surface
        continue;
      }
      px += ux * dist;
      pz += uz * dist;
      remaining -= travelTime;
      if (travelTime >= stopTime) {
        // The ball comes to rest inside this substep: finish analytically.
        pvx = 0;
        pvz = 0;
        pvy = 0;
        phase = 'stopped';
        return;
      }
      const scale = nextSpeed / speed;
      pvx *= scale;
      pvz *= scale;
    }
  };

  return {
    get phase(): SimPhase {
      return phase;
    },
    get x(): number {
      return px;
    },
    get y(): number {
      return py;
    },
    get z(): number {
      return pz;
    },
    get vx(): number {
      return pvx;
    },
    get vy(): number {
      return pvy;
    },
    get vz(): number {
      return pvz;
    },
    get distanceM(): number {
      return Math.sqrt(px * px + pz * pz);
    },
    get apexM(): number {
      return apexM;
    },
    get lateralM(): number {
      return px;
    },
    get landed(): boolean {
      return landed;
    },

    resetIdle: resetState,

    launch(plan: LaunchParams, trailBuffer: TrailBuffer | null = null): void {
      resetState();
      if (!plan.hasFlight) return; // MISS: the ball stays on the tee (no trail)
      phase = 'flight';
      pvx = plan.vx;
      pvy = plan.vy;
      pvz = plan.vz;
      // Lateral acceleration is perpendicular to the start azimuth; right = (cos δ, 0, sin δ).
      const dirRad = plan.startDirDeg * DEG_TO_RAD;
      ax = plan.lateralAccel * Math.cos(dirRad);
      az = plan.lateralAccel * Math.sin(dirRad);
      rollDecel = plan.rollDecel;
      trail = trailBuffer;
      pushSample(); // tee start point
    },

    step(dt: number): void {
      if (phase !== 'flight' && phase !== 'roll') return;
      accumulator += dt;
      while (accumulator >= h) {
        // At the top of every iteration the ball is flying or rolling: a stop
        // inside a substep returns from step() right below.
        if (phase === 'flight') {
          stepFlight();
        } else {
          stepRoll();
        }
        accumulator -= h;
        substepsSinceSample += 1;
        // The substep helpers mutate `phase`; re-read it without the stale narrow type.
        if ((phase as SimPhase) === 'stopped') {
          // Exact resting position closes the trail; leftover time is dropped.
          pushSample();
          accumulator = 0;
          return;
        }
        if (substepsSinceSample >= sampleEverySubsteps) {
          substepsSinceSample = 0;
          pushSample();
        }
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Closed-form flight helpers (M4.5 arc debug view; pure, DOM-free)
// ---------------------------------------------------------------------------
// The arc debug view's framing needs the trajectory BEFORE it is simulated, so
// these evaluate the same constant-acceleration flight the fixed-substep sim
// integrates (launch from the tee centre, lateral acceleration perpendicular to
// the start azimuth, gravity down) in closed form. Used by systems/arc-preview.ts
// and covered by the ballistics / arc-preview unit tests. (M6's drone follow
// chases the live simulated ball instead.)

/** A point on the closed-form flight path: time since launch + world position, metres. */
export interface FlightPoint {
  /** Seconds since launch. */
  t: number;
  /** World position, metres (+X right, +Y up, −Z downrange). */
  x: number;
  y: number;
  z: number;
}

/**
 * Exact flight duration T (seconds) of a launch plan: when the ball centre returns
 * to ground + radius. 0 for non-flying (MISS) plans.
 */
export function flightDurationSeconds(plan: LaunchParams): number {
  if (!plan.hasFlight) return 0;
  const g = config.physics.gravity;
  return (plan.vy + Math.sqrt(Math.max(0, plan.vy * plan.vy + 2 * g * teeClearanceM()))) / g;
}

/**
 * Closed-form ball-centre position at time `t` after launch (seconds). Writes into
 * `out` and returns it (allocation-free). For a non-flying plan it stays on the tee.
 */
export function flightPositionAt(plan: LaunchParams, t: number, out: FlightPoint): FlightPoint {
  const g = config.physics.gravity;
  const dirRad = plan.startDirDeg * DEG_TO_RAD;
  const ax = plan.lateralAccel * Math.cos(dirRad);
  const az = plan.lateralAccel * Math.sin(dirRad);
  out.t = t;
  out.x = plan.vx * t + 0.5 * ax * t * t;
  out.y = teeCentreHeight() + plan.vy * t - 0.5 * g * t * t;
  out.z = plan.vz * t + 0.5 * az * t * t;
  return out;
}

/** Exact apex point of the flight (t = v_y / g; the vertical peak), written into `out` (new object when omitted). */
export function flightApexPoint(plan: LaunchParams, out?: FlightPoint): FlightPoint {
  const point = out ?? { t: 0, x: 0, y: 0, z: 0 };
  if (!plan.hasFlight) return flightPositionAt(plan, 0, point);
  return flightPositionAt(plan, plan.vy / config.physics.gravity, point);
}

/** Exact landing point (t = flightDurationSeconds; ball centre at ground + radius), written into `out` (new object when omitted). */
export function flightLandingPoint(plan: LaunchParams, out?: FlightPoint): FlightPoint {
  const point = out ?? { t: 0, x: 0, y: 0, z: 0 };
  return flightPositionAt(plan, flightDurationSeconds(plan), point);
}
