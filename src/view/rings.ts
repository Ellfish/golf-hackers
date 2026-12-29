import * as THREE from 'three';
import { config, type RingStrokeConfig } from '../config';

/**
 * Target rings view (M2): diegetic, world-space, billboarded onto the camera by
 * the shared aiming rig in view/scene.ts so the rings read as circles despite
 * the ~20° downward pitch (PLAN.md §5).
 *
 * One quad, one draw call: the fragment shader draws every ring analytically
 * (crisp at any resolution, no textures), all concentric on the teed ball:
 *   - outer edge ring at `rings.radiusMultiple` × ball radius (the hard target
 *     boundary the aiming marker is clamped inside);
 *   - the good zone is the ball's own silhouette (decision #6), so no inner ring
 *     contradicts it — only an optional faint halo just beyond the silhouette.
 * Danger bands are deliberately NOT drawn (PLAN.md §10 M2).
 *
 * M4.5: the sweet-spot ring is deliberately NOT drawn any more (PLAN §5 — the
 * perfect zone is invisible, discoverable by reward only; `zones.perfectRadiusPct`
 * still classifies PERFECT). The `rings.sweetSpot.*` config keys were removed.
 *
 * `setFlash` is the M5 hook: ring colours blend toward an outcome colour at
 * impact. It stays on the edge ring + halo; M2 never calls it, so
 * `uFlashStrength` sits at 0.
 */

export interface RingsView {
  /** Billboarded ring quad (child of the aiming rig; local units × ring radius). */
  readonly mesh: THREE.Mesh;
  /** Target-ring radius in metres: `rings.radiusMultiple` × `scene.ball.radiusM`. */
  readonly radiusM: number;
  /**
   * M5 hook: blends every ring toward `color`. `strength` 0 = normal look,
   * 1 = rings fully painted in `color`. Allocation-free once `flashColor` is set.
   */
  setFlash(color: THREE.ColorRepresentation, strength: number): void;
}

/** Padding around the drawn rings on the quad, ring-radius units (keeps anti-aliased edges unclipped). */
const QUAD_PADDING = 0.03;
/** Gaussian falloff: sigma = width / this, so the visible halo is ≈ widthM thick. */
const HALO_WIDTH_TO_SIGMA = 2.5;
/** M8 glow band: sigma = glowM / this, so the visible glow is ≈ glowM wide. */
const GLOW_WIDTH_TO_SIGMA = 2.5;
/** Allowed drift (percentage points) between zones.goodRadiusPct and 100 / radiusMultiple before warning (36.4 vs 36.36). */
const GOOD_RADIUS_MATCH_TOLERANCE_PCT = 0.05;

const VERTEX_SHADER = /* glsl */ `
  varying vec2 vPos; // ring-radius units: +x right, +y up

  void main() {
    vPos = position.xy;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uEdgeColor;
  uniform float uEdgeHalfW;
  uniform float uEdgeOpacity;
  uniform float uEdgeOutlineHalfW;
  uniform vec3 uEdgeOutlineColor;
  uniform float uEdgeOutlineOpacity;
  uniform float uEdgeGlowSigma;
  uniform float uEdgeGlowOpacity;

  uniform vec3 uHaloColor;
  uniform float uHaloRadius;
  uniform float uHaloSigma;
  uniform float uHaloOpacity;

  uniform vec3 uFlashColor;
  uniform float uFlashStrength;

  varying vec2 vPos;

  // Premultiplied "source over destination" compositing.
  void over(inout vec3 pm, inout float alpha, vec3 color, float a) {
    pm = color * a + pm * (1.0 - a);
    alpha = a + alpha * (1.0 - a);
  }

  // Anti-aliased ring band at |r - radius| < halfW, returned as coverage × opacity.
  float band(float dist, float halfW, float opacity, float aa) {
    return (1.0 - smoothstep(halfW - aa, halfW + aa, dist)) * opacity;
  }

  void main() {
    float r = length(vPos);
    float aa = fwidth(r) * 0.75 + 1e-5;

    vec3 pm = vec3(0.0);
    float alpha = 0.0;

    // 1. Good-zone halo: soft ring just outside the ball silhouette.
    if (uHaloOpacity > 0.0) {
      float t = (r - uHaloRadius) / uHaloSigma;
      float halo = uHaloOpacity * exp(-0.5 * t * t);
      over(pm, alpha, mix(uHaloColor, uFlashColor, uFlashStrength), halo);
    }

    // 2. Outer edge ring: dark outline band first, then the core over it —
    //    with a M8 soft Gaussian glow hugging the core outside.
    float edgeDist = abs(r - 1.0);
    if (uEdgeGlowOpacity > 0.0 && uEdgeGlowSigma > 0.0) {
      float glowT = edgeDist / uEdgeGlowSigma;
      float glow = uEdgeGlowOpacity * exp(-0.5 * glowT * glowT);
      over(pm, alpha, mix(uEdgeColor, uFlashColor, uFlashStrength), glow);
    }
    over(pm, alpha, uEdgeOutlineColor, band(edgeDist, uEdgeOutlineHalfW, uEdgeOutlineOpacity, aa));
    over(pm, alpha, mix(uEdgeColor, uFlashColor, uFlashStrength), band(edgeDist, uEdgeHalfW, uEdgeOpacity, aa));

    // M4.5: the sweet-spot ring is deliberately not drawn (hidden perfect zone, PLAN §5).

    gl_FragColor = vec4(pm, alpha);
    #include <colorspace_fragment>
  }
`;

function strokeHalfWidths(stroke: RingStrokeConfig, invRingRadiusM: number): { core: number; outline: number } {
  const halfCoreM = stroke.widthM * 0.5;
  return {
    core: halfCoreM * invRingRadiusM,
    outline: (halfCoreM + stroke.outlineM) * invRingRadiusM,
  };
}

/** Builds the target-rings quad (geometry in ring-radius units; mesh scaled to metres). */
export function createRings(): RingsView {
  const { rings: ringsCfg, zones, scene } = config;
  const radiusM = ringsCfg.radiusMultiple * scene.ball.radiusM;
  const invRadiusM = 1 / radiusM;

  // Decision #6: the good zone is the ball's silhouette, i.e. goodRadiusPct = 100 / radiusMultiple.
  const ballSilhouettePct = 100 / ringsCfg.radiusMultiple;
  if (Math.abs(zones.goodRadiusPct - ballSilhouettePct) > GOOD_RADIUS_MATCH_TOLERANCE_PCT) {
    console.warn(
      `[golf-hackers] zones.goodRadiusPct (${zones.goodRadiusPct}) no longer matches 100 / rings.radiusMultiple ` +
        `(${ballSilhouettePct.toFixed(1)}) — keep the good zone equal to the ball's silhouette (PLAN decision #6).`,
    );
  }

  const edge = strokeHalfWidths(ringsCfg.edge, invRadiusM);
  const glowSigma = (ringsCfg.edge.glowM * invRadiusM) / GLOW_WIDTH_TO_SIGMA;
  const glowOpacity = THREE.MathUtils.clamp(ringsCfg.edge.glowOpacity, 0, 1);
  const glowReach = glowOpacity > 0 ? glowSigma * 3 : 0;
  const haloRadius = ringsCfg.goodHalo.radiusPct / 100;
  const haloSigma = ringsCfg.goodHalo.widthM * invRadiusM / HALO_WIDTH_TO_SIGMA;
  const haloOpacity = ringsCfg.goodHalo.enabled ? ringsCfg.goodHalo.opacity : 0;
  const haloReach = haloOpacity > 0 ? haloRadius + haloSigma * 3 : 0;

  // Quad half-extent (ring-radius units): just past the outermost ink (edge ring
  // + its glow, or halo), so AA never clips.
  const quadHalf = Math.max(1 + edge.outline + glowReach, haloReach) + QUAD_PADDING;

  const uniforms = {
    uEdgeColor: { value: new THREE.Color(ringsCfg.edge.color) },
    uEdgeHalfW: { value: edge.core },
    uEdgeOpacity: { value: THREE.MathUtils.clamp(ringsCfg.edge.opacity, 0, 1) },
    uEdgeOutlineHalfW: { value: edge.outline },
    uEdgeOutlineColor: { value: new THREE.Color(ringsCfg.edge.outlineColor) },
    uEdgeOutlineOpacity: { value: THREE.MathUtils.clamp(ringsCfg.edge.outlineOpacity, 0, 1) },
    uEdgeGlowSigma: { value: Math.max(glowSigma, 1e-5) },
    uEdgeGlowOpacity: { value: glowOpacity },

    uHaloColor: { value: new THREE.Color(ringsCfg.goodHalo.color) },
    uHaloRadius: { value: haloRadius },
    uHaloSigma: { value: Math.max(haloSigma, 1e-4) },
    uHaloOpacity: { value: THREE.MathUtils.clamp(haloOpacity, 0, 1) },

    uFlashColor: { value: new THREE.Color(0xffffff) },
    uFlashStrength: { value: 0 },
  };

  const material = new THREE.ShaderMaterial({
    name: 'rings-material',
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    uniforms,
    transparent: true,
    depthTest: false, // the rings and the impact marker must read over the ball's near surface
    depthWrite: false,
    premultipliedAlpha: true, // shader outputs premultiplied colour (see `over`)
    fog: false,
  });

  const geometry = new THREE.PlaneGeometry(quadHalf * 2, quadHalf * 2);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'target-rings';
  mesh.scale.setScalar(radiusM); // geometry is in ring-radius units; the rig is in metres
  mesh.renderOrder = 11; // above opaque stage + shadow, below the impact marker (12)
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();

  return {
    mesh,
    radiusM,
    setFlash: (color: THREE.ColorRepresentation, strength: number): void => {
      uniforms.uFlashColor.value.set(color);
      uniforms.uFlashStrength.value = THREE.MathUtils.clamp(strength, 0, 1);
    },
  };
}
