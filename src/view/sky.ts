import * as THREE from 'three';
import { config } from '../config';
import { hash2i } from './terrain';

/**
 * Sky clouds (M9, PLAN §10 "The Hole"): a handful of subtle white billboard
 * sprites riding a ring around the hole's midpoint at the far-fog distance,
 * barely drifting. ONE instanced draw call. Fog is off for them — they sit
 * beyond `scene.fog.flightFarM` and must read against the sky, not dissolve
 * into it (the terrain they overfly dissolves seamlessly into the same sky).
 */

/** Cloud sprite texture, px (soft overlapping blobs, white → transparent). */
const CLOUD_CANVAS_W = 256;
const CLOUD_CANVAS_H = 128;

/** Builds the shared cloud sprite texture (deterministic blob layout). */
function createCloudTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = CLOUD_CANVAS_W;
  canvas.height = CLOUD_CANVAS_H;
  const ctx = canvas.getContext('2d');
  if (ctx === null) {
    throw new Error('[golf-hackers] 2D canvas context unavailable for the cloud texture');
  }
  ctx.clearRect(0, 0, CLOUD_CANVAS_W, CLOUD_CANVAS_H);
  const blobs = 7;
  for (let i = 0; i < blobs; i += 1) {
    const n = hash2i(i, 53, config.scene.terrain.seed);
    const m = hash2i(i, 97, config.scene.terrain.seed);
    const cx = CLOUD_CANVAS_W * (0.2 + n * 0.6);
    const cy = CLOUD_CANVAS_H * (0.42 + m * 0.24);
    const r = CLOUD_CANVAS_H * (0.28 + m * 0.22);
    const gradient = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    gradient.addColorStop(0, 'rgba(255, 255, 255, 0.95)');
    gradient.addColorStop(0.6, 'rgba(255, 255, 255, 0.55)');
    gradient.addColorStop(1, 'rgba(255, 255, 255, 0)');
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.name = 'sky-clouds';
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export interface CloudsView {
  readonly mesh: THREE.InstancedMesh;
  /** Advances the barely-there drift and re-billboards every sprite to the camera. */
  update(dt: number, camera: THREE.Camera): void;
}

/** Creates the cloud ring (or an empty, never-drawn mesh when disabled). */
export function createClouds(): CloudsView {
  const cfg = config.scene.clouds;
  const count = cfg.enabled ? Math.max(0, Math.round(cfg.count)) : 0;

  const geometry = new THREE.PlaneGeometry(1, 0.42); // wide, flat cloud puff
  const material = new THREE.MeshBasicMaterial({
    map: count > 0 ? createCloudTexture() : null,
    color: cfg.color,
    transparent: true,
    opacity: THREE.MathUtils.clamp(cfg.opacity, 0, 1),
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false, // beyond fog-far: must read against the sky, not dissolve into it
  });
  const mesh = new THREE.InstancedMesh(geometry, material, Math.max(1, count));
  mesh.name = 'sky-clouds';
  mesh.renderOrder = -1; // behind everything transparent-ish; depth-sorted anyway
  mesh.visible = count > 0;
  mesh.frustumCulled = false; // instances ring the whole hole

  // Per-instance ring slot: azimuth, radius, altitude, size, drift phase.
  const angles: number[] = [];
  const radii: number[] = [];
  const altitudes: number[] = [];
  const sizes: number[] = [];
  for (let i = 0; i < count; i += 1) {
    angles.push((i / Math.max(1, count)) * Math.PI * 2 + hash2i(i, 61, config.scene.terrain.seed) * 0.7);
    radii.push(cfg.ringRadiusM + (hash2i(i, 83, config.scene.terrain.seed) - 0.5) * 2 * cfg.radiusJitterM);
    altitudes.push(cfg.altitudeM + (hash2i(i, 89, config.scene.terrain.seed) - 0.5) * 14);
    sizes.push(cfg.sizeMinM + (cfg.sizeMaxM - cfg.sizeMinM) * hash2i(i, 101, config.scene.terrain.seed));
  }

  const dummy = new THREE.Object3D();
  const centreZ = cfg.ringCentreZM;

  return {
    mesh,

    update(dt: number, camera: THREE.Camera): void {
      if (count === 0) return;
      for (let i = 0; i < count; i += 1) {
        // Barely drifting: tangential creep along the ring.
        angles[i] = angles[i]! + (cfg.driftSpeedMps * dt) / Math.max(1, radii[i]!);
        const a = angles[i]!;
        const r = radii[i]!;
        dummy.position.set(Math.cos(a) * r, altitudes[i]!, centreZ + Math.sin(a) * r);
        dummy.quaternion.copy(camera.quaternion); // billboard to the camera
        dummy.scale.setScalar(sizes[i]!);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
      }
      mesh.instanceMatrix.needsUpdate = true;
    },
  };
}
