import * as THREE from 'three';
import { config } from '../config';

/**
 * Ground view (M1): a large flat plane with a canvas-generated mowing-stripe
 * texture (two close pastel greens, PLAN.md §3). The texture repeats forever
 * and the plane is sized far beyond fog-far, so the field reads as an
 * "effectively infinite green" dissolving into the black void (PLAN.md §13).
 */

/** Stripe canvas width, px: one repeat holds two equal stripes (A | B). */
const TEXTURE_WIDTH_PX = 64;
/** Stripe canvas height, px: stripes run along the texture's v axis, so a few rows suffice. */
const TEXTURE_HEIGHT_PX = 4;
/** Anisotropy request for crisp stripes at grazing angles (three clamps it to the GPU max). */
const TEXTURE_ANISOTROPY = 4;
/** M8 AO disc: texture size, px. */
const AO_CANVAS_PX = 128;
/** Lifts the AO disc a hair off the ground (below the blob shadow's 0.001 m). */
const AO_Y_M = 0.0005;

function createStripeTexture(): THREE.CanvasTexture {
  const { stripeColorA, stripeColorB, stripeWidthM, stripeAngleDeg, sizeM } = config.scene.ground;

  const canvas = document.createElement('canvas');
  canvas.width = TEXTURE_WIDTH_PX;
  canvas.height = TEXTURE_HEIGHT_PX;
  const ctx = canvas.getContext('2d');
  if (ctx === null) {
    throw new Error('[golf-hackers] 2D canvas context unavailable for the ground stripe texture');
  }

  ctx.fillStyle = stripeColorA;
  ctx.fillRect(0, 0, TEXTURE_WIDTH_PX / 2, TEXTURE_HEIGHT_PX);
  ctx.fillStyle = stripeColorB;
  ctx.fillRect(TEXTURE_WIDTH_PX / 2, 0, TEXTURE_WIDTH_PX / 2, TEXTURE_HEIGHT_PX);

  const texture = new THREE.CanvasTexture(canvas);
  texture.name = 'ground-stripes';
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = TEXTURE_ANISOTROPY;

  // One texture repeat = two stripes = 2 × stripeWidthM, on both axes so that
  // rotating the pattern by stripeAngleDeg keeps the same physical period.
  const periodM = Math.max(0.001, stripeWidthM * 2);
  const repeats = sizeM / periodM;
  texture.repeat.set(repeats, repeats);
  texture.rotation = THREE.MathUtils.degToRad(stripeAngleDeg);
  texture.needsUpdate = true;

  return texture;
}

/** Builds the ground plane mesh (world-space, y = 0, centred on the tee). */
export function createGround(gradientMap: THREE.Texture): { ground: THREE.Mesh; ao: THREE.Mesh } {
  const { sizeM, teeAo } = config.scene.ground;

  const geometry = new THREE.PlaneGeometry(sizeM, sizeM);
  // UV u runs along +X, v along −Z once the plane lies flat — stripes run downrange at angle 0.
  geometry.rotateX(-Math.PI / 2);

  const material = new THREE.MeshToonMaterial({
    map: createStripeTexture(),
    gradientMap,
  });

  const ground = new THREE.Mesh(geometry, material);
  ground.name = 'ground';
  ground.matrixAutoUpdate = false;
  ground.updateMatrix();

  // --- M8: baked ambient-occlusion gradient disc under the tee ---------------
  // PLAN §11: AO is a baked texture/vertex gradient, never a screen-space pass.
  // One soft radial darkening centred on the tee grounds the near field (the
  // landing spots out in the field are covered by the ball's blob shadow).
  const aoSize = Math.max(0.01, teeAo.radiusM) * 2;
  const aoGeometry = new THREE.PlaneGeometry(aoSize, aoSize);
  aoGeometry.rotateX(-Math.PI / 2);
  const aoCanvas = document.createElement('canvas');
  aoCanvas.width = AO_CANVAS_PX;
  aoCanvas.height = AO_CANVAS_PX;
  const aoCtx = aoCanvas.getContext('2d');
  if (aoCtx === null) {
    throw new Error('[golf-hackers] 2D canvas context unavailable for the ground AO texture');
  }
  const half = AO_CANVAS_PX / 2;
  const aoGradient = aoCtx.createRadialGradient(half, half, 0, half, half, half);
  aoGradient.addColorStop(0, 'rgba(4, 16, 8, 1)');
  aoGradient.addColorStop(0.55, 'rgba(4, 16, 8, 0.55)');
  aoGradient.addColorStop(1, 'rgba(4, 16, 8, 0)');
  aoCtx.fillStyle = aoGradient;
  aoCtx.fillRect(0, 0, AO_CANVAS_PX, AO_CANVAS_PX);
  const aoTexture = new THREE.CanvasTexture(aoCanvas);
  aoTexture.name = 'ground-tee-ao';
  const aoMaterial = new THREE.MeshBasicMaterial({
    map: aoTexture,
    transparent: true,
    opacity: THREE.MathUtils.clamp(teeAo.opacity, 0, 1),
    depthWrite: false,
  });
  const ao = new THREE.Mesh(aoGeometry, aoMaterial);
  ao.name = 'ground-tee-ao';
  ao.position.set(0, AO_Y_M, 0); // a hair above the field, below the blob shadow (renderOrder 2)
  ao.renderOrder = 1;
  ao.matrixAutoUpdate = false;
  ao.updateMatrix();

  return { ground, ao };
}
