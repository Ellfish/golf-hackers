import * as THREE from 'three';
import { config } from '../config';

/**
 * Dust / grass-puff particles (M8 landing juice, PLAN §11 — presentation only).
 *
 * A small CPU-advanced pool of point sprites in ONE draw call (`THREE.Points`):
 * the touchdown puff spawns a ring of outward-drifting particles at the landing
 * point, and ROLL spawns occasional small kicks under a fast ball. Velocities,
 * ages and alphas are plain pooled arrays — nothing is allocated in the hot
 * path, and the mesh hides itself when the pool is empty.
 *
 * Look: soft round sprites (gl_PointCoord falloff) in `anim.landJuice.color`,
 * sized in WORLD metres so they read at the drone-chase distance. Fog is ON so
 * distant puffs dissolve with the turf they sit on (the flight fog owns the
 * look; near-tee puffs would only appear in the arc debug view at subpixel size).
 */

/** Pool capacity: enough for one touchdown ring + rolling kicks in flight. */
const POOL_SIZE = 48;

/** Per-particle scratch state (pooled; the hot path only writes these). */
const px = new Float32Array(POOL_SIZE);
const py = new Float32Array(POOL_SIZE);
const pz = new Float32Array(POOL_SIZE);
const vx = new Float32Array(POOL_SIZE);
const vy = new Float32Array(POOL_SIZE);
const vz = new Float32Array(POOL_SIZE);
const age = new Float32Array(POOL_SIZE);
const life = new Float32Array(POOL_SIZE);
const size = new Float32Array(POOL_SIZE);
/** True while particle i is alive. */
const alive = new Array<boolean>(POOL_SIZE).fill(false);

const VERTEX_SHADER = /* glsl */ `
  uniform float uPxPerWorld; // device px per world metre at 1 m (fov × viewport height)
  attribute float aSize;
  attribute float aAlpha;
  varying float vAlpha;
  #include <fog_pars_vertex>

  void main() {
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    // Perspective size clamp: keeps far puffs subpixel-quiet and near puffs sane
    // even where the GL point-size range is small.
    float pointPx = aSize * uPxPerWorld / max(0.1, -mvPosition.z);
    gl_PointSize = clamp(pointPx, 1.0, 96.0);
    vAlpha = aAlpha;
    #include <fog_vertex>
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  varying float vAlpha;
  #include <fog_pars_fragment>

  void main() {
    float r = length(gl_PointCoord - 0.5) * 2.0;
    float a = vAlpha * uOpacity * (1.0 - smoothstep(0.35, 1.0, r));
    if (a <= 0.004) discard;
    gl_FragColor = vec4(uColor, a);
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`;

export interface DustView {
  readonly points: THREE.Points;
  /**
   * Spawns `count` puffs at world (x, z) — a ring drifting outward and up.
   * Allocation-free; silently drops excess particles when the pool is full.
   */
  spawn(x: number, z: number, count: number, speedScale: number): void;
  /** Advances every live particle by dt (allocation-free); hides the mesh when empty. */
  update(dt: number): void;
  /** Camera FOV + viewport height + pixel ratio → the size conversion uniform. */
  setProjection(fovDeg: number, viewportHeightPx: number, pixelRatio: number): void;
  /** Kills every particle (READY / re-tee). */
  clear(): void;
}

export function createDustView(): DustView {
  const juice = config.anim.landJuice;

  const positions = new Float32Array(POOL_SIZE * 3);
  const sizeAttr = new Float32Array(POOL_SIZE);
  const alphaAttr = new Float32Array(POOL_SIZE);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage));
  geometry.setAttribute('aSize', new THREE.BufferAttribute(sizeAttr, 1).setUsage(THREE.DynamicDrawUsage));
  geometry.setAttribute('aAlpha', new THREE.BufferAttribute(alphaAttr, 1).setUsage(THREE.DynamicDrawUsage));
  geometry.setDrawRange(0, 0);
  // No index/bounding sphere: positions are rewritten per frame and the mesh is
  // never frustum-culled (it must survive at any chase distance).
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);

  const uniforms = {
    ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
    uPxPerWorld: { value: 1000 },
    uColor: { value: new THREE.Color(juice.color) },
    uOpacity: { value: THREE.MathUtils.clamp(juice.opacity, 0, 1) },
  };

  const material = new THREE.ShaderMaterial({
    name: 'dust-material',
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    uniforms,
    transparent: true,
    depthWrite: false,
    fog: true, // distant puffs dissolve with the turf (scene.fog drives the uniforms)
  });

  const points = new THREE.Points(geometry, material);
  points.name = 'dust-puffs';
  points.frustumCulled = false;
  points.renderOrder = 5; // above the stage + trail, below the aim rig
  points.visible = false;

  /** Dirty flag: attribute uploads only happen while something is alive. */
  let anyAlive = false;

  return {
    points,

    spawn(x: number, z: number, count: number, speedScale: number): void {
      const speed = juice.puffSpeedM * speedScale;
      const rise = juice.puffRiseM * speedScale;
      let spawned = 0;
      for (let i = 0; i < POOL_SIZE && spawned < count; i += 1) {
        if (alive[i]!) continue;
        // Uniform ring angle + jittered speed/size/lifetime.
        const angle = ((i * 2.399) + Math.random() * 0.6) % (Math.PI * 2); // golden-angle + jitter
        const scale = 0.55 + Math.random() * 0.7;
        px[i]! = x + Math.cos(angle) * 0.012;
        py[i]! = config.scene.ball.radiusM * 0.5;
        pz[i]! = z + Math.sin(angle) * 0.012;
        vx[i]! = Math.cos(angle) * speed * scale;
        vy[i]! = rise * (0.5 + Math.random() * 0.8);
        vz[i]! = Math.sin(angle) * speed * scale;
        age[i]! = 0;
        life[i]! = juice.puffSeconds * (0.7 + Math.random() * 0.6);
        size[i]! = juice.puffSizeM * (0.7 + Math.random() * 0.6);
        alphaAttr[i]! = 1;
        alive[i]! = true;
        spawned += 1;
      }
      anyAlive = true;
      points.visible = true;
    },

    update(dt: number): void {
      if (!anyAlive) return;
      let live = 0;
      for (let i = 0; i < POOL_SIZE; i += 1) {
        if (!alive[i]) continue;
        age[i]! += dt;
        if (age[i]! >= life[i]!) {
          alive[i]! = false;
          alphaAttr[i]! = 0;
          continue;
        }
        // Drift + gentle gravity + ease-out fade.
        const t = age[i]! / life[i]!;
        vy[i]! -= dt * 0.9; // a puff settles, it doesn't fall like a stone
        px[i]! += vx[i]! * dt;
        py[i]! += vy[i]! * dt;
        pz[i]! += vz[i]! * dt;
        if (py[i]! < 0.002) py[i]! = 0.002;
        vx[i]! *= 1 - Math.min(1, dt * 1.6);
        vz[i]! *= 1 - Math.min(1, dt * 1.6);
        const o = live * 3;
        positions[o] = px[i]!;
        positions[o + 1] = py[i]!;
        positions[o + 2] = pz[i]!;
        sizeAttr[live] = size[i]! * (1 + t * 1.4); // puffs swell as they fade
        alphaAttr[live] = 1 - t * t;
        alive[live] = true;
        if (live !== i) {
          alive[i]! = false;
          alive[live] = true;
          // Move scratch state with the particle (swap is unnecessary — the
          // pool is small and order is irrelevant).
          px[live] = px[i]!; py[live] = py[i]!; pz[live] = pz[i]!;
          vx[live] = vx[i]!; vy[live] = vy[i]!; vz[live] = vz[i]!;
          age[live] = age[i]!; life[live] = life[i]!; size[live] = size[i]!;
        }
        live += 1;
      }
      anyAlive = live > 0;
      points.visible = anyAlive;
      if (!anyAlive) return;

      geometry.setDrawRange(0, live);
      geometry.attributes.position!.needsUpdate = true;
      geometry.attributes.aSize!.needsUpdate = true;
      geometry.attributes.aAlpha!.needsUpdate = true;
    },

    setProjection(fovDeg: number, viewportHeightPx: number, pixelRatio: number): void {
      const fovRad = (Math.max(1, fovDeg) * Math.PI) / 180;
      uniforms.uPxPerWorld.value =
        (Math.max(1, viewportHeightPx) * Math.max(0.5, pixelRatio)) / (2 * Math.tan(fovRad / 2));
    },

    clear(): void {
      anyAlive = false;
      points.visible = false;
      for (let i = 0; i < POOL_SIZE; i += 1) alive[i]! = false;
      geometry.setDrawRange(0, 0);
    },
  };
}
