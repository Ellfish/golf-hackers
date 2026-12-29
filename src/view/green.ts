import * as THREE from 'three';
import { config } from '../config';

/**
 * The flag (M9, PLAN §10 "The Hole"): pole + waving cloth at the cup centre.
 * The cloth sways with a cheap in-material vertex wave (a time uniform, no
 * post-processing, no skinning); pole and cloth are deliberately FOG-EXEMPT so
 * the flag reads from the tee framing (~17 px tall at 185 m) and in both flight
 * cameras, the same way the ball and the trail are fog-exempt. Colour and sway
 * are config (`scene.hole.flag`).
 */

const CLOTH_SEGMENTS_X = 7;
const CLOTH_SEGMENTS_Y = 3;

export interface FlagView {
  readonly root: THREE.Group;
  /** Advances the cloth sway clock (call once per frame with dt). */
  update(dt: number): void;
}

/** Builds pole + cloth at the cup centre. */
export function createFlag(gradientMap: THREE.Texture): FlagView {
  const flag = config.scene.hole.flag;
  const cup = config.scene.hole.cupCentreM;

  const root = new THREE.Group();
  root.name = 'hole-flag';
  root.position.set(cup[0], 0, cup[1]);

  // --- Pole: thin faceted cylinder, fog-exempt -------------------------------
  const poleMaterial = new THREE.MeshToonMaterial({ color: flag.poleColor, gradientMap, fog: false });
  const pole = new THREE.Mesh(
    new THREE.CylinderGeometry(flag.poleRadiusM, flag.poleRadiusM, flag.poleHeightM, 6, 1),
    poleMaterial,
  );
  pole.name = 'flag-pole';
  pole.position.y = flag.poleHeightM / 2;
  root.add(pole);

  // --- Cloth: plane hanging off the pole's upper section, waving in-material -
  // Local geometry: x ∈ [0, clothLengthM] (0 = the pole edge), y centred.
  const clothGeometry = new THREE.PlaneGeometry(flag.clothLengthM, flag.clothHeightM, CLOTH_SEGMENTS_X, CLOTH_SEGMENTS_Y);
  clothGeometry.translate(flag.clothLengthM / 2, 0, 0);
  const clothMaterial = new THREE.MeshToonMaterial({
    color: flag.clothColor,
    gradientMap,
    side: THREE.DoubleSide,
    fog: false,
  });
  const shaderTime = { value: 0 };
  clothMaterial.onBeforeCompile = (shader) => {
    shader.uniforms.uSwayTime = shaderTime;
    shader.uniforms.uSwayAmp = { value: Math.max(0, flag.swayAmpM) };
    shader.uniforms.uSwayHz = { value: Math.max(0.01, flag.swayHz) };
    shader.uniforms.uClothLen = { value: Math.max(0.01, flag.clothLengthM) };
    shader.vertexShader = `uniform float uSwayTime;
uniform float uSwayAmp;
uniform float uSwayHz;
uniform float uClothLen;
${shader.vertexShader}`;
    // Cheap vertex sway: a travelling wave along the cloth, pinned at the pole,
    // growing toward the free edge (a tiny vertical shimmer rides on top).
    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
	float swayT = clamp(transformed.x / uClothLen, 0.0, 1.0);
	float sway = sin(uSwayTime * 6.2831853 * uSwayHz + transformed.x * 2.2);
	transformed.z += sway * uSwayAmp * swayT;
	transformed.y += sway * uSwayAmp * 0.25 * swayT * swayT;`,
    );
  };
  const cloth = new THREE.Mesh(clothGeometry, clothMaterial);
  cloth.name = 'flag-cloth';
  cloth.position.y = flag.poleHeightM - flag.clothHeightM * 0.75;
  root.add(cloth);

  return {
    root,
    update(dt: number): void {
      shaderTime.value += dt > 0 ? dt : 0;
    },
  };
}
