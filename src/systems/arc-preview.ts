import { config, type Vec3 } from '../config';
import {
  flightApexPoint,
  flightDurationSeconds,
  flightPositionAt,
  type FlightPoint,
  type LaunchParams,
} from './ballistics';

/**
 * M4.5 arc debug view — arc-framing math (kept as a permanent OPTIONAL analysis
 * view by user decision: `camera.arcPreview.enabled` — default false since M6 —
 * or `?arc=1`; the M6 drone follow is the default flight camera and the two
 * modes are mutually exclusive). See PLAN.md §7 "Arc debug view".
 *
 * Pure TypeScript, NO DOM and NO Three.js imports, so the Node unit tests can
 * import it directly. Given a launch plan, the FIXED tee camera position and the
 * viewport aspect, it returns the single camera aim + vertical FOV that frames
 * the predicted flight arc. Nothing here simulates: every point comes from the
 * closed-form helpers in systems/ballistics.ts (same formulas as the solver/sim).
 *
 * --- How the framing is found (once, at FLIGHT enter, only for flying shots, only in the arc debug view) ---
 *  1. Sample the closed-form trajectory at `camera.arcPreview.sampleCount`
 *     uniform times from `skipFirstSeconds` to the exact landing time (both ends
 *     included), and add the exact apex point. The launch moment is skipped unless
 *     the whole flight is shorter than `skipFirstSeconds` (then sampling starts at
 *     launch). Every point sits downrange of the camera.
 *  2. Express each sample about the camera as world azimuth (0 = straight
 *     downrange −Z, + toward +X) and elevation (0 = horizontal, + up).
 *  3. Centre the aim on the angular bounding box midpoint (azC, elC). In that
 *     roll-free camera basis (forward D, right R, up U below) measure every
 *     sample's exact tangent-plane offsets r/f = dot(d, R)/dot(d, D) and
 *     u/f = dot(d, U)/dot(d, D) — these are the quantities a perspective camera
 *     compares against tan(fov / 2).
 *  4. Required vertical FOV: tan(vfov / 2) ≥ max(max|u/f|, max|r/f| / aspect)
 *     × (1 + marginPct / 100). Checking the horizontal span against the aspect
 *     is what lets portrait phones bind horizontally (a slice's azimuth span
 *     needs a wider lens on a tall viewport).
 *  5. Clamp: vfov = max(fovMinDeg, required), up to fovMaxDeg. If the required FOV
 *     exceeds fovMaxDeg the full arc cannot fit: the aim is re-centred on the
 *     apex + descending half + landing (all samples with t ≥ apex time) at
 *     fovMaxDeg, cropping the earliest climb instead of the landing.
 *  6. `framedCount` reports how many bound samples lie inside the final frustum
 *     (exact test); it equals `sampleCount` unless the FOV clamp cropped samples.
 */

/** Plain mutable 3-component vector (structurally compatible with THREE.Vector3, so camera.ts can pass its scratch vectors). */
export interface Vec3Out {
  x: number;
  y: number;
  z: number;
}

/** Result of the arc framing: where to aim from the fixed camera position and how wide a lens to use. */
export interface ArcFraming {
  /** Vertical FOV after clamping to [fovMinDeg, fovMaxDeg], degrees. */
  readonly fovDeg: number;
  /** Aim azimuth, degrees: 0 = straight downrange (−Z), positive = toward +X (right). */
  readonly azimuthDeg: number;
  /** Aim elevation, degrees: 0 = horizontal, positive = up. */
  readonly elevationDeg: number;
  /** True when the full arc did not fit at fovMaxDeg and the aim was re-centred on apex + descent + landing. */
  readonly clamped: boolean;
  /** Bound samples inside the final frustum (less than `sampleCount` only when the early climb was cropped). */
  readonly framedCount: number;
  /** Total bound samples: `sampleCount` uniform samples + the exact apex when it lies in the sampled window. */
  readonly sampleCount: number;
}

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

// --- Roll-free camera basis ---------------------------------------------------
// A camera aimed at world azimuth `az` (+ toward +X from −Z) and elevation `el`
// (+ up), with world +Y as its up reference (no roll — the same basis THREE's
// lookAt builds for a camera with a horizontal right vector):
//   D = ( cos el · sin az,  sin el,  −cos el · cos az)   view direction
//   R = ( cos az,          0,         sin az         )   right (horizontal)
//   U = (−sin el · sin az, cos el,   sin el · cos az)   up
// R × U = −D, so (R, U, −D) is a right-handed rotation = THREE camera axes.

/** Forward (view) direction at aim azimuth `azRad` / elevation `elRad`, written into `out`. */
export function aimForward(azRad: number, elRad: number, out: Vec3Out): Vec3Out {
  const cosEl = Math.cos(elRad);
  out.x = cosEl * Math.sin(azRad);
  out.y = Math.sin(elRad);
  out.z = -cosEl * Math.cos(azRad);
  return out;
}

/** Horizontal right axis at aim azimuth `azRad`, written into `out`. */
export function aimRight(azRad: number, out: Vec3Out): Vec3Out {
  out.x = Math.cos(azRad);
  out.y = 0;
  out.z = Math.sin(azRad);
  return out;
}

/** Up axis at aim azimuth `azRad` / elevation `elRad`, written into `out`. */
export function aimUp(azRad: number, elRad: number, out: Vec3Out): Vec3Out {
  const sinEl = Math.sin(elRad);
  const cosEl = Math.cos(elRad);
  out.x = -sinEl * Math.sin(azRad);
  out.y = cosEl;
  out.z = sinEl * Math.cos(azRad);
  return out;
}

// --- Internals -----------------------------------------------------------------

interface ArcSample {
  /** Time since launch, seconds. */
  readonly t: number;
  /** World position, metres. */
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** World azimuth / elevation about the camera, radians. */
  readonly az: number;
  readonly el: number;
}

/** Reused scratch for the per-sample frustum projection (never escapes this module). */
const projection = { inside: false, r: 0, u: 0 };

/** Builds an arc sample at time `t` (closed-form position → azimuth/elevation about the camera). */
function sampleAt(plan: LaunchParams, t: number, cameraPos: Vec3, point: FlightPoint): ArcSample {
  flightPositionAt(plan, t, point);
  const dx = point.x - cameraPos[0];
  const dy = point.y - cameraPos[1];
  const dz = point.z - cameraPos[2];
  return {
    t,
    x: point.x,
    y: point.y,
    z: point.z,
    az: Math.atan2(dx, -dz), // all samples sit downrange of the tee camera (−dz > 0)
    el: Math.atan2(dy, Math.hypot(dx, dz)),
  };
}

/**
 * Projects sample `s` into the camera basis at aim (az, el): `r` = right offset /
 * forward distance, `u` = up offset / forward distance (the tangent-plane
 * coordinates the perspective frustum bounds). `inside` is false when the sample
 * is not in front of the camera (never happens for a tee camera; defensive).
 */
function projectSample(s: ArcSample, cameraPos: Vec3, az: number, el: number): typeof projection {
  const dx = s.x - cameraPos[0];
  const dy = s.y - cameraPos[1];
  const dz = s.z - cameraPos[2];
  const cosAz = Math.cos(az);
  const sinAz = Math.sin(az);
  const cosEl = Math.cos(el);
  const sinEl = Math.sin(el);
  const f = dx * cosEl * sinAz + dy * sinEl - dz * cosEl * cosAz;
  const r = dx * cosAz + dz * sinAz;
  const u = -dx * sinEl * sinAz + dy * cosEl + dz * sinEl * cosAz;
  if (!(f > 1e-9)) {
    projection.inside = false;
    projection.r = Infinity;
    projection.u = Infinity;
    return projection;
  }
  projection.inside = true;
  projection.r = r / f;
  projection.u = u / f;
  return projection;
}

/** Midpoint of the angular bounding box of every sample with t ≥ `minT` (radians). */
function angularCentre(samples: readonly ArcSample[], minT: number): { az: number; el: number } {
  let azMin = Infinity;
  let azMax = -Infinity;
  let elMin = Infinity;
  let elMax = -Infinity;
  for (const s of samples) {
    if (s.t < minT) continue;
    if (s.az < azMin) azMin = s.az;
    if (s.az > azMax) azMax = s.az;
    if (s.el < elMin) elMin = s.el;
    if (s.el > elMax) elMax = s.el;
  }
  return { az: (azMin + azMax) / 2, el: (elMin + elMax) / 2 };
}

/**
 * Smallest tan(vfov / 2) that fits all samples around aim (az, el) with margin:
 * the worst tangent-plane half-extent (vertical |u|, or horizontal |r| divided by
 * the viewport aspect) scaled by `marginFactor`. Infinity if a sample is behind.
 */
function requiredHalfTan(
  samples: readonly ArcSample[],
  cameraPos: Vec3,
  az: number,
  el: number,
  aspect: number,
  marginFactor: number,
): number {
  let maxU = 0;
  let maxR = 0;
  for (const s of samples) {
    const p = projectSample(s, cameraPos, az, el);
    if (!p.inside) return Infinity;
    const absU = Math.abs(p.u);
    const absR = Math.abs(p.r);
    if (absU > maxU) maxU = absU;
    if (absR > maxR) maxR = absR;
  }
  return Math.max(maxU, maxR / aspect) * marginFactor;
}

/** How many samples fall inside the frustum with aim (az, el) and vertical FOV `fovRad` on a viewport of `aspect` (exact test). */
function countFramed(
  samples: readonly ArcSample[],
  cameraPos: Vec3,
  az: number,
  el: number,
  fovRad: number,
  aspect: number,
): number {
  const tanV = Math.tan(fovRad / 2);
  const tanH = tanV * aspect;
  let inside = 0;
  for (const s of samples) {
    const p = projectSample(s, cameraPos, az, el);
    if (p.inside && Math.abs(p.u) <= tanV && Math.abs(p.r) <= tanH) inside += 1;
  }
  return inside;
}

// --- Public framing ------------------------------------------------------------

/**
 * Computes the single arc-preview camera framing for a launch plan, looking from
 * the FIXED tee camera position `cameraPos` on a viewport of the given `aspect`
 * (width / height). Returns null when the shot never flies (MISS) or the flight
 * time is degenerate — the caller then leaves the camera on the tee framing.
 * Allocation happens only here (once per shot at FLIGHT enter), never per frame.
 */
export function computeArcFraming(plan: LaunchParams, cameraPos: Vec3, aspect: number): ArcFraming | null {
  if (!plan.hasFlight) return null; // MISS: no arc to frame
  const duration = flightDurationSeconds(plan);
  if (!(duration > 0)) return null;

  const arc = config.camera.arcPreview;
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;

  // Skip-first window: drop the launch moment; a flight shorter than the skip is sampled whole.
  const skip = arc.skipFirstSeconds;
  const tStart = skip > 0 && skip < duration ? skip : 0;

  // 1. Uniform closed-form samples over [tStart, duration] (k = 0 is tStart, k = count − 1 is the exact landing point).
  const count = Math.max(2, Math.floor(arc.sampleCount));
  const point: FlightPoint = { t: 0, x: 0, y: 0, z: 0 };
  const samples: ArcSample[] = [];
  for (let i = 0; i < count; i += 1) {
    const t = tStart + ((duration - tStart) * i) / (count - 1);
    samples.push(sampleAt(plan, t, cameraPos, point));
  }
  // The exact apex is always a bound sample when it lies inside the sampled window
  // (apex time v_y / g is ≥ 0.2 s for every valid shot, so with skip 0.1 s it always is).
  const apex = flightApexPoint(plan);
  const apexInside = apex.t >= tStart && apex.t <= duration;
  if (apexInside) samples.push(sampleAt(plan, apex.t, cameraPos, point));

  const fovMin = Math.min(arc.fovMinDeg, arc.fovMaxDeg);
  const fovMax = Math.max(arc.fovMinDeg, arc.fovMaxDeg);
  const marginFactor = 1 + Math.max(0, arc.marginPct) / 100;

  // 2–4. Full-arc bounding box centre → exact required vertical FOV.
  const full = angularCentre(samples, -Infinity);
  const halfTanFull = requiredHalfTan(samples, cameraPos, full.az, full.el, safeAspect, marginFactor);
  const fovNeeded = 2 * Math.atan(halfTanFull) * RAD_TO_DEG;

  let az = full.az;
  let el = full.el;
  let fovDeg = Math.max(fovMin, fovNeeded);
  let clamped = false;

  if (fovNeeded > fovMax) {
    // 5. Clamp: the full arc cannot fit at fovMax. Re-centre on the apex + descent +
    //    landing (t ≥ apex time) so the important half of the arc stays framed and
    //    the earliest climb is what gets cropped.
    const priorityStart = apexInside ? apex.t : tStart;
    const descending = angularCentre(samples, priorityStart);
    az = descending.az;
    el = descending.el;
    fovDeg = fovMax;
    clamped = true;
  } else {
    fovDeg = Math.min(fovDeg, fovMax);
  }

  return {
    fovDeg,
    azimuthDeg: az * RAD_TO_DEG,
    elevationDeg: el * RAD_TO_DEG,
    clamped,
    framedCount: countFramed(samples, cameraPos, az, el, fovDeg * DEG_TO_RAD, safeAspect),
    sampleCount: samples.length,
  };
}
