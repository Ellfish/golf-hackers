import * as THREE from 'three';
import { config } from '../config';
import type { TrailBuffer } from '../systems/trail';
import { createBall, type BallView } from './ball';
import { createBurstView } from './burst';
import { createClubView } from './club';
import { createDustView } from './dust';
import { createGround } from './ground';
import { createFlag } from './green';
import { createMarkerView, type MarkerView } from './marker';
import { createRings, type RingsView } from './rings';
import { createClouds } from './sky';
import { createTrees } from './trees';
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
 *
 * M5 adds the IMPACT presentation (PLAN §4 / §8 / §10):
 *   - the club (view/club.ts) lives in world space at the scene root; the
 *     balance of its sweep/follow-through/fade is advanced by the STATES through
 *     `advanceClubSwing(dt)` (IMPACT → FLIGHT / ROLL / RESULT), not by the render
 *     loop, so the face centre lands on the marker's final position on the exact
 *     frame the IMPACT state calls contact;
 *   - the target rings stay visible through IMPACT (only the marker hides at
 *     expiry — the club replaces it as the actor);
 *   - at contact the rings flash `ui.labelColors[label]` at strength 1 through
 *     the existing RingsView.setFlash hook, decaying linearly over
 *     `anim.impactFlashMs`; while/after the flash decays, `advanceClubSwing`
 *     drives the decay and hides the aim rig once the flash reaches 0. A whiff
 *     never flashes — IMPACT simply hides the aim rig at contact.
 *
 * M6 adds two thin hooks driven from main.ts: `setFog(near, far)` (the camera
 * rig's live tee ↔ flight fog blend) and `setBallScale(scale)` (the ball's
 * minimum-apparent-size factor, applied to the ball mesh + blob shadow by
 * view/ball.ts). No new meshes, materials or draw calls.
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
  /** Empties the trail and restores full ribbon opacity (launch / READY / SWING). */
  clearTrail(): void;
  /**
   * M9.6 (user review): arms/disarms the trail's live-ball virtual head. main.ts sets
   * it true ONLY while the simulation is in flight/roll (and not while the hole-out
   * drop tween owns the ball's display pose); in every other phase the ribbon ends at
   * its last buffer point (the exact resting spot), so the head can never bridge
   * stale buffer points to the re-teed ball in READY / SWING / FLY-BACK.
   */
  setTrailHead(active: boolean): void;
  /**
   * M5: starts the club sweep at t = 0 toward the marker's final position
   * (`x`, `y` in ring-radius units). Captures the aiming rig's current
   * camera-parallel frame as the target plane, so at contact the face centre
   * sits exactly on the marker's world point.
   */
  startClubSwing(x: number, y: number): void;
  /**
   * M5: advances the club sweep/follow-through/fade and the ring-flash decay
   * by `dt` seconds (no-op when both are idle; allocation-free). Called by the
   * IMPACT / FLIGHT / ROLL / RESULT states.
   */
  advanceClubSwing(dt: number): void;
  /** M5: flashes the target rings in `color` at strength 1 at contact (decays over `anim.impactFlashMs`, then the aim rig hides). */
  flashRings(color: string): void;
  /** M5: hides the club and clears any ring flash (READY / R abort). */
  resetImpactFx(): void;
  /**
   * M6: sets the scene fog's near / far distance (metres). main.ts writes the
   * camera rig's live blend every frame: tee fog (0.65 / 2.9 m) → flight fog
   * while the drone chases → back to tee during FLY-BACK. Two number writes.
   */
  setFog(nearM: number, farM: number): void;
  /**
   * M6: ball minimum-apparent-size scale (≥ 1): scales the ball mesh + its blob
   * shadow so the ball never renders smaller than `scene.ball.minApparentPx`
   * CSS px. No-op when the scale is unchanged.
   */
  setBallScale(scale: number): void;
}

/** Void / fog colour — the M9 sky (was pure black, the M0 void: PLAN.md §3). */
const SKY_COLOR = config.scene.sky.color;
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
  // M9: the void became the sky — background, clear colour and fog dissolve all share scene.sky.color.
  scene.background = new THREE.Color(SKY_COLOR);
  // M6: tee fog at boot; main.ts drives fog.near / fog.far from the camera rig's tee ↔ flight blend.
  const fog = new THREE.Fog(SKY_COLOR, config.scene.fog.nearM, config.scene.fog.farM);
  scene.fog = fog;
  addLights(scene);

  const gradientMap = createToonGradientMap(config.scene.light.toonSteps, config.scene.light.toonShadeFloor);
  const { ground, ao } = createGround(gradientMap);
  scene.add(ground, ao);

  // M9 world: the instanced forest, the distant cloud ring and the flag at the cup.
  const trees = createTrees(gradientMap);
  scene.add(trees.root);
  const clouds = createClouds();
  scene.add(clouds.mesh);
  const flag = createFlag(gradientMap);
  scene.add(flag.root);

  // M8 landing juice hooks: the ball view detects touchdown from the simulated
  // pose; the stage spawns the pooled dust puff at the exact landing point.
  const dust = createDustView();
  scene.add(dust.points);
  const ball = createBall(gradientMap, {
    onLand: (x, z): void => {
      dust.spawn(x, z, config.anim.landJuice.puffCount, 1);
    },
  });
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

  // Club (M5): world-space strike actor, hidden until IMPACT starts the sweep.
  const club = createClubView(gradientMap);
  scene.add(club.root);

  // M8 contact punch: one pooled additive burst quad at the contact point (the
  // teed ball's position), billboarded to the camera each frame while playing.
  const burst = createBurstView();
  burst.mesh.position.set(0, ball.teeCentreY, 0);
  scene.add(burst.mesh);

  // Ring impact flash (M5): strength 1 at contact, linear decay over anim.impactFlashMs, then the aim rig hides.
  const flashSeconds = Math.max(0, config.anim.impactFlashMs) / 1000;
  const flashColor = new THREE.Color(0xffffff);
  let flashActive = false;
  let flashRemaining = 0;

  // Trail fade state: full opacity until the ball stops, then linear fade-out.
  const fadeSeconds = Math.max(0, config.anim.trail.fadeSeconds);
  let trailFade = 1;
  let trailFading = false;
  // M9.4 (user review): the live ball display position, remembered so the trail
  // ribbon can extend to it every frame (a smooth virtual head) instead of
  // lagging the last 15 Hz sample and snapping forward four times a second —
  // that 15 Hz head pumping was the flicker a few ball-widths behind the ball.
  let liveBallX = 0;
  let liveBallY = 0;
  let liveBallZ = 0;
  /** M9.6: true only while the virtual head may be attached (sim in flight/roll). */
  let trailHeadActive = false;
  /** CSS viewport height, px (M8: the dust sprites' world→pixel size conversion). */
  let viewportHeightPx = 1;

  // M8 rolling dust kicks: throttled in stage.spinBall (the ROLL state calls it
  // every frame with the ground velocity; the kick position is extrapolated to
  // the ball's end-of-frame pose so the puffs sit under the ball, not behind it).
  const rollKickIntervalS = Math.max(0, config.anim.landJuice.rollKickIntervalS);
  const rollKickMinSpeed = Math.max(0, config.anim.landJuice.rollKickMinSpeedMps);
  const rollKickPuffs = Math.max(0, config.anim.landJuice.rollKickPuffs);
  let kickCooldown = 0;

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

      // M8 juice clocks: ball squash + blob pulse, contact burst, dust pool.
      ball.update(dt);
      burst.update(dt);
      burst.mesh.quaternion.copy(camera.quaternion);
      dust.update(dt);
      // M9 world clocks: the flag's cloth sway + the clouds' drift/billboarding.
      flag.update(dt);
      clouds.update(dt, camera);
      if (camera instanceof THREE.PerspectiveCamera) {
        dust.setProjection(
          camera.fov,
          viewportHeightPx,
          Math.min(window.devicePixelRatio || 1, config.render.pixelRatioCap),
        );
      }
      if (kickCooldown > 0) kickCooldown -= dt;

      if (trailFading) {
        trailFade = fadeSeconds > 0 ? Math.max(0, trailFade - dt / fadeSeconds) : 0;
        if (trailFade <= 0) trailFading = false;
      }
      trail.setFade(trailFade);
      // M9.6 (user review): attach the live-ball virtual head ONLY while the ball is
      // actually flying/rolling; otherwise the ribbon ends at its last buffer point (the
      // exact resting position pushed on stop), so no phase can draw a spurious segment.
      if (trailHeadActive) {
        trail.sync(liveBallX, liveBallY, liveBallZ);
      } else {
        trail.sync();
      }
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
      liveBallX = x;
      liveBallY = y;
      liveBallZ = z;
    },

    spinBall: (dt: number, vx: number, vz: number): void => {
      ball.spin(dt, vx, vz);
      // M8 rolling dust kicks (presentation only): under a fast rolling ball,
      // throttled by config, extrapolated to the ball's end-of-frame pose.
      if (rollKickPuffs > 0 && kickCooldown <= 0 && dt > 0) {
        const speed = Math.sqrt(vx * vx + vz * vz);
        if (speed >= rollKickMinSpeed) {
          kickCooldown = rollKickIntervalS;
          const speedScale = Math.min(1, speed / (rollKickMinSpeed * 4));
          dust.spawn(
            ball.ball.position.x + vx * dt,
            ball.ball.position.z + vz * dt,
            rollKickPuffs,
            0.35 + 0.4 * speedScale,
          );
        }
      }
    },

    resetBall: (): void => {
      ball.reset();
      dust.clear(); // stale puffs never survive a re-tee
    },

    setViewport: (widthPx: number, heightPx: number): void => {
      viewportHeightPx = heightPx;
      trail.setViewport(widthPx, heightPx);
    },

    freezeTrail: (): void => {
      trailFading = true;
    },

    clearTrail: (): void => {
      trailFade = 1;
      trailFading = false;
    },

    setTrailHead: (active: boolean): void => {
      trailHeadActive = active;
    },

    startClubSwing: (x: number, y: number): void => {
      // aimRig.quaternion is the tee-framing camera quaternion (the camera never moves during IMPACT).
      club.startSweep(aimRig.position, aimRig.quaternion, x, y);
    },

    advanceClubSwing: (dt: number): void => {
      club.advance(dt);
      if (!flashActive) return;
      flashRemaining -= dt;
      if (flashRemaining <= 0) {
        flashActive = false;
        flashRemaining = 0;
        rings.setFlash(flashColor, 0);
        aimRig.visible = false; // rings leave once the impact flash has decayed
      } else {
        rings.setFlash(flashColor, flashRemaining / flashSeconds);
      }
    },

    flashRings: (color: string): void => {
      flashColor.set(color);
      // M8 impact punch: the additive contact burst + the ball squash, exactly
      // at the contact instant (this hook only fires for struck shots).
      burst.trigger();
      ball.punchImpact();
      if (flashSeconds <= 0) {
        // Zero-duration flash: nothing to show — clear and hide the rings at once.
        flashActive = false;
        flashRemaining = 0;
        rings.setFlash(flashColor, 0);
        aimRig.visible = false;
        return;
      }
      flashActive = true;
      flashRemaining = flashSeconds;
      rings.setFlash(flashColor, 1);
    },

    resetImpactFx: (): void => {
      club.reset();
      burst.reset();
      flashActive = false;
      flashRemaining = 0;
      rings.setFlash(flashColor, 0);
    },

    setFog: (nearM: number, farM: number): void => {
      fog.near = nearM;
      fog.far = farM;
    },

    setBallScale: (scale: number): void => {
      ball.setApparentScale(scale);
    },
  };
}
