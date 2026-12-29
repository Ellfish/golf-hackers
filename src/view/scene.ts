import * as THREE from 'three';
import { config } from '../config';
import { createBall, type BallView } from './ball';
import { createCrosshairView, type CrosshairView } from './crosshair';
import { createGround } from './ground';
import { createRings, type RingsView } from './rings';

/**
 * Scene assembly (M1 + M2): the black-void stage — fog to black, the toon
 * lighting rig (hemisphere fill + one key light, no shadow maps), the striped
 * ground and the teed ball. M2 adds the aiming rig: target rings + crosshair
 * sharing one billboarded group centred on the teed ball, rotated to the
 * camera every frame so both read as flat circles despite the camera pitch
 * (PLAN.md §5). `Stage.update` stays the per-frame hook later milestones use.
 */

export interface Stage {
  readonly scene: THREE.Scene;
  readonly ball: BallView;
  readonly rings: RingsView;
  readonly crosshair: CrosshairView;
  /**
   * Per-frame view update hook (allocation-free): billboards the aiming rig to
   * face the camera. `dt` is unused in M2 (M5 animates the ring flash here).
   */
  update(dt: number, camera: THREE.Camera): void;
  /**
   * Moves the crosshair reticle: `x`, `y` in ring-radius units (+x right,
   * +y up, already clamped to the unit circle) and `tiltRadians`.
   */
  setAim(x: number, y: number, tiltRadians: number): void;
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

  // Aiming rig (M2): target rings + crosshair, concentric on the teed ball.
  // The rig's +Z faces the camera (update below), so children live in a flat
  // XY plane: +x right, +y up, distances in metres.
  const rings = createRings();
  const crosshair = createCrosshairView(rings.radiusM);
  const aimRig = new THREE.Group();
  aimRig.name = 'aiming-rig';
  aimRig.position.set(0, ball.teeCentreY, 0);
  aimRig.add(rings.mesh, crosshair.mesh);
  scene.add(aimRig);

  return {
    scene,
    ball,
    rings,
    crosshair,
    update: (_dt: number, camera: THREE.Camera): void => {
      // Billboard: same world orientation as the camera ⇒ the rings' local XY
      // plane is screen-parallel through the ball's centre. Camera is static in
      // M2; when M6 moves it, the rig follows automatically.
      aimRig.quaternion.copy(camera.quaternion);
    },
    setAim: (x: number, y: number, tiltRadians: number): void => {
      crosshair.setPose(x, y, tiltRadians);
    },
  };
}
