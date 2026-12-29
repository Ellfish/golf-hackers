import * as THREE from 'three';
import { config } from '../config';

/**
 * Crosshair view (M2): a chunky reticle with a black outline (PLAN.md §8),
 * drawn analytically in a single quad / one draw call. It lives in the same
 * billboarded aiming rig as the target rings (`view/scene.ts`), moves within
 * the disc plane, leans slightly with lateral velocity, and is hard-clamped to
 * the outer edge ring by the crosshair system before `setPose` is called.
 *
 * Local geometry is in ring-radius units (+x right, +y up); the mesh is scaled
 * to metres so positions stay in the rig's metre space. The quad is enlarged
 * to cover any rank of lean, so rotating the mesh never clips the arms.
 */

export interface CrosshairView {
  /** Billboarded reticle quad (child of the aiming rig). */
  readonly mesh: THREE.Mesh;
  /**
   * Places the reticle: `x`, `y` in ring-radius units (+x right, +y up; the
   * caller clamps to the unit circle) and `tiltRadians` as Three's rotation.z
   * (counter-clockwise positive). Allocation-free.
   */
  setPose(x: number, y: number, tiltRadians: number): void;
}

/** Extra quad margin so anti-aliased arm tips and outlines never clip, fraction of reach + outline. */
const QUAD_MARGIN = 1.05;

const VERTEX_SHADER = /* glsl */ `
  varying vec2 vPos; // ring-radius units relative to the reticle centre

  void main() {
    vPos = position.xy;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uFillColor;
  uniform vec3 uOutlineColor;
  uniform float uFillOpacity;
  uniform float uOutlineOpacity;
  uniform float uReach;
  uniform float uArmHalfW;
  uniform float uGap;
  uniform float uDotRadius;
  uniform float uOutline;

  varying vec2 vPos;

  float sdCapsule(vec2 p, vec2 a, vec2 b, float r) {
    vec2 pa = p - a;
    vec2 ba = b - a;
    float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
    return length(pa - ba * h) - r;
  }

  // Union of the centre dot and four capsule arms; 4-fold symmetric, so fold into the first quadrant.
  float reticleSdf(vec2 p) {
    vec2 q = abs(p);
    float inner = uGap + uArmHalfW; // centre of the rounded inner cap ⇒ nearest point sits at uGap
    float outer = max(inner + 1e-4, uReach - uArmHalfW); // centre of the outer cap ⇒ tip sits at uReach
    float armX = sdCapsule(q, vec2(inner, 0.0), vec2(outer, 0.0), uArmHalfW);
    float armY = sdCapsule(q, vec2(0.0, inner), vec2(0.0, outer), uArmHalfW);
    return min(length(p) - uDotRadius, min(armX, armY));
  }

  void main() {
    float d = reticleSdf(vPos);
    float aa = fwidth(d) * 0.75 + 1e-5;

    float fillA = (1.0 - smoothstep(-aa, aa, d)) * uFillOpacity;
    float outlineA = (1.0 - smoothstep(-aa, aa, d - uOutline)) * uOutlineOpacity;

    // Outline band first, fill composited over it; both premultiplied.
    vec3 pm = uOutlineColor * outlineA;
    float alpha = outlineA;
    pm = uFillColor * fillA + pm * (1.0 - fillA);
    alpha = fillA + alpha * (1.0 - fillA);

    gl_FragColor = vec4(pm, alpha);
    #include <colorspace_fragment>
  }
`;

/** Builds the crosshair reticle quad for a target ring of `ringRadiusM` metres. */
export function createCrosshairView(ringRadiusM: number): CrosshairView {
  const cfg = config.crosshair;
  const invRadiusM = 1 / ringRadiusM;

  const reach = cfg.reachM * invRadiusM;
  const armHalfW = cfg.armHalfWidthM * invRadiusM;
  const gap = cfg.gapM * invRadiusM;
  const dotRadius = cfg.dotRadiusM * invRadiusM;
  const outline = cfg.outlineM * invRadiusM;
  const quadHalf = (reach + outline) * QUAD_MARGIN;

  const material = new THREE.ShaderMaterial({
    name: 'crosshair-material',
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    uniforms: {
      uFillColor: { value: new THREE.Color(cfg.fillColor) },
      uOutlineColor: { value: new THREE.Color(cfg.outlineColor) },
      uFillOpacity: { value: THREE.MathUtils.clamp(cfg.fillOpacity, 0, 1) },
      uOutlineOpacity: { value: THREE.MathUtils.clamp(cfg.outlineOpacity, 0, 1) },
      uReach: { value: reach },
      uArmHalfW: { value: armHalfW },
      uGap: { value: gap },
      uDotRadius: { value: dotRadius },
      uOutline: { value: outline },
    },
    transparent: true,
    depthTest: false, // always reads on top of the ball and rings
    depthWrite: false,
    premultipliedAlpha: true,
    fog: false,
  });

  const geometry = new THREE.PlaneGeometry(quadHalf * 2, quadHalf * 2);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'crosshair';
  mesh.scale.setScalar(ringRadiusM); // geometry in ring-radius units; positions below are metres
  mesh.position.set(0, 0, 0); // starts centred; the crosshair system owns the logic state
  mesh.renderOrder = 12; // topmost aiming element (rings are 11)
  mesh.matrixAutoUpdate = false;

  return {
    mesh,
    setPose: (x: number, y: number, tiltRadians: number): void => {
      mesh.position.set(x * ringRadiusM, y * ringRadiusM, 0);
      mesh.rotation.z = tiltRadians;
      mesh.updateMatrix();
    },
  };
}
