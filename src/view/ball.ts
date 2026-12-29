import * as THREE from 'three';
import { config } from '../config';

/**
 * Ball view (M1 + M4): the real-scale white dimpled ball sitting on a chunky
 * cartoon tee, with a soft dark blob shadow on the ground underneath (no shadow
 * maps — PLAN.md §3, §13). M4 moves it: `setPose` places the ball + its blob
 * shadow (ground projection; the blob shrinks/fades with height so it sells the
 * arc), `spin` rolls the sphere with its ground velocity, `reset` re-tees it.
 * The ball material has `fog: false` (PLAN §10 M4): the close-up tee fog would
 * otherwise blacken the ball as soon as it leaves the ~3 m bubble — with fog
 * off it reads as a bright object crossing the black void (the ground keeps its
 * fog; M6 adds a flight fog for the drone camera / arc debug view).
 *
 * M6 minimum apparent size (PLAN §10 M4 finding): `setApparentScale(scale)`
 * scales the ball mesh and the blob shadow together so the ball never renders
 * smaller than `scene.ball.minApparentPx` CSS pixels (the camera rig computes
 * the factor every frame from distance + FOV + viewport height; 1 at the tee).
 * Scaling the ball mesh scales the sphere about its own centre, so the ball's
 * world position is untouched.
 */

/** Dimple texture canvas size, px (2:1, matching SphereGeometry's UV layout). */
const DIMPLE_CANVAS_WIDTH_PX = 512;
const DIMPLE_CANVAS_HEIGHT_PX = 256;
/** Dimple radius as a fraction of the horizontal dimple spacing. */
const DIMPLE_RADIUS_FACTOR = 0.36;
/** Rows closer to a pole than asin(this) ≈ 25° are left out (UVs pinch too hard there). */
const DIMPLE_POLE_CUTOFF_SIN = 0.42;
/** Ball tessellation (smooth enough to read as a circle at ~100 px). */
const BALL_WIDTH_SEGMENTS = 48;
const BALL_HEIGHT_SEGMENTS = 32;
/** Tee shape constants not worth a config dial: low-poly faceted look. */
const TEE_RADIAL_SEGMENTS = 10;
const TEE_BOTTOM_RADIUS_M = 0.0022;
const TEE_STEM_TOP_RADIUS_M = 0.0038;
/** Blob shadow canvas size, px. */
const SHADOW_CANVAS_PX = 128;
/** Lifts the shadow plane a hair off the ground so it never z-fights the field. */
const SHADOW_Y_M = 0.001;
/** Scratch rotation axis for the roll spin (module-level: never allocated per frame). */
const spinAxis = new THREE.Vector3();

export interface BallView {
  /** Root group at the tee (world origin); ball, tee and shadow live inside it. */
  readonly root: THREE.Group;
  /** The ball mesh; its centre sits at (0, teeCentreY, 0) on the tee. M4 moves this. */
  readonly ball: THREE.Mesh;
  /** Blob shadow disc lying on the ground under the ball. */
  readonly shadow: THREE.Mesh;
  /** Height of the ball's centre while it sits on the tee, metres. */
  readonly teeCentreY: number;
  /**
   * Places the ball centre at world (x, y, z), moves the blob shadow to the
   * ball's ground projection (x, z) and shrinks/fades it with the ball's height
   * above the ground. Allocation-free.
   */
  setPose(x: number, y: number, z: number): void;
  /**
   * Spins the ball about the horizontal axis perpendicular to ground velocity
   * (vx, vz) for `dt` seconds at speed / radius (cheap rolling-ball cue).
   */
  spin(dt: number, vx: number, vz: number): void;
  /**
   * M6 minimum apparent size: uniform scale factor applied to the ball mesh and
   * the blob shadow (≥ 1; 1 at the tee framing). Cheap: writes only on change.
   */
  setApparentScale(scale: number): void;
  /** Re-tees the ball at the origin on the tee with no spin and the full blob shadow. */
  reset(): void;
}

/** Height of the ball centre on the tee: rim height − how far it seats + its radius. */
export function teedBallCentreY(): number {
  const { heightM, seatDepthM } = config.scene.tee;
  return heightM - seatDepthM + config.scene.ball.radiusM;
}

/**
 * Canvas dimple map: the ball base colour with soft grey dimples in staggered
 * rows. Kept cartoon-subtle — a hint of pattern, not realistic bump shading.
 */
function createDimpleTexture(): THREE.CanvasTexture {
  const { color, dimpleStrength, dimpleColumns, dimpleRows } = config.scene.ball;

  const canvas = document.createElement('canvas');
  canvas.width = DIMPLE_CANVAS_WIDTH_PX;
  canvas.height = DIMPLE_CANVAS_HEIGHT_PX;
  const ctx = canvas.getContext('2d');
  if (ctx === null) {
    throw new Error('[golf-hackers] 2D canvas context unavailable for the ball dimple texture');
  }

  ctx.fillStyle = color;
  ctx.fillRect(0, 0, DIMPLE_CANVAS_WIDTH_PX, DIMPLE_CANVAS_HEIGHT_PX);

  // Dimple ink = base colour darkened by dimpleStrength (computed in sRGB for a
  // perceptually even step, then written as #rrggbb + alpha stops).
  const base = new THREE.Color(color);
  const dimpleInk = `#${base.clone().multiplyScalar(1 - THREE.MathUtils.clamp(dimpleStrength, 0, 1)).getHexString()}`;

  const columns = Math.max(1, Math.round(dimpleColumns));
  const rows = Math.max(1, Math.round(dimpleRows));
  const stepX = DIMPLE_CANVAS_WIDTH_PX / columns;
  const stepY = DIMPLE_CANVAS_HEIGHT_PX / rows;
  const radius = stepX * DIMPLE_RADIUS_FACTOR;

  for (let row = 0; row < rows; row += 1) {
    const cy = (row + 0.5) * stepY;
    // Sphere UVs pinch toward the poles: sin(polar angle) is the horizontal
    // compression there. Skip the tiny polar caps (no smeared petals) and widen
    // each dimple in U by 1/sin so it still reads as a round dot on the sphere.
    const sinPolar = Math.sin((cy / DIMPLE_CANVAS_HEIGHT_PX) * Math.PI);
    if (sinPolar < DIMPLE_POLE_CUTOFF_SIN) continue;
    const stretchX = 1 / sinPolar;
    const wrapSpan = radius * stretchX; // widest horizontal reach of this row's dimples, px
    const offsetX = row % 2 === 0 ? 0 : stepX / 2;

    for (let col = 0; col < columns; col += 1) {
      const cx = offsetX + (col + 0.5) * stepX;
      // Draw the wrapped copies too so the pattern tiles seamlessly around the ball.
      for (const shift of [-DIMPLE_CANVAS_WIDTH_PX, 0, DIMPLE_CANVAS_WIDTH_PX]) {
        const x = cx + shift;
        if (x + wrapSpan < 0 || x - wrapSpan > DIMPLE_CANVAS_WIDTH_PX) continue;
        ctx.save();
        ctx.translate(x, cy);
        ctx.scale(stretchX, 1);
        const gradient = ctx.createRadialGradient(0, 0, 0, 0, 0, radius);
        gradient.addColorStop(0, `${dimpleInk}f2`);
        gradient.addColorStop(0.55, `${dimpleInk}b8`);
        gradient.addColorStop(1, `${dimpleInk}00`);
        ctx.fillStyle = gradient;
        ctx.beginPath();
        ctx.arc(0, 0, radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.name = 'ball-dimple';
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.anisotropy = 4;
  return texture;
}

/** Radial black-to-transparent gradient used as the blob shadow's alpha mask. */
function createShadowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = SHADOW_CANVAS_PX;
  canvas.height = SHADOW_CANVAS_PX;
  const ctx = canvas.getContext('2d');
  if (ctx === null) {
    throw new Error('[golf-hackers] 2D canvas context unavailable for the blob shadow texture');
  }

  const half = SHADOW_CANVAS_PX / 2;
  const gradient = ctx.createRadialGradient(half, half, 0, half, half, half);
  gradient.addColorStop(0, 'rgba(0, 0, 0, 0.95)');
  gradient.addColorStop(0.5, 'rgba(0, 0, 0, 0.6)');
  gradient.addColorStop(0.85, 'rgba(0, 0, 0, 0.16)');
  gradient.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, SHADOW_CANVAS_PX, SHADOW_CANVAS_PX);

  const texture = new THREE.CanvasTexture(canvas);
  texture.name = 'ball-shadow-blob';
  return texture;
}

/**
 * Converts a geometry to non-indexed with per-face normals, which gives the
 * chunky faceted low-poly look on the tee (MeshToonMaterial has no flatShading flag).
 */
function faceted(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  const flat = geometry.toNonIndexed();
  flat.computeVertexNormals();
  return flat;
}

/** Builds the ball + tee + blob shadow and returns handles to its parts. */
export function createBall(gradientMap: THREE.Texture): BallView {
  const { radiusM } = config.scene.ball;
  const tee = config.scene.tee;
  const shadowCfg = config.scene.shadow;

  const root = new THREE.Group();
  root.name = 'ball-view';

  // --- Ball: toon-shaded sphere with the generated dimple colour map ---------
  const ballGeometry = new THREE.SphereGeometry(radiusM, BALL_WIDTH_SEGMENTS, BALL_HEIGHT_SEGMENTS);
  const ballMaterial = new THREE.MeshToonMaterial({
    map: createDimpleTexture(), // carries the ball's base colour too, so material colour stays white
    gradientMap,
    fog: false, // M4: stay bright across the black void — see module comment
  });
  const teeCentreY = teedBallCentreY();
  const ball = new THREE.Mesh(ballGeometry, ballMaterial);
  ball.name = 'ball';
  ball.position.set(0, teeCentreY, 0);
  root.add(ball);

  // --- Tee: faceted stem cylinder + flared cup cone, low-poly toon -----------
  const stemHeight = Math.max(0.001, tee.heightM - tee.cupHeightM);
  const teeMaterial = new THREE.MeshToonMaterial({
    color: tee.color,
    gradientMap,
  });

  const stem = new THREE.Mesh(
    faceted(new THREE.CylinderGeometry(TEE_STEM_TOP_RADIUS_M, TEE_BOTTOM_RADIUS_M, stemHeight, TEE_RADIAL_SEGMENTS)),
    teeMaterial,
  );
  stem.name = 'tee-stem';
  stem.position.set(0, stemHeight / 2, 0);
  root.add(stem);

  const cup = new THREE.Mesh(
    faceted(new THREE.CylinderGeometry(tee.cupRadiusM, TEE_STEM_TOP_RADIUS_M, tee.cupHeightM, TEE_RADIAL_SEGMENTS)),
    teeMaterial,
  );
  cup.name = 'tee-cup';
  cup.position.set(0, stemHeight + tee.cupHeightM / 2, 0);
  root.add(cup);

  // --- Blob shadow: flattened radial-gradient disc on the ground --------------
  const shadowSize = shadowCfg.radiusM * 2;
  const shadowGeometry = new THREE.PlaneGeometry(shadowSize, shadowSize);
  shadowGeometry.rotateX(-Math.PI / 2);
  const shadowMaterial = new THREE.MeshBasicMaterial({
    map: createShadowTexture(),
    transparent: true,
    opacity: shadowCfg.opacity,
    depthWrite: false,
    fog: false,
  });
  const shadow = new THREE.Mesh(shadowGeometry, shadowMaterial);
  shadow.name = 'ball-shadow';
  shadow.position.set(0, SHADOW_Y_M, 0);
  shadow.renderOrder = 1; // after the opaque ground
  root.add(shadow);

  // Blob height fade inputs (M4): linear in the ball's bottom height above ground.
  const fadeHeightM = Math.max(1e-3, shadowCfg.flightFadeHeightM);
  const minScale = shadowCfg.flightMinScale;
  const minOpacity = shadowCfg.flightMinOpacity;
  let lastShadowT = -1; // cached so steady-state poses skip redundant writes
  let heightScale = 1; // blob scale from the ball's height above ground (M4)
  let apparentScale = 1; // M6 minimum-apparent-size factor (ball + blob)

  /** Writes the combined scale: ball mesh × apparentScale, blob × heightScale × apparentScale. */
  const applyScale = (): void => {
    ball.scale.setScalar(apparentScale);
    shadow.scale.setScalar(heightScale * apparentScale);
  };

  return {
    root,
    ball,
    shadow,
    teeCentreY,

    setPose(x: number, y: number, z: number): void {
      ball.position.set(x, y, z);
      shadow.position.x = x;
      shadow.position.z = z;

      const height = Math.max(0, y - radiusM);
      const t = Math.min(1, height / fadeHeightM);
      if (t !== lastShadowT) {
        lastShadowT = t;
        heightScale = 1 + (minScale - 1) * t;
        applyScale();
        shadowMaterial.opacity = shadowCfg.opacity + (minOpacity - shadowCfg.opacity) * t;
      }
    },

    setApparentScale(scale: number): void {
      const next = scale > 1 ? scale : 1;
      if (next === apparentScale) return;
      apparentScale = next;
      applyScale();
    },

    spin(dt: number, vx: number, vz: number): void {
      const speed = Math.sqrt(vx * vx + vz * vz);
      if (speed <= 0 || dt <= 0) return;
      // Rolling without slipping toward v: axis = up × v / |v| = (vz, 0, −vx) / |v|.
      spinAxis.set(vz / speed, 0, -vx / speed);
      ball.rotateOnWorldAxis(spinAxis, (speed * dt) / radiusM);
    },

    reset(): void {
      ball.position.set(0, teeCentreY, 0);
      ball.quaternion.identity();
      shadow.position.set(0, SHADOW_Y_M, 0);
      shadowMaterial.opacity = shadowCfg.opacity;
      lastShadowT = 0;
      heightScale = 1;
      apparentScale = 1;
      applyScale();
    },
  };
}
