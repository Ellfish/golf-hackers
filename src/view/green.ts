import * as THREE from 'three';
import { config } from '../config';

/**
 * The flag (M9, PLAN §10 "The Hole"): pole + cloth at the cup centre.
 * The cloth sways with a cheap in-material vertex wave (a time uniform, no
 * post-processing, no skinning). Colour and sway are config (`scene.hole.flag`).
 *
 * M9.6 (user review): the flag is NO LONGER blanket fog-exempt — it stood out
 * too much at distance. Instead both materials carry an in-material DISTANCE
 * FADE toward the sky colour: full colour while the camera is within
 * `flag.fadeStartM` (50 m), mixing linearly toward `scene.sky.color` out to
 * `flag.fadeGoneM` (180 m), where the flag is essentially invisible. It
 * materialises as the drone approaches the green and never shouts from the
 * tee / arc / far-chase views. `fog` stays false (the tee fog is a 0.5–3.4 m
 * near-field dissolve; the fade replaces it with a flag-specific curve). The
 * mix happens in the material's fragment shader right after the lit colour is
 * assembled, in linear working space, so at fadeGoneM the output equals the
 * sky background / fog colour exactly (the sky is `scene.sky.color` too).
 */

const CLOTH_SEGMENTS_X = 7;
const CLOTH_SEGMENTS_Y = 3;

export interface FlagView {
  readonly root: THREE.Group;
  /** Advances the cloth sway clock (call once per frame with dt). */
  update(dt: number): void;
}

/** The subset of Three's onBeforeCompile shader object this module touches. */
type FlagShader = Parameters<NonNullable<THREE.Material['onBeforeCompile']>>[0];

/** Builds pole + cloth at the cup centre. */
export function createFlag(gradientMap: THREE.Texture): FlagView {
  const flag = config.scene.hole.flag;
  const cup = config.scene.hole.cupCentreM;

  const root = new THREE.Group();
  root.name = 'hole-flag';
  root.position.set(cup[0], 0, cup[1]);

  // --- M9.6 distance fade uniforms (shared by the pole and the cloth) ---------
  const fadeStart = Math.max(0, flag.fadeStartM);
  const fadeRange = Math.max(0.001, Math.max(0, flag.fadeGoneM) - fadeStart);
  const fadeUniforms = {
    uFlagFadeStart: { value: fadeStart },
    uFlagFadeRange: { value: fadeRange },
    // Linear working-space sky colour: the same colour scene.background / the fog dissolve use.
    uFlagSky: { value: new THREE.Color(config.scene.sky.color) },
  };
  /**
   * Injects the distance fade into a toon material. Three's toon shader already
   * carries `vViewPosition = −mvPosition.xyz` (camera → fragment, view space), so
   * `length(vViewPosition)` is the camera distance in metres; the mix runs right
   * after `<opaque_fragment>` (linear space, before the output colour-space
   * conversion), so k = 1 yields exactly the sky background colour.
   */
  const injectFlagFade = (shader: FlagShader): void => {
    shader.uniforms.uFlagFadeStart = fadeUniforms.uFlagFadeStart;
    shader.uniforms.uFlagFadeRange = fadeUniforms.uFlagFadeRange;
    shader.uniforms.uFlagSky = fadeUniforms.uFlagSky;
    shader.fragmentShader = `uniform float uFlagFadeStart;
uniform float uFlagFadeRange;
uniform vec3 uFlagSky;
${shader.fragmentShader}`;
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <opaque_fragment>',
      `#include <opaque_fragment>
	// M9.6 flag distance fade: full colour within uFlagFadeStart metres of the camera,
	// then mixing toward the sky colour, gone by uFlagFadeStart + uFlagFadeRange.
	float flagFade = clamp((length(vViewPosition) - uFlagFadeStart) / uFlagFadeRange, 0.0, 1.0);
	gl_FragColor.rgb = mix(gl_FragColor.rgb, uFlagSky, flagFade);`,
    );
  };

  // --- Pole: thin faceted cylinder, distance-faded ----------------------------
  const poleMaterial = new THREE.MeshToonMaterial({ color: flag.poleColor, gradientMap, fog: false });
  poleMaterial.onBeforeCompile = injectFlagFade;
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
    // M9.6: same distance fade as the pole.
    injectFlagFade(shader);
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
