import * as THREE from 'three';
import { config } from '../config';

/**
 * Ball view (M1 + M4 + M8): the real-scale white dimpled ball sitting on a chunky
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
 *
 * M8 art lift (PLAN §11 — presentation only, all in-material):
 *   - the dimples get a BAKED TANGENT-SPACE NORMAL MAP generated from the same
 *     staggered dimple layout as the colour map (each dimple is a smooth
 *     spherical depression, so the key light models them instead of a flat
 *     grey dot); `scene.ball.dimpleNormalStrength` is the material normalScale;
 *   - a stylised RIM LIGHT (cool edge glow at the silhouette) and a small
 *     GLOSS sheen from the key light are added to the toon output through an
 *     in-material `onBeforeCompile` injection — no post-processing pipeline
 *     (PLAN §11), no shadow maps;
 *   - M8 juice: `punchImpact` / touchdown squash (a scale tween on the ball
 *     mesh — its position still follows the simulation exactly), a blob-shadow
 *     impact pulse, and a landing hook (`onLand`) the stage uses to spawn the
 *     pooled dust puff. Touchdown is detected inside `setPose` from the ball's
 *     exact simulated pose (a descent onto the ground plane), so the STATES and
 *     the simulation stay untouched.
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

/** M8 hooks the stage attaches (dust puffs etc.). */
export interface BallViewHooks {
  /** Touchdown detected at world (x, z) — presentation only; the sim is untouched. */
  onLand(x: number, z: number): void;
}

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
   * above the ground. Allocation-free. Also detects touchdown (M8 landing juice).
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
  /**
   * M8: advances the squash / shadow-pulse clocks and applies the combined
   * scale. Call once per frame with the frame's dt (allocation-free).
   */
  update(dt: number): void;
  /** M8 contact punch: a brief squash tween (position still follows the sim). */
  punchImpact(): void;
  /** Re-tees the ball at the origin on the tee with no spin and the full blob shadow. */
  reset(): void;
}

/** Height of the ball centre on the tee: rim height − how far it seats + its radius. */
export function teedBallCentreY(): number {
  const { heightM, seatDepthM } = config.scene.tee;
  return heightM - seatDepthM + config.scene.ball.radiusM;
}

/** One dimple site in canvas space (centre + horizontal stretch for its polar row). */
interface DimpleSite {
  cx: number;
  cy: number;
  stretchX: number;
}

interface DimpleLayout {
  widthPx: number;
  heightPx: number;
  /** Un-stretched dimple radius, px (the row drawing stretches it horizontally). */
  radiusPx: number;
  stepX: number;
  sites: DimpleSite[];
}

/**
 * The staggered dimple layout shared by the colour map (M1) and the M8 normal
 * map: rows across the canvas with wrapped copies so the pattern tiles
 * seamlessly around the sphere. Rows near the poles are skipped (UVs pinch);
 * each kept row's dimples are drawn stretched by 1/sin(polar) so they read as
 * round dots ON THE SPHERE.
 */
function createDimpleLayout(): DimpleLayout {
  const { dimpleColumns, dimpleRows } = config.scene.ball;
  const widthPx = DIMPLE_CANVAS_WIDTH_PX;
  const heightPx = DIMPLE_CANVAS_HEIGHT_PX;
  const columns = Math.max(1, Math.round(dimpleColumns));
  const rows = Math.max(1, Math.round(dimpleRows));
  const stepX = widthPx / columns;
  const stepY = heightPx / rows;
  const radiusPx = stepX * DIMPLE_RADIUS_FACTOR;

  const sites: DimpleSite[] = [];
  for (let row = 0; row < rows; row += 1) {
    const cy = (row + 0.5) * stepY;
    // Sphere UVs pinch toward the poles: sin(polar angle) is the horizontal
    // compression there. Skip the tiny polar caps (no smeared petals).
    const sinPolar = Math.sin((cy / heightPx) * Math.PI);
    if (sinPolar < DIMPLE_POLE_CUTOFF_SIN) continue;
    const stretchX = 1 / sinPolar;
    const offsetX = row % 2 === 0 ? 0 : stepX / 2;
    for (let col = 0; col < columns; col += 1) {
      sites.push({ cx: offsetX + (col + 0.5) * stepX, cy, stretchX });
    }
  }
  return { widthPx, heightPx, radiusPx, stepX, sites };
}

/**
 * Canvas dimple colour map: the ball base colour with soft grey dimples in
 * staggered rows. Kept cartoon-subtle (M8: subtler than M1 — the dimples shade
 * primarily through the baked normal map now).
 */
function createDimpleTexture(layout: DimpleLayout): THREE.CanvasTexture {
  const { color, dimpleStrength } = config.scene.ball;
  const { widthPx, heightPx, radiusPx, sites } = layout;

  const canvas = document.createElement('canvas');
  canvas.width = widthPx;
  canvas.height = heightPx;
  const ctx = canvas.getContext('2d');
  if (ctx === null) {
    throw new Error('[golf-hackers] 2D canvas context unavailable for the ball dimple texture');
  }

  ctx.fillStyle = color;
  ctx.fillRect(0, 0, widthPx, heightPx);

  // Dimple ink = base colour darkened by dimpleStrength (computed in sRGB for a
  // perceptually even step, then written as #rrggbb + alpha stops).
  const base = new THREE.Color(color);
  const dimpleInk = `#${base.clone().multiplyScalar(1 - THREE.MathUtils.clamp(dimpleStrength, 0, 1)).getHexString()}`;

  for (const site of sites) {
    // Draw the wrapped copies too so the pattern tiles seamlessly around the ball.
    const wrapSpan = site.stretchX * radiusPx; // widest horizontal reach of this row's dimples, px
    for (const shift of [-widthPx, 0, widthPx]) {
      const x = site.cx + shift;
      if (x + wrapSpan < 0 || x - wrapSpan > widthPx) continue;
      ctx.save();
      ctx.translate(x, site.cy);
      ctx.scale(site.stretchX, 1);
      const gradient = ctx.createRadialGradient(0, 0, 0, 0, 0, radiusPx);
      gradient.addColorStop(0, `${dimpleInk}f2`);
      gradient.addColorStop(0.55, `${dimpleInk}b8`);
      gradient.addColorStop(1, `${dimpleInk}00`);
      ctx.fillStyle = gradient;
      ctx.beginPath();
      ctx.arc(0, 0, radiusPx, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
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

/**
 * M8: baked tangent-space dimple NORMAL map (RGBA DataTexture) generated from
 * the same layout as the colour map. Each dimple is a smooth spherical
 * depression: the surface normal leans toward the dimple's centre, peaking
 * mid-bowl (sin profile) and blending seamlessly back to flat at the rim.
 *
 * Encoding: R = +u (east) component, G = +v (toward the top pole) component,
 * B = out-of-surface, A = 255 — the standard tangent-space layout three's
 * derivative-based TBN expects (no tangent attribute needed on the sphere).
 *
 * The map is baked at full strength; `scene.ball.dimpleNormalStrength` is
 * applied live as the material's `normalScale`.
 */
function createDimpleNormalTexture(layout: DimpleLayout): THREE.DataTexture {
  const { widthPx, heightPx, radiusPx, sites } = layout;
  // Dimple arc radius in ball radii (the un-stretched canvas radius maps to the
  // same arc north/south: radiusPx / heightPx × π ball radii).
  const dimpleArcRadius = (radiusPx / heightPx) * Math.PI;
  const eastArcPerPx = (2 * Math.PI) / widthPx; // × sin(polar) at the pixel's latitude
  const northArcPerPx = Math.PI / heightPx;

  const data = new Uint8Array(widthPx * heightPx * 4);
  // Sites are pushed row by row, so group them per row once (a row is a run of
  // equal cy). Nearest-site searches then only look inside the pixel's row —
  // rows never overlap vertically (stepY > 2 × radiusPx for sane counts).
  const rowSitesList: DimpleSite[][] = [];
  {
    let rowSites: DimpleSite[] = [];
    let rowCy = Number.NaN;
    for (const site of sites) {
      if (site.cy !== rowCy) {
        if (rowSites.length > 0) rowSitesList.push(rowSites);
        rowSites = [];
        rowCy = site.cy;
      }
      rowSites.push(site);
    }
    if (rowSites.length > 0) rowSitesList.push(rowSites);
  }

  for (let py = 0; py < heightPx; py += 1) {
    const sinPolar = Math.sin((py / heightPx) * Math.PI);
    // Nearest row: pick the row whose cy is closest to this pixel's centre.
    const rowCentreY = py + 0.5;
    let bestRow = rowSitesList[0]!;
    for (const row of rowSitesList) {
      if (Math.abs(row[0]!.cy - rowCentreY) < Math.abs(bestRow[0]!.cy - rowCentreY)) bestRow = row;
    }

    for (let px = 0; px < widthPx; px += 1) {
      // Nearest dimple in the row, accounting for the horizontal wrap.
      let nearest: DimpleSite | null = null;
      let bestArcSq = Number.POSITIVE_INFINITY;
      let bestEast = 0;
      let bestNorth = 0;
      for (const site of bestRow) {
        let dx = px - site.cx;
        dx = ((dx + widthPx * 1.5) % widthPx) - widthPx * 0.5;
        const dy = py - site.cy;
        // Arc-space offsets at THIS pixel's latitude (east compresses by sin).
        const east = dx * eastArcPerPx * sinPolar;
        const north = -dy * northArcPerPx; // +v = toward the top pole = negative canvas y
        const arcSq = east * east + north * north;
        if (arcSq < bestArcSq) {
          bestArcSq = arcSq;
          nearest = site;
          bestEast = east;
          bestNorth = north;
        }
      }

      let nx = 0;
      let ny = 0;
      let nz = 1;
      if (nearest !== null && bestArcSq < dimpleArcRadius * dimpleArcRadius) {
        const s = Math.sqrt(bestArcSq);
        const u = s / dimpleArcRadius; // 0 at the dimple centre, 1 at its rim
        const tilt = Math.sin(Math.PI * Math.min(1, u)); // smooth bowl, closed at both ends
        const invS = s > 1e-9 ? 1 / s : 0;
        // A depression's surface normal leans TOWARD the bowl's axis (the centre).
        nx = -bestEast * invS * tilt;
        ny = -bestNorth * invS * tilt;
        nz = Math.sqrt(Math.max(0, 1 - tilt * tilt));
      }
      const o = (py * widthPx + px) * 4;
      data[o] = Math.round(255 * (nx * 0.5 + 0.5));
      data[o + 1] = Math.round(255 * (ny * 0.5 + 0.5));
      data[o + 2] = Math.round(255 * (nz * 0.5 + 0.5));
      data[o + 3] = 255;
    }
  }

  const texture = new THREE.DataTexture(data, widthPx, heightPx, THREE.RGBAFormat);
  texture.name = 'ball-dimple-normals';
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

/** Radial black-to-transparent gradient used as the blob shadow's alpha mask. */
function createShadowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = SHADOW_CANVAS_PX;
  canvas.height = SHADOW_CANVAS_PX;
  const ctx = canvas.getContext('2d');
  if (ctx === null) {
    throw new Error('[golf-hackers] 2D canvas context unavailable for the ball shadow texture');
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

/**
 * M8: injects the stylised rim light + gloss into the ball's toon shader
 * (in-material custom shading, PLAN §11 — no post-processing). Runs right where
 * the lit colour is assembled, so fog/tonemapping/colorspace chunks stay intact.
 */
function injectRimAndGloss(material: THREE.MeshToonMaterial): void {
  const rimCfg = config.scene.ball;
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uRimColor = { value: new THREE.Color(rimCfg.rimColor) };
    shader.uniforms.uRimStrength = { value: THREE.MathUtils.clamp(rimCfg.rimStrength, 0, 1) };
    shader.uniforms.uRimPower = { value: Math.max(0.001, rimCfg.rimPower) };
    shader.uniforms.uGlossColor = { value: new THREE.Color(rimCfg.glossColor) };
    shader.uniforms.uGlossStrength = { value: THREE.MathUtils.clamp(rimCfg.glossStrength, 0, 1) };
    shader.uniforms.uGlossPower = { value: Math.max(0.001, rimCfg.glossPower) };

    shader.fragmentShader = `uniform vec3 uRimColor;
uniform float uRimStrength;
uniform float uRimPower;
uniform vec3 uGlossColor;
uniform float uGlossStrength;
uniform float uGlossPower;
${shader.fragmentShader}`;

    shader.fragmentShader = shader.fragmentShader.replace(
      'vec3 outgoingLight = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + totalEmissiveRadiance;',
      `vec3 outgoingLight = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + totalEmissiveRadiance;
	// M8 stylised rim + gloss (in-material; no post-processing pipeline).
	// (The toon stage always has one directional key light — no guard needed;
	// some GLSL preprocessors expand the NUM_DIR_LIGHTS define inside #ifdef.)
	vec3 ballN = normalize(normal);
	vec3 ballV = normalize(vViewPosition);
	float ballRim = pow(1.0 - clamp(dot(ballN, ballV), 0.0, 1.0), uRimPower);
	outgoingLight += uRimColor * (ballRim * uRimStrength);
	vec3 ballL = normalize(directionalLights[0].direction);
	float ballGloss = pow(max(dot(reflect(-ballL, ballN), ballV), 0.0), uGlossPower);
	outgoingLight += uGlossColor * (ballGloss * uGlossStrength);`,
    );
  };
}

/** Builds the ball + tee + blob shadow and returns handles to its parts. */
export function createBall(gradientMap: THREE.Texture, hooks?: BallViewHooks): BallView {
  const cfg = config.scene.ball;
  const { radiusM } = cfg;
  const tee = config.scene.tee;
  const shadowCfg = config.scene.shadow;
  const juice = config.anim.landJuice;
  const impactSquash = config.anim.impactSquash;

  const root = new THREE.Group();
  root.name = 'ball-view';

  // --- Ball: toon-shaded sphere, dimple normal map + rim light + gloss (M8) ---
  const layout = createDimpleLayout();
  const ballGeometry = new THREE.SphereGeometry(radiusM, BALL_WIDTH_SEGMENTS, BALL_HEIGHT_SEGMENTS);
  const ballMaterial = new THREE.MeshToonMaterial({
    map: createDimpleTexture(layout), // carries the ball's base colour too, so material colour stays white
    normalMap: createDimpleNormalTexture(layout), // M8: dimples catch the key light
    gradientMap,
    fog: false, // M4: stay bright across the black void — see module comment
  });
  const normalStrength = THREE.MathUtils.clamp(cfg.dimpleNormalStrength, 0, 4);
  ballMaterial.normalScale.set(normalStrength, normalStrength);
  injectRimAndGloss(ballMaterial);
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
  shadow.renderOrder = 2; // after the opaque ground + the M8 ground-AO disc (renderOrder 1)
  root.add(shadow);

  // Blob height fade inputs (M4): linear in the ball's bottom height above ground.
  const fadeHeightM = Math.max(1e-3, shadowCfg.flightFadeHeightM);
  const minScale = shadowCfg.flightMinScale;
  const minOpacity = shadowCfg.flightMinOpacity;
  let lastShadowT = -1; // cached so steady-state poses skip redundant writes
  let heightScale = 1; // blob scale from the ball's height above ground (M4)
  let apparentScale = 1; // M6 minimum-apparent-size factor (ball + blob)

  // --- M8 squash / shadow-pulse state (presentation only) ---------------------
  const easeOutCubic = (t: number): number => 1 - Math.pow(1 - t, 3);
  let squashT = 1; // 0 at punch → 1 settled
  let squashMs = 1;
  let squashAmt = 0;
  let stretchAmt = 0;
  let pulseT = 1;
  let pulseMs = 1;
  let pulseAmt = 0;
  /** Previous simulated pose y — touchdown detection (M8). */
  let prevPoseY = teeCentreY;

  const easeNow = (): number => easeOutCubic(Math.min(1, squashT));

  /** Writes the combined scale: ball × (squash × apparentScale), blob × (height × pulse × apparentScale). */
  const applyScales = (): void => {
    const settle = 1 - easeNow(); // 1 at punch start → 0 settled
    const sy = apparentScale * (1 - squashAmt * settle);
    const sxz = apparentScale * (1 + stretchAmt * settle);
    ball.scale.set(sxz, sy, sxz);
    const pulse = 1 + pulseAmt * (1 - easeOutCubic(Math.min(1, pulseT)));
    shadow.scale.setScalar(heightScale * apparentScale * pulse);
  };

  const punch = (ms: number, squash: number, stretch: number): void => {
    squashT = 0;
    squashMs = Math.max(1, ms);
    squashAmt = THREE.MathUtils.clamp(squash, 0, 0.9);
    stretchAmt = THREE.MathUtils.clamp(stretch, 0, 0.9);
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

      // M8 touchdown detection from the exact simulated pose: a descent onto the
      // ground plane (roll keeps y pinned at the ball radius, so this fires once
      // per shot; the tee sits higher and re-tees move UP, never down).
      const wasAbove = prevPoseY - radiusM > radiusM * 0.2;
      const isDown = y <= radiusM + 0.002;
      if (hooks !== undefined && wasAbove && isDown && prevPoseY > y) {
        punch(juice.squashMs, juice.squash, juice.stretch);
        pulseT = 0;
        pulseMs = Math.max(1, juice.shadowPulseMs);
        pulseAmt = THREE.MathUtils.clamp(juice.shadowPulse, 0, 2);
        hooks.onLand(x, z);
      }
      prevPoseY = y;

      const height = Math.max(0, y - radiusM);
      const t = Math.min(1, height / fadeHeightM);
      if (t !== lastShadowT) {
        lastShadowT = t;
        heightScale = 1 + (minScale - 1) * t;
        shadowMaterial.opacity = shadowCfg.opacity + (minOpacity - shadowCfg.opacity) * t;
      }
    },

    setApparentScale(scale: number): void {
      const next = scale > 1 ? scale : 1;
      if (next === apparentScale) return;
      apparentScale = next;
      applyScales();
    },

    update(dt: number): void {
      if (squashT < 1) {
        squashT = Math.min(1, squashT + (dt * 1000) / squashMs);
        applyScales();
      }
      if (pulseT < 1) {
        pulseT = Math.min(1, pulseT + (dt * 1000) / pulseMs);
        applyScales();
      }
    },

    punchImpact(): void {
      punch(impactSquash.ms, impactSquash.squash, impactSquash.stretch);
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
      squashT = 1;
      squashAmt = 0;
      stretchAmt = 0;
      pulseT = 1;
      pulseAmt = 0;
      prevPoseY = teeCentreY;
      applyScales();
    },
  };
}
