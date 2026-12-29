import * as THREE from 'three';
import { config } from '../config';
import type { TrailBuffer } from '../systems/trail';
import { createBall, type BallView } from './ball';
import { createGround } from './ground';
import { createMarkerView, type MarkerView } from './marker';
import { createRings, type RingsView } from './rings';
import { createTrailView, type TrailView } from './trail';

/**
 * Scene assembly (M1 + M2 + M4 + M4.5): the black-void stage — fog to black, the
 * toon lighting rig (hemisphere fill + one key light, no shadow maps), the
 * striped ground and the teed ball. M2 added the aiming rig: target rings +
 * aiming marker sharing one billboarded group centred on the teed ball, rotated
 * to the camera every frame. M4 added the ball-motion hooks (ball + blob-shadow
 * pose, roll spin, re-tee) and the trail ribbon, which reads the pooled
 * `TrailBuffer` and fades out over `anim.trail.fadeSeconds` once `freezeTrail()`
 * is called at the end of ROLL. M4.5 replaces the four-arm reticle with the
 * round glowing impact marker (view/marker.ts, which also advances its breathing
 * pulse here) and stops drawing the sweet-spot ring (view/rings.ts).
 */

export interface Stage {
  readonly scene: THREE.Scene;
  readonly ball: BallView;
  readonly rings: RingsView;
  readonly marker: MarkerView;
  readonly trail: TrailView;
  /**
   * Per-frame view update hook (allocation-free): billboards the aiming rig to
   * face the camera, advances the marker's breathing pulse, advances the trail's
   * post-stop fade and re-syncs the ribbon from the trail buffer.
   */
  update(dt: number, camera: THREE.Camera): void;
  /**
   * Moves the impact marker: `x`, `y` in ring-radius units (+x right, +y up,
   * already clamped to the unit circle). Round orb — no tilt/orientation.
   */
  setAim(x: number, y: number): void;
  /**
   * Hides/reveals the whole aiming rig (target rings + halo + impact marker).
   * Hidden from swing expiry through FLIGHT / ROLL / RESULT, visible again in READY.
   */
  setAimRigVisible(visible: boolean): void;
  /** Hides/reveals only the impact marker (the rings stay visible in READY; the marker only shows while SWING). */
  setMarkerVisible(visible: boolean): void;
  /** Places the ball centre (x, y, z) and moves/fades the blob shadow under it. */
  setBall(x: number, y: number, z: number): void;
  /** Rolls the ball's spin for ground velocity (vx, vz) over `dt` seconds. */
  spinBall(dt: number, vx: number, vz: number): void;
  /** Re-tees the ball + blob shadow at the origin (READY). */
  resetBall(): void;
  /** CSS viewport size in px (keeps the trail ribbon a constant pixel width). */
  setViewport(widthPx: number, heightPx: number): void;
  /** Ball stopped: start the trail's post-stop fade-out over `anim.trail.fadeSeconds`. */
  freezeTrail(): void;
  /** Empties the trail and restores full ribbon opacity (launch / READY). */
  clearTrail(): void;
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

/** Builds the complete stage: scene, fog, lights, ground, ball + tee + blob, aim rig, trail. */
export function createStage(trailBuffer: TrailBuffer): Stage {
  const scene = new THREE.Scene();
  scene.name = 'tee-stage';
  scene.background = new THREE.Color(VOID_COLOR);
  scene.fog = new THREE.Fog(VOID_COLOR, config.scene.fog.nearM, config.scene.fog.farM);
  addLights(scene);

  const gradientMap = createToonGradientMap(config.scene.light.toonSteps, config.scene.light.toonShadeFloor);
  scene.add(createGround(gradientMap));

  const ball = createBall(gradientMap);
  scene.add(ball.root);

  // Trail ribbon (M4): reads the pooled ball positions pushed by FLIGHT / ROLL.
  const trail = createTrailView(trailBuffer);
  scene.add(trail.mesh);

  // Aiming rig (M2/M4.5): target rings + impact marker, concentric on the teed ball.
  // The rig's +Z faces the camera (update below), so children live in a flat
  // XY plane: +x right, +y up, distances in metres.
  const rings = createRings();
  const marker = createMarkerView(rings.radiusM);
  const aimRig = new THREE.Group();
  aimRig.name = 'aiming-rig';
  aimRig.position.set(0, ball.teeCentreY, 0);
  aimRig.add(rings.mesh, marker.mesh);
  scene.add(aimRig);

  // Trail fade state: full opacity until the ball stops, then linear fade-out.
  const fadeSeconds = Math.max(0, config.anim.trail.fadeSeconds);
  let trailFade = 1;
  let trailFading = false;

  return {
    scene,
    ball,
    rings,
    marker,
    trail,

    update: (dt: number, camera: THREE.Camera): void => {
      // Billboard: same world orientation as the camera ⇒ the rings' local XY
      // plane is screen-parallel through the ball's centre.
      aimRig.quaternion.copy(camera.quaternion);
      marker.update(dt); // M4.5: breathing pulse of the impact marker

      if (trailFading) {
        trailFade = fadeSeconds > 0 ? Math.max(0, trailFade - dt / fadeSeconds) : 0;
        if (trailFade <= 0) trailFading = false;
      }
      trail.setFade(trailFade);
      trail.sync();
    },

    setAim: (x: number, y: number): void => {
      marker.setPose(x, y);
    },

    setAimRigVisible: (visible: boolean): void => {
      aimRig.visible = visible;
    },

    setMarkerVisible: (visible: boolean): void => {
      marker.mesh.visible = visible;
    },

    setBall: (x: number, y: number, z: number): void => {
      ball.setPose(x, y, z);
    },

    spinBall: (dt: number, vx: number, vz: number): void => {
      ball.spin(dt, vx, vz);
    },

    resetBall: (): void => {
      ball.reset();
    },

    setViewport: (widthPx: number, heightPx: number): void => {
      trail.setViewport(widthPx, heightPx);
    },

    freezeTrail: (): void => {
      trailFading = true;
    },

    clearTrail: (): void => {
      trailFade = 1;
      trailFading = false;
    },
  };
}
