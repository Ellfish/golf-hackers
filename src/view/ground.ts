import * as THREE from 'three';
import { config } from '../config';
import { PROFILE, terrainAO, terrainHeight } from './terrain';

/**
 * Ground view (M1 → M9): the flat striped plane became THE HOLE — a graded-density
 * heightfield in a shallow valley around the exactly-flat physics corridor, with
 * procedural grass zones painted in-material (PLAN §10 "The Hole", §11 routing):
 *
 *   fairway — the wandering corridor (centreline + edge are seeded sines shared
 *             bit-for-bit with view/terrain.ts) with mower stripes that FOLLOW
 *             the corridor line (driven from the centre-relative coordinate);
 *   fringe  — a ring of visibly higher, tufted grass outside the fairway edge;
 *   rough   — everywhere else, coarser noise and a deeper colour;
 *   green   — an oval putting surface around the cup with its own fine mow
 *             pattern; the cup is a rimmed dark decal at the oval's centre.
 *   bunkers — (M9.6) pale sand ovals from `scene.bunkers.ovals` (the SAME
 *             ovals the ball sim captures on), with an organic wobbled lip, an
 *             inner rim that shades toward the key light and an AO-darkened
 *             floor, blended into the surrounding turf — zero extra draw calls.
 *
 * Everything is painted in one custom-injected MeshToonMaterial (same toon
 * gradient map as the rest of the stage, fogged into `scene.sky.color`) — no
 * post-processing, AO is the baked `aShade` vertex attribute (PLAN §11).
 * The M8 baked AO gradient disc under the tee stays (it grounds the near field).
 *
 * Triangle budget: the graded grid keeps ~24k tris for the whole footprint
 * (dense 3 m core about the corridor, growth-factor rings out to ground.sizeM)
 * so trees + terrain stay inside the ~50k total target (§12).
 */

/** Lifts the AO disc a hair off the ground (below the blob shadow's 0.001 m). */
const AO_Y_M = 0.0005;
/** M8 AO disc: texture size, px. */
const AO_CANVAS_PX = 128;
/**
 * M9.6: the ground shader paints at most this many bunker ovals (uniform array size;
 * keep in sync with `uBunkerOvals[4]` in the GLSL below). The physics test in
 * systems/ballistics.ts reads every configured oval, so a config with more than
 * four still captures correctly — only the paint is capped.
 */
const MAX_PAINTED_BUNKERS = 4;

/**
 * Grid nodes along one axis: a dense core (`step` spacing over [coreLo, coreHi])
 * plus growth-factor rings outward on each side until `limit` (inclusive).
 * Ascending, unique, endpoints exact.
 */
function gradedNodes(coreLo: number, coreHi: number, step: number, limit: number, growth: number): number[] {
  const nodes: number[] = [];
  for (let v = coreLo; v <= coreHi + 1e-9; v += step) nodes.push(Math.min(v, coreHi));
  let up = coreHi;
  while (up < limit - 1e-9) {
    up = up * growth;
    nodes.push(Math.min(up, limit));
  }
  let down = coreLo;
  while (down > -limit + 1e-9) {
    down = down * growth;
    nodes.push(Math.max(down, -limit));
  }
  nodes.sort((a, b) => a - b);
  return nodes;
}

/**
 * Downrange nodes: dense core over [denseMinZM, denseMaxZM] (negative =
 * downrange), then growth rings extending BELOW `denseMinZM` toward `limit`.
 * Ascending.
 */
function gradedZNodes(minZ: number, maxZ: number, step: number, limit: number, growth: number): number[] {
  const nodes: number[] = [];
  for (let v = minZ; v <= maxZ + 1e-9; v += step) nodes.push(Math.max(v, minZ));
  let v = minZ;
  while (v > -limit + 1e-9) {
    v = v * growth;
    nodes.push(Math.max(v, -limit));
  }
  nodes.sort((a, b) => a - b);
  return nodes;
}

/** Builds the heightfield geometry: positions on the terrain, baked vertex AO, indexed grid. */
function buildTerrainGeometry(): { geometry: THREE.BufferGeometry; triangles: number } {
  const t = config.scene.terrain;
  const half = config.scene.ground.sizeM / 2;
  const xNodes = gradedNodes(-t.denseHalfXM, t.denseHalfXM, t.denseStepM, half, t.gradeGrowth);
  const zNodes = gradedZNodes(t.denseMinZM, t.denseMaxZM, t.denseStepM, half, t.gradeGrowth);
  const cols = xNodes.length;
  const rows = zNodes.length;
  const vertexCount = cols * rows;

  const positions = new Float32Array(vertexCount * 3);
  const shade = new Float32Array(vertexCount);
  let v = 0;
  for (let r = 0; r < rows; r += 1) {
    const z = zNodes[r]!;
    for (let c = 0; c < cols; c += 1) {
      const x = xNodes[c]!;
      positions[v * 3] = x;
      positions[v * 3 + 1] = terrainHeight(x, z); // exactly 0 inside the corridor (physics plane)
      positions[v * 3 + 2] = z;
      shade[v] = terrainAO(x, z);
      v += 1;
    }
  }

  // Indices: two CCW-up triangles per quad (a=(r,c) b=(r,c+1) c=(r+1,c) d=(r+1,c+1)).
  const quads = (cols - 1) * (rows - 1);
  const indices = vertexCount > 65535 ? new Uint32Array(quads * 6) : new Uint16Array(quads * 6);
  let i = 0;
  for (let r = 0; r < rows - 1; r += 1) {
    for (let c = 0; c < cols - 1; c += 1) {
      const a = r * cols + c;
      const b = a + 1;
      const cc = a + cols;
      const d = cc + 1;
      indices[i] = a;
      indices[i + 1] = cc;
      indices[i + 2] = b;
      indices[i + 3] = b;
      indices[i + 4] = cc;
      indices[i + 5] = d;
      i += 6;
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('aShade', new THREE.BufferAttribute(shade, 1));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeVertexNormals();
  return { geometry, triangles: quads * 2 };
}

/**
 * Injects the turf-zone painter into the toon shader (in-material, PLAN §11).
 * The corridor profile uniforms mirror view/terrain.ts exactly (plain sines).
 */
function injectTurfShader(material: THREE.MeshToonMaterial): void {
  const turf = config.scene.turf;
  const hole = config.scene.hole;
  const color = (hex: string): THREE.Color => new THREE.Color(hex);
  const greenFringeNorm = hole.greenFringeM / Math.max(0.001, Math.min(hole.greenRadiusXM, hole.greenRadiusYM));

  // M9.6 bunker paint: the configured ovals packed as (cx, cz, rx, rz) vec4s; unused
  // slots are zero-filled and never read (uBunkerCount gates the loop).
  const bunkers = config.scene.bunkers;
  const bunkerOvals: THREE.Vector4[] = [];
  if (bunkers.enabled) {
    for (const oval of bunkers.ovals) {
      if (bunkerOvals.length >= MAX_PAINTED_BUNKERS) break;
      if (oval.radiusXM > 0 && oval.radiusZM > 0) {
        bunkerOvals.push(new THREE.Vector4(oval.centreM[0], oval.centreM[1], oval.radiusXM, oval.radiusZM));
      }
    }
  }
  const bunkerCount = bunkerOvals.length;
  while (bunkerOvals.length < MAX_PAINTED_BUNKERS) bunkerOvals.push(new THREE.Vector4(0, 0, 0, 0));

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uFairwayA = { value: color(turf.fairwayColorA) };
    shader.uniforms.uFairwayB = { value: color(turf.fairwayColorB) };
    shader.uniforms.uFringe = { value: color(turf.fringeColor) };
    shader.uniforms.uRough = { value: color(turf.roughColor) };
    shader.uniforms.uGreenColor = { value: color(hole.greenColor) };
    shader.uniforms.uCupColor = { value: color(hole.cupColor) };
    shader.uniforms.uCupRimColor = { value: color(hole.cupRimColor) };
    shader.uniforms.uWanderA = { value: new THREE.Vector4(PROFILE.wanderA.amp, PROFILE.wanderA.k, PROFILE.wanderA.phase, 0) };
    shader.uniforms.uWanderB = { value: new THREE.Vector4(PROFILE.wanderB.amp, PROFILE.wanderB.k, PROFILE.wanderB.phase, 0) };
    shader.uniforms.uEdgeA = { value: new THREE.Vector4(PROFILE.edgeA.amp, PROFILE.edgeA.k, PROFILE.edgeA.phase, 0) };
    shader.uniforms.uEdgeB = { value: new THREE.Vector4(PROFILE.edgeB.amp, PROFILE.edgeB.k, PROFILE.edgeB.phase, 0) };
    shader.uniforms.uCorridor = {
      value: new THREE.Vector4(
        PROFILE.halfBase,
        turf.corridorStartM,
        turf.corridorStartBlendM,
        turf.corridorEndM,
      ),
    };
    shader.uniforms.uCorridorB = {
      value: new THREE.Vector3(
        turf.fringeWidthM,
        turf.fringeBlendM,
        turf.roughBlendM,
      ),
    };
    shader.uniforms.uTurfLook = {
      value: new THREE.Vector4(
        turf.stripeWidthM,
        turf.fairwayMottleStrength,
        turf.fringeTuftStrength,
        turf.roughTuftStrength,
      ),
    };
    shader.uniforms.uGreenGeom = {
      value: new THREE.Vector4(hole.greenRadiusXM, hole.greenRadiusYM, greenFringeNorm, hole.greenStripeWidthM),
    };
    shader.uniforms.uGreenLook = {
      value: new THREE.Vector3(hole.greenStripeStrength, hole.cupRadiusM, hole.cupRimWidthM),
    };
    shader.uniforms.uCupCentre = { value: new THREE.Vector2(hole.cupCentreM[0], hole.cupCentreM[1]) };
    shader.uniforms.uMottleScale = { value: turf.mottleScaleM };
    shader.uniforms.uSandColor = { value: color(bunkers.sandColor) };
    shader.uniforms.uSandRimColor = { value: color(bunkers.sandRimColor) };
    shader.uniforms.uBunkerOvals = { value: bunkerOvals };
    shader.uniforms.uBunkerCount = { value: bunkerCount };
    // uBunkerLook = (rimWidth, edgeBlend, edgeWobble, depthStrength);
    // uBunkerShade = (wallShade, lipHighlight, grainStrength) — the M9.6 concave-read dials.
    shader.uniforms.uBunkerLook = {
      value: new THREE.Vector4(
        bunkers.sandRimWidth,
        bunkers.sandEdgeBlend,
        bunkers.sandEdgeWobble,
        bunkers.sandDepthStrength,
      ),
    };
    shader.uniforms.uBunkerShade = {
      value: new THREE.Vector3(bunkers.sandWallShade, bunkers.sandLipHighlight, bunkers.sandGrainStrength),
    };

    shader.vertexShader = `attribute float aShade;
varying vec2 vWorldXZ;
varying float vTurfShade;
${shader.vertexShader}`;
    // The terrain mesh never moves from the origin: local position == world position.
    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
	vWorldXZ = position.xz;
	vTurfShade = aShade;`,
    );

    shader.fragmentShader = `uniform vec3 uFairwayA;
uniform vec3 uFairwayB;
uniform vec3 uFringe;
uniform vec3 uRough;
uniform vec3 uGreenColor;
uniform vec3 uCupColor;
uniform vec3 uCupRimColor;
uniform vec4 uWanderA;
uniform vec4 uWanderB;
uniform vec4 uEdgeA;
uniform vec4 uEdgeB;
uniform vec4 uCorridor;
uniform vec3 uCorridorB;
uniform vec4 uTurfLook;
uniform vec4 uGreenGeom;
uniform vec3 uGreenLook;
uniform vec2 uCupCentre;
uniform float uMottleScale;
uniform vec3 uSandColor;
uniform vec3 uSandRimColor;
uniform vec4 uBunkerOvals[4];
uniform int uBunkerCount;
uniform vec4 uBunkerLook;
uniform vec3 uBunkerShade;
varying vec2 vWorldXZ;
varying float vTurfShade;

float gh12(vec2 q) {
  vec3 p3 = fract(vec3(q.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float gvnoise(vec2 q) {
  vec2 i = floor(q);
  vec2 f = fract(q);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(gh12(i), gh12(i + vec2(1.0, 0.0)), u.x),
             mix(gh12(i + vec2(0.0, 1.0)), gh12(i + vec2(1.0, 1.0)), u.x), u.y);
}
vec3 turfColor(vec2 p) {
  float alongC = -p.y;                       // distance down the hole from the tee
  float cl = uWanderA.x * sin(uWanderA.y * p.y + uWanderA.z)
           + uWanderB.x * sin(uWanderB.y * p.y + uWanderB.z);
  float halfW = uCorridor.x
              + uEdgeA.x * sin(uEdgeA.y * p.y + uEdgeA.z)
              + uEdgeB.x * sin(uEdgeB.y * p.y + uEdgeB.z);
  float d = abs(p.x - cl);                   // distance from the wandering centreline
  // M9.1 (user review): the corridor END closes like an edge — the outside
  // distance is the lateral overshoot OR the overshoot past corridorEnd (the
  // green's far edge), so the fringe ring wraps behind the green and the rough
  // follows it. No fairway running past the green.
  float dOut = max(d - halfW, alongC - uCorridor.w); // signed distance outside the corridor (sides OR end)
  float mask = smoothstep(uCorridor.y - uCorridor.z, uCorridor.y, alongC);

  // Three zones out from the corridor boundary (sides and end alike): fairway → fringe → rough.
  float fFair = 1.0 - smoothstep(-uCorridorB.y, 0.0, dOut);
  float fFringe = smoothstep(-uCorridorB.y, 0.0, dOut)
    * (1.0 - smoothstep(uCorridorB.x, uCorridorB.x + uCorridorB.z, dOut));
  float nFair = gvnoise(p / uMottleScale);
  // Mower stripes whose direction FOLLOWS the corridor's wander: the phase is
  // driven from the centre-relative coordinate, not world x (PLAN §10).
  float stripe = smoothstep(0.5 - 0.02, 0.5 + 0.02, fract(d / (2.0 * uTurfLook.x)));
  vec3 fairCol = mix(uFairwayA, uFairwayB, stripe) * (1.0 + (nFair - 0.5) * 2.0 * uTurfLook.y);
  float nFr = gvnoise(p / (uMottleScale * 0.45) + 13.7);
  vec3 fringeCol = uFringe * (1.0 + (nFr - 0.5) * 2.0 * uTurfLook.z);
  float nRo = gvnoise(p / (uMottleScale * 0.3) + 71.3);
  vec3 roughCol = uRough * (1.0 + (nRo - 0.5) * 2.0 * uTurfLook.w);

  vec3 col = roughCol;
  col = mix(col, fringeCol, fFringe * mask);
  col = mix(col, fairCol, fFair * mask);

  // The green: an oval around the cup with its own fine diagonal mow pattern.
  vec2 g = (p - uCupCentre) / vec2(uGreenGeom.x, uGreenGeom.y);
  float e = length(g);
  float gMask = 1.0 - smoothstep(1.0, 1.0 + uGreenGeom.z, e);
  float gStripe = smoothstep(0.5 - 0.02, 0.5 + 0.02,
    fract(dot(p, vec2(0.7071, 0.7071)) / (2.0 * uGreenGeom.w)));
  vec3 greenCol = uGreenColor * (1.0 + (gStripe - 0.5) * 2.0 * uGreenLook.x);
  col = mix(col, greenCol, gMask);

  // The cup: light lip ring + dark interior (the ball drops into this decal).
  float cd = length(p - uCupCentre);
  float inCup = 1.0 - smoothstep(uGreenLook.y * 0.8, uGreenLook.y, cd);
  float rim = 1.0 - smoothstep(uGreenLook.y, uGreenLook.y + uGreenLook.z, cd);
  vec3 rimCol = mix(col, uCupRimColor, rim);
  col = mix(rimCol, uCupColor, inCup);

  // M9.6 fairway bunkers: pale sand ovals driven by the SAME ovals the sim captures on
  // (uBunkerOvals = centre xz + radii xy, metres), painted as a shallow CONCAVE dish
  // (painted shading only — the terrain mesh stays exactly flat in the corridor):
  //   - the edge is wobbled outward by a small deterministic two-lobe wave (never a
  //     ruler-drawn decal; it always covers the physics oval);
  //   - uBunkerLook = (rimWidth, edgeBlend, edgeWobble, depthStrength): the floor
  //     darkens smoothly from the rim crest toward the centre (depthStrength → the
  //     hollow reads at chase distance without going black);
  //   - uBunkerShade = (wallShade, lipHighlight, grainStrength): the inner wall band
  //     (outer rimWidth of the oval) carries a soft shadow on the side facing the
  //     camera / up-sun (axis = world XZ ≈ +x, +z → the near rim), and a subtle bright
  //     lip crest on the far rim (light catching the edge, axis ≈ −z);
  //   - the rim fades into the surrounding turf over edgeBlend outside e = 1.
  // No extra draw calls, no post-processing.
  if (uBunkerCount > 0) {
    float bE = 8.0;            // smallest wobbled ellipse distance (1.0 = the rim)
    vec2 bN = vec2(0.0);       // outward ellipse normal (world XZ) of that oval
    for (int i = 0; i < 4; i++) {
      if (i >= uBunkerCount) break;
      vec4 o = uBunkerOvals[i];
      vec2 q = (p - o.xy) / o.zw;
      float r = length(q);
      if (r > 1e-4) {
        float ang = atan(q.y, q.x);
        float lobe = 0.5 + 0.25 * sin(3.0 * ang + float(i) * 1.9 + 0.6) + 0.25 * sin(5.0 * ang + float(i) * 3.1 + 2.2);
        float warped = r / (1.0 + uBunkerLook.z * clamp(lobe, 0.0, 1.0));
        if (warped < bE) {
          bE = warped;
          bN = normalize(q / o.zw + vec2(1e-6));
        }
      }
    }
    if (bE < 1.0 + uBunkerLook.y) {
      float grain = gvnoise(p / (uMottleScale * 0.55) + 41.3) * 0.65 + gvnoise(p / (uMottleScale * 0.22) + 17.9) * 0.35;
      vec3 sand = uSandColor * (1.0 + (grain - 0.5) * 2.0 * uBunkerShade.z);
      // (1) Radial depth: darken from the rim crest down into the dish floor (centre = deepest).
      float bowl = 1.0 - smoothstep(0.08, 1.0, bE);
      sand *= 1.0 - uBunkerLook.w * bowl;
      // (2) Soft shadow band on the inner wall facing the camera / up-sun (+x, +z).
      float wall = smoothstep(1.0 - uBunkerLook.x, 1.0, bE);
      float axis = dot(bN, vec2(0.45, 0.9));
      float nearWall = smoothstep(-0.1, 0.85, axis);
      sand = mix(sand, uSandRimColor, wall * nearWall * uBunkerShade.x);
      // (3) Subtle bright lip crest on the far rim (light catches the edge).
      float farCrest = smoothstep(1.0 - uBunkerLook.x * 0.6, 1.0, bE) * smoothstep(0.05, -0.8, axis);
      sand = mix(sand, uSandColor * 1.12, farCrest * uBunkerShade.y);
      // Blend into the surrounding turf over edgeBlend outside the rim.
      float cover = 1.0 - smoothstep(1.0, 1.0 + uBunkerLook.y, bE);
      col = mix(col, sand, cover);
    }
  }
  return col;
}
${shader.fragmentShader}`;
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <map_fragment>',
      '	diffuseColor.rgb = turfColor(vWorldXZ) * vTurfShade;',
    );
  };
}

/** Baked AO gradient disc under the tee (M8, unchanged): radial canvas texture. */
function createTeeAoTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = AO_CANVAS_PX;
  canvas.height = AO_CANVAS_PX;
  const ctx = canvas.getContext('2d');
  if (ctx === null) {
    throw new Error('[golf-hackers] 2D canvas context unavailable for the ground AO texture');
  }
  const half = AO_CANVAS_PX / 2;
  const aoGradient = ctx.createRadialGradient(half, half, 0, half, half, half);
  aoGradient.addColorStop(0, 'rgba(4, 16, 8, 1)');
  aoGradient.addColorStop(0.55, 'rgba(4, 16, 8, 0.55)');
  aoGradient.addColorStop(1, 'rgba(4, 16, 8, 0)');
  ctx.fillStyle = aoGradient;
  ctx.fillRect(0, 0, AO_CANVAS_PX, AO_CANVAS_PX);
  const texture = new THREE.CanvasTexture(canvas);
  texture.name = 'ground-tee-ao';
  return texture;
}

/** Builds the valley terrain mesh + the M8 tee AO disc. */
export function createGround(gradientMap: THREE.Texture): { ground: THREE.Mesh; ao: THREE.Mesh; triangles: number } {
  const { teeAo } = config.scene.ground;

  const { geometry, triangles } = buildTerrainGeometry();
  const material = new THREE.MeshToonMaterial({ gradientMap });
  injectTurfShader(material);

  const ground = new THREE.Mesh(geometry, material);
  ground.name = 'ground';
  ground.matrixAutoUpdate = false;
  ground.updateMatrix();

  // --- M8: baked ambient-occlusion gradient disc under the tee ---------------
  const aoSize = Math.max(0.01, teeAo.radiusM) * 2;
  const aoGeometry = new THREE.PlaneGeometry(aoSize, aoSize);
  aoGeometry.rotateX(-Math.PI / 2);
  const aoMaterial = new THREE.MeshBasicMaterial({
    map: createTeeAoTexture(),
    transparent: true,
    opacity: THREE.MathUtils.clamp(teeAo.opacity, 0, 1),
    depthWrite: false,
  });
  const ao = new THREE.Mesh(aoGeometry, aoMaterial);
  ao.name = 'ground-tee-ao';
  ao.position.set(0, AO_Y_M, 0); // a hair above the field, below the blob shadow (renderOrder 2)
  ao.renderOrder = 1;
  ao.matrixAutoUpdate = false;
  ao.updateMatrix();

  return { ground, ao, triangles };
}
