/**
 * Camera math (M6) — pure TypeScript, NO DOM and NO Three.js imports, so the
 * Node unit tests can import it directly. The drone-chase / fly-back rig in
 * systems/camera.ts and the ball min-apparent-size view (view/ball.ts, through
 * the rig) are the only consumers.
 */

const DEG_TO_RAD = Math.PI / 180;

/**
 * Frame-rate-independent damped-lerp step factor for stiffness `k` (1/s) over
 * `dt` seconds (PLAN §7): `x += (target − x) · factor`, where
 * `factor = 1 − e^(−k·dt)`. Composing any number of steps of any lengths over
 * the same total time leaves exactly the same remaining error `e^(−k·T)`, so
 * frame pacing never changes the path. `k ≤ 0` or `dt ≤ 0` ⇒ 0 (no motion).
 */
export function dampedLerpFactor(stiffness: number, dt: number): number {
  if (!(stiffness > 0) || !(dt > 0)) return 0;
  return 1 - Math.exp(-stiffness * dt);
}

/**
 * Cubic in-out easing on t ∈ [0, 1]: `4t³` for t < 0.5, `1 − (−2t+2)³ / 2`
 * otherwise. Endpoints are exact (t ≤ 0 ⇒ 0, t ≥ 1 ⇒ 1). Used for the
 * FLY-BACK camera/fog return (camera.flyBack.easing) and the arc debug view's
 * tee → arc pan/zoom (camera.arcPreview.easing).
 */
export function easeInOutCubic(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  if (t < 0.5) return 4 * t * t * t;
  const u = -2 * t + 2;
  return 1 - (u * u * u) / 2;
}

/** Linear interpolation a → b at t (no clamping). */
export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Apparent diameter of a sphere in CSS pixels: a sphere of radius `radiusM`
 * at distance `distanceM` from the camera, on a viewport `viewportHeightPx`
 * tall with vertical FOV `fovDeg`. Pinhole projection at the view axis:
 *   projected px = radiusM · viewportHeightPx / (distanceM · tan(fov / 2))
 * (exact for the centre of the frame; the ball is the camera's look target in
 * the chase and a point-target in the arc view). Returns 0 for degenerate
 * inputs so callers can treat that as "no constraint".
 */
export function apparentDiameterPx(
  radiusM: number,
  distanceM: number,
  fovDeg: number,
  viewportHeightPx: number,
): number {
  if (!(radiusM > 0) || !(distanceM > 0) || !(viewportHeightPx > 0) || !Number.isFinite(fovDeg)) return 0;
  const clampedFov = fovDeg < 1 ? 1 : fovDeg > 179 ? 179 : fovDeg;
  const tanHalf = Math.tan((clampedFov * DEG_TO_RAD) / 2);
  return (radiusM * viewportHeightPx) / (distanceM * tanHalf);
}

/**
 * Ball minimum-apparent-size scale (M6, PLAN §10 M4 finding): the factor to
 * apply to the real-scale ball mesh (and its blob shadow) so its on-screen
 * diameter never drops below `minApparentPx` CSS pixels.
 *   scale = max(1, minApparentPx / apparentDiameterPx(radiusM, distanceM, fovDeg, viewportHeightPx))
 * Never below 1 (scale 1 at the tee framing, where the ball is ~96 px tall at
 * 1280×800), grows linearly with distance and tan(fov/2), shrinks as the
 * viewport gets taller in CSS px (scale = minPx·distance·tan(fov/2) /
 * (radiusM·viewportHeightPx)), and eases back to exactly 1 as the camera
 * returns to the tee. `minApparentPx ≤ 0` or degenerate geometry ⇒ 1 (off).
 */
export function minimumApparentScale(
  radiusM: number,
  distanceM: number,
  fovDeg: number,
  viewportHeightPx: number,
  minApparentPx: number,
): number {
  if (!(minApparentPx > 0)) return 1;
  const px = apparentDiameterPx(radiusM, distanceM, fovDeg, viewportHeightPx);
  if (!(px > 0) || px >= minApparentPx) return 1;
  return minApparentPx / px;
}
