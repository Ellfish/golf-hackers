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
export function createGround(gradientMap: THREE.Texture): THREE.Mesh {
  const { sizeM } = config.scene.ground;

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
  return ground;
}
