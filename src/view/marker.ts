import * as THREE from 'three';
import { config } from '../config';

/**
 * Impact marker view (M4.5 redesign — replaces the M2 four-arm reticle view):
 * a round, glowing "impact marker" (PLAN §5, §8) drawn analytically in a single
 * quad / one draw call. It lives in the same billboarded aiming rig as the
 * target rings (view/scene.ts), moves within the disc plane, and is hard-clamped
 * to the outer edge ring by the crosshair system before `setPose` is called.
 *
 * Look: a white-hot core disc inside a soft radial glow (`marker.color`, red by
 * default, `#ffb020` as the one-key alternative) with a subtle breathing pulse
 * (`marker.pulseHz` + `pulseAmplitude`, a sin clock advanced by dt). Round, so
 * it has no orientation: the M2 velocity tilt and its config keys are gone.
 *
 * Compositing: normal premultiplied "over" (not additive), so the marker reads on
 * all three backgrounds it crosses — the white ball (the red glow tints it around
 * the core), the pastel-green field and the black void. The white-hot core
 * carries the contrast on the field/void and keeps the marker legible for
 * red-green colour-blind players; on the ball, the glow ring is what shows.
 *
 * Local geometry is in ring-radius units (+x right, +y up); the mesh is scaled to
 * metres so positions stay in the rig's metre space. The quad is sized from the
 * largest pulsing glow, so the breathing pulse never clips.
 */

export interface MarkerView {
  /** Billboarded marker quad (child of the aiming rig). */
  readonly mesh: THREE.Mesh;
  /**
   * Places the marker: `x`, `y` in ring-radius units (+x right, +y up; the caller
   * clamps to the unit circle). Allocation-free.
   */
  setPose(x: number, y: number): void;
  /** Advances the breathing-pulse clock by `dt` seconds. Call once per frame; allocation-free. */
  update(dt: number): void;
}

/** Quad margin around the largest pulsing glow so anti-aliased edges of the falloff never clip. */
const QUAD_MARGIN = 1.05;
const TAU = Math.PI * 2;

const VERTEX_SHADER = /* glsl */ `
  varying vec2 vPos; // ring-radius units relative to the marker centre

  void main() {
    vPos = position.xy;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uGlowColor;
  uniform vec3 uCoreColor;
  uniform float uCoreRadius;
  uniform float uGlowRadius;
  uniform float uCoreOpacity;
  uniform float uGlowOpacity;
  uniform float uPulse; // −pulseAmplitude … +pulseAmplitude (breathing offset)

  varying vec2 vPos;

  // Breathing coupling: the glow radius follows uPulse 1:1; its brightness and the
  // core radius follow at 60% of the amplitude so the pulse stays gentle.
  const float GLOW_ALPHA_PULSE = 0.6;
  const float CORE_RADIUS_PULSE = 0.6;
  // Glow profile: a saturated inner glow (full opacity out to this fraction of the
  // pulsing glow radius) that then fades smoothly to 0 at the radius. Keeping the
  // inner glow near-opaque is what makes it read RED over the pastel-green field —
  // a thin low-alpha red over bright green washes out to orange.
  const float GLOW_PLATEAU = 0.42;

  void main() {
    float r = length(vPos);
    float aa = fwidth(r) * 0.75 + 1e-5;

    // 1. Soft radial glow: swells and brightens with the breath.
    float glowR = uGlowRadius * (1.0 + uPulse);
    float glowProfile = 1.0 - smoothstep(GLOW_PLATEAU, 1.0, r / glowR);
    float glowA = clamp(glowProfile * uGlowOpacity * (1.0 + GLOW_ALPHA_PULSE * uPulse), 0.0, 1.0);

    // 2. White-hot core over the glow; its radius breathes slightly too.
    float coreR = uCoreRadius * (1.0 + CORE_RADIUS_PULSE * uPulse);
    float coreA = (1.0 - smoothstep(coreR - aa, coreR + aa, r)) * uCoreOpacity;

    // Premultiplied "core over glow".
    vec3 pm = uGlowColor * glowA;
    float alpha = glowA;
    pm = uCoreColor * coreA + pm * (1.0 - coreA);
    alpha = coreA + alpha * (1.0 - coreA);

    gl_FragColor = vec4(pm, alpha);
    #include <colorspace_fragment>
  }
`;

/** Builds the impact marker quad for a target ring of `ringRadiusM` metres. */
export function createMarkerView(ringRadiusM: number): MarkerView {
  const cfg = config.marker;
  const invRadiusM = 1 / ringRadiusM;

  const coreRadius = Math.max(1e-5, cfg.coreRadiusM * invRadiusM);
  const glowRadius = Math.max(coreRadius * 1.01, cfg.glowRadiusM * invRadiusM);
  const pulseHz = cfg.pulseHz > 0 ? cfg.pulseHz : 0;
  const pulseAmplitude = THREE.MathUtils.clamp(cfg.pulseAmplitude, 0, 1);
  const quadHalf = glowRadius * (1 + pulseAmplitude) * QUAD_MARGIN;

  const material = new THREE.ShaderMaterial({
    name: 'marker-material',
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    uniforms: {
      uGlowColor: { value: new THREE.Color(cfg.color) },
      uCoreColor: { value: new THREE.Color(cfg.coreColor) },
      uCoreRadius: { value: coreRadius },
      uGlowRadius: { value: glowRadius },
      uCoreOpacity: { value: THREE.MathUtils.clamp(cfg.coreOpacity, 0, 1) },
      uGlowOpacity: { value: THREE.MathUtils.clamp(cfg.glowOpacity, 0, 1) },
      uPulse: { value: 0 },
    },
    transparent: true,
    depthTest: false, // always reads on top of the ball and the rings
    depthWrite: false,
    premultipliedAlpha: true,
    fog: false,
  });

  const geometry = new THREE.PlaneGeometry(quadHalf * 2, quadHalf * 2);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'impact-marker';
  mesh.scale.setScalar(ringRadiusM); // geometry in ring-radius units; positions below are metres
  mesh.position.set(0, 0, 0); // starts centred; the crosshair system owns the logic state
  mesh.renderOrder = 12; // topmost aiming element (rings are 11)
  mesh.visible = false; // READY hides it until a swing starts
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();

  /** Free-running breathing-pulse clock, seconds. */
  let pulseClock = 0;

  return {
    mesh,
    setPose: (x: number, y: number): void => {
      mesh.position.set(x * ringRadiusM, y * ringRadiusM, 0);
      mesh.updateMatrix();
    },
    update: (dt: number): void => {
      if (pulseHz <= 0 || pulseAmplitude <= 0) return; // steady marker: uniform stays at 0
      if (dt > 0) pulseClock += dt;
      material.uniforms.uPulse!.value = Math.sin(TAU * pulseHz * pulseClock) * pulseAmplitude;
    },
  };
}
