import * as THREE from 'three';
import { config } from '../config';
import { createBall, type BallView } from './ball';
import { createGround } from './ground';

/**
 * Scene assembly (M1): the black-void stage — fog to black, the toon lighting
 * rig (hemisphere fill + one key light, no shadow maps), the striped ground and
 * the teed ball. Everything is static in M1; `Stage.update` is the per-frame
 * hook later milestones animate through.
 */

export interface Stage {
  readonly scene: THREE.Scene;
  readonly ball: BallView;
  /** Per-frame view update hook (allocation-free). Static stage in M1. */
  update(dt: number): void;
}

/** Void / fog colour — pure black, matching the M0 clear colour (PLAN.md §3). */
const VOID_COLOR = 0x000000;
/** Gradient-map texture width floor: a toon ramp needs at least two bands. */
const MIN_TOON_STEPS = 2;

/**
 * Stepped toon gradient map (PLAN.md §3): `steps` hard bands rising linearly
 * from `shadeFloor` to 1. The toon shader samples the red channel at
 * dot(N, L) * 0.5 + 0.5, so `steps` texels spread evenly across dotNL −1…1.
 */
function createToonGradientMap(steps: number, shadeFloor: number): THREE.DataTexture {
  const count = Math.max(MIN_TOON_STEPS, Math.round(steps));
  const floor = THREE.MathUtils.clamp(shadeFloor, 0, 1);
  const data = new Uint8Array(count);
  for (let i = 0; i < count; i += 1) {
    data[i] = Math.round(255 * (floor + (1 - floor) * (i / (count - 1))));
  }

  const gradientMap = new THREE.DataTexture(data, count, 1, THREE.RedFormat);
  gradientMap.name = 'toon-gradient';
  gradientMap.minFilter = THREE.NearestFilter;
  gradientMap.magFilter = THREE.NearestFilter;
  gradientMap.generateMipmaps = false;
  gradientMap.needsUpdate = true;
  return gradientMap;
}

function addLights(scene: THREE.Scene): void {
  const light = config.scene.light;

  // Hemisphere fill: cool sky from above, green turf bounce from below.
  const hemi = new THREE.HemisphereLight(light.hemiSkyColor, light.hemiGroundColor, light.hemiIntensity);
  hemi.name = 'hemi-light';
  scene.add(hemi);

  // Key light: direction only (default target = origin = the teed ball). No shadows.
  const sun = new THREE.DirectionalLight(light.sunColor, light.sunIntensity);
  sun.name = 'key-light';
  sun.position.set(light.sunPosition[0], light.sunPosition[1], light.sunPosition[2]);
  scene.add(sun);
  scene.add(sun.target);
}

/** Builds the complete tee stage: scene, fog, lights, ground, ball + tee + blob. */
export function createStage(): Stage {
  const scene = new THREE.Scene();
  scene.name = 'tee-stage';
  scene.background = new THREE.Color(VOID_COLOR);
  scene.fog = new THREE.Fog(VOID_COLOR, config.scene.fog.nearM, config.scene.fog.farM);
  addLights(scene);

  const gradientMap = createToonGradientMap(config.scene.light.toonSteps, config.scene.light.toonShadeFloor);
  scene.add(createGround(gradientMap));

  const ball = createBall(gradientMap);
  scene.add(ball.root);

  return {
    scene,
    ball,
    update: (_dt: number): void => {
      // M1: nothing moves yet. M4+ animates the ball and shadow here.
    },
  };
}
