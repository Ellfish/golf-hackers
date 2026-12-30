import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { config } from '../config';
import { centerlineX, corridorHalfWidthM, hash2i, terrainHeight } from './terrain';

/**
 * Trees (M9, PLAN §10 "The Hole"): instanced low-poly toon trees — TWO archetypes
 * (blob canopy / cone canopy), one InstancedMesh each ⇒ 2 draw calls for the
 * whole forest. They line both sides of the wandering fairway corridor (with
 * density variation and clearings) plus a backdrop band behind the green, and
 * only inside the visible fog range — farther trees would never be seen. Every
 * tree sits ON the terrain (`terrainHeight` — the corridor itself stays clear),
 * and per-instance scale/tint jitter keeps the rows from reading as planted
 * soldiers. Fog dissolves them into `scene.sky.color` exactly like the turf.
 */

/** Placement/determinism helpers ------------------------------------------- */

/** mulberry32: small deterministic PRNG for placement jitter. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return (): number => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Smooth 1D value noise (deterministic, hash-backed) for density/clearings. */
function noise1(x: number, seed: number): number {
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * (3 - 2 * f);
  const a = hash2i(i, 71, seed);
  const b = hash2i(i + 1, 71, seed);
  return a + (b - a) * u;
}

/** Tree geometry ------------------------------------------------------------- */

/** Chunky faceted conversion (same look as the tee in view/ball.ts). */
function faceted(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  // Polyhedron geometries (icosahedron) are already non-indexed: toNonIndexed
  // would warn. Everything else is indexed and benefits from per-face normals.
  const flat = geometry.index !== null ? geometry.toNonIndexed() : geometry;
  flat.computeVertexNormals();
  return flat;
}

/** Paints every vertex of `geometry` with `color` (sRGB hex) — pre-merge. */
function paint(geometry: THREE.BufferGeometry, color: string): THREE.BufferGeometry {
  const count = geometry.getAttribute('position').count;
  const rgb = new THREE.Color(color);
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i += 1) {
    colors[i * 3] = rgb.r;
    colors[i * 3 + 1] = rgb.g;
    colors[i * 3 + 2] = rgb.b;
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geometry;
}

const TRUNK_COLOR = '#7a5230';
const BLOB_CANOPY_COLOR = '#4f9e4a';
const CONE_CANOPY_COLOR = '#3f8f52';

/** Archetype A: round blob canopy on a short trunk (deciduous cartoon look). */
function blobTreeGeometry(): THREE.BufferGeometry {
  const trunk = faceted(new THREE.CylinderGeometry(0.09, 0.13, 1.15, 6, 1, true));
  trunk.translate(0, 0.575, 0);
  const canopy = faceted(new THREE.IcosahedronGeometry(0.95, 1));
  canopy.scale(1, 0.78, 1);
  canopy.translate(0, 1.95, 0);
  return mergeGeometries([paint(trunk, TRUNK_COLOR), paint(canopy, BLOB_CANOPY_COLOR)]);
}

/** Archetype B: stacked cone canopy on a taller trunk (conifer cartoon look). */
function coneTreeGeometry(): THREE.BufferGeometry {
  const trunk = faceted(new THREE.CylinderGeometry(0.07, 0.11, 1.0, 6, 1, true));
  trunk.translate(0, 0.5, 0);
  const cone1 = faceted(new THREE.ConeGeometry(0.78, 1.15, 7, 1, true));
  cone1.translate(0, 1.45, 0);
  const cone2 = faceted(new THREE.ConeGeometry(0.56, 0.95, 7, 1, true));
  cone2.translate(0, 2.15, 0);
  return mergeGeometries([paint(trunk, TRUNK_COLOR), paint(cone1, CONE_CANOPY_COLOR), paint(cone2, CONE_CANOPY_COLOR)]);
}

/** Placement ----------------------------------------------------------------- */

interface TreeSpot {
  x: number;
  z: number;
  scale: number;
  blob: boolean;
}

/** One deterministic placement pass → tree spots (corridor lining + backdrop). */
function placeTrees(): TreeSpot[] {
  const cfg = config.scene.trees;
  const seed = cfg.seed;
  const rng = mulberry32(seed ^ 0x9e3779b9);
  const spots: TreeSpot[] = [];

  // --- Forest in the rough along both sides of the corridor ------------------
  // M9.3 (user review): a deep multi-row band of trees filling the rough on
  // each side — forest walls framing the fairway (was a single lining row
  // with a 40% chance of a second). Density noise keeps groves + clearings.
  const rowSpacing = Math.max(1.5, cfg.liningRowSpacingM);
  const rowsOut = Math.max(1, Math.round(cfg.liningDepthRows));
  for (let s = 6; s <= cfg.rangeM; s += cfg.spacingM) {
    const z = -s;
    for (const side of [-1, 1] as const) {
      const half = corridorHalfWidthM(z);
      for (let row = 0; row < rowsOut; row += 1) {
        const density = noise1(s / cfg.densityScaleM + row * 3.7 + (side > 0 ? 11.1 : 0), seed);
        if (density < cfg.densityThreshold) continue; // groves + clearings
        const offset = half + cfg.edgeOffsetM + row * rowSpacing + rng() * cfg.edgeJitterM;
        const x = centerlineX(z) + side * offset + (rng() - 0.5) * 4;
        const tz = z + (rng() - 0.5) * cfg.spacingM;
        spots.push({
          x,
          z: tz,
          scale: cfg.scaleMin + rng() * (cfg.scaleMax - cfg.scaleMin),
          blob: rng() < cfg.blobShare,
        });
      }
    }
  }

  // --- Backdrop band behind the green ---------------------------------------
  // M9.1 (user review): a much thicker wall than the lining — a jittered
  // columns × rows GRID at its own tighter spacing, with rare noise gaps only.
  const bdSpacing = Math.max(1.5, cfg.backdropSpacingM);
  const rows = Math.max(1, Math.round(cfg.backdropDepthM / bdSpacing));
  // M9.2 (user review): the wall starts behind the fairway collar + fringe,
  // coupled to the corridor end so trees never stand on the fairway.
  const bdStartZ = -(config.scene.turf.corridorEndM + config.scene.turf.fringeWidthM + 3);
  for (let x = -cfg.backdropWidthM; x <= cfg.backdropWidthM; x += bdSpacing) {
    for (let row = 0; row < rows; row += 1) {
      const density = noise1(x / (cfg.densityScaleM * 0.8) + row * 7.31 + 40.3, seed);
      if (density < cfg.backdropDensityThreshold) continue; // rare gaps only
      spots.push({
        x: x + (rng() - 0.5) * bdSpacing,
        z: bdStartZ - (row + rng() * 0.8) * bdSpacing,
        scale: cfg.scaleMin + rng() * (cfg.scaleMax - cfg.scaleMin) * 1.15,
        blob: rng() < cfg.blobShare,
      });
    }
  }

  return spots;
}

export interface TreeView {
  /** Both instanced meshes (2 draw calls; empty groups when disabled). */
  readonly root: THREE.Group;
}

/** Builds the instanced forest. */
export function createTrees(gradientMap: THREE.Texture): TreeView {
  const root = new THREE.Group();
  root.name = 'trees';
  const cfg = config.scene.trees;
  if (!cfg.enabled) return { root };

  const spots = placeTrees();
  const blobs = spots.filter((s) => s.blob);
  const cones = spots.filter((s) => !s.blob);

  const material = new THREE.MeshToonMaterial({ vertexColors: true, gradientMap });

  const build = (geometry: THREE.BufferGeometry, list: TreeSpot[]): void => {
    if (list.length === 0) return;
    const mesh = new THREE.InstancedMesh(geometry, material, list.length);
    mesh.name = 'trees-instanced';
    const dummy = new THREE.Object3D();
    const tint = new THREE.Color();
    const jitter = Math.max(0, Math.min(0.5, cfg.colourJitter));
    for (let i = 0; i < list.length; i += 1) {
      const spot = list[i]!;
      dummy.position.set(spot.x, terrainHeight(spot.x, spot.z), spot.z);
      dummy.scale.setScalar(spot.scale);
      dummy.rotation.y = (hash2i(i, 17, cfg.seed) - 0.5) * 2.4; // spin variation, deterministic
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      // Per-instance tint jitter: brightness ± hue nudge — rows never read as soldiers.
      const n = hash2i(i, 29, cfg.seed);
      const v = 1 - jitter / 2 + n * jitter;
      tint.setRGB(v, v * (0.96 + n * 0.08), v * (0.96 - n * 0.06));
      mesh.setColorAt(i, tint);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor !== null) mesh.instanceColor.needsUpdate = true;
    mesh.frustumCulled = false; // instances span the whole hole; the fog culls visually
    root.add(mesh);
  };

  build(blobTreeGeometry(), blobs);
  build(coneTreeGeometry(), cones);
  return { root };
}
