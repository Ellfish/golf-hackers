import * as THREE from 'three';
import { config } from '../config';

/**
 * Contact flash burst (M8 impact punch, PLAN §11 — presentation only): ONE
 * pooled additive quad at the contact point (the ball's tee position — the ball
 * is still teed at contact), fired by the stage's `flashRings` hook and advanced
 * by `stage.update` alongside the club timeline. Expands from ~35% to full
 * radius while fading to 0 over `anim.impactBurst.ms`, then hides itself.
 *
 * Additive blending, no depth test (like the rings/marker: it must read over
 * the ball, club and turf), renderOrder above the aim rig. Zero draw calls when
 * idle (the mesh is hidden). No post-processing — this is an in-world quad.
 */

const VERTEX_SHADER = /* glsl */ `
  varying vec2 vPos; // −1 … 1 across the quad

  void main() {
    vPos = position.xy;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uColor;
  uniform float uProgress; // 0 at trigger → 1 done (eased by the CPU)
  uniform float uOpacity;

  varying vec2 vPos;

  void main() {
    float r = length(vPos);
    // Hot core + a soft flash body: the core shrinks slightly as the burst
    // grows, so the pop reads as an expanding flash, not a fading circle.
    float body = (1.0 - smoothstep(0.35, 1.0, r)) * (1.0 - uProgress);
    float core = (1.0 - smoothstep(0.0, 0.45, r)) * (1.0 - uProgress * 0.6);
    float a = clamp(body * 0.9 + core, 0.0, 1.0) * uOpacity;
    if (a <= 0.004) discard;
    gl_FragColor = vec4(uColor * a, a); // premultiplied-style output for additive blending
  }
`;

export interface BurstView {
  readonly mesh: THREE.Mesh;
  /** Fires the burst (no-op while already playing — contact happens once per shot anyway). */
  trigger(): void;
  /** Advances the burst clock by dt (allocation-free; no-op when idle). */
  update(dt: number): void;
  /** Cancels and hides the burst (READY / R abort). */
  reset(): void;
}

export function createBurstView(): BurstView {
  const cfg = config.anim.impactBurst;

  const geometry = new THREE.PlaneGeometry(2, 2);
  const material = new THREE.ShaderMaterial({
    name: 'impact-burst-material',
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    uniforms: {
      uColor: { value: new THREE.Color(cfg.color) },
      uProgress: { value: 1 },
      uOpacity: { value: THREE.MathUtils.clamp(cfg.opacity, 0, 1) },
    },
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthTest: false, // reads over the ball, club and turf like the rings/marker
    depthWrite: false,
    premultipliedAlpha: true,
    fog: false,
  });

  const uniforms = material.uniforms;
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'impact-burst';
  mesh.renderOrder = 13; // above the aim rig (11-12): the flash is the loudest thing at contact
  mesh.visible = false;

  const ms = Math.max(0, cfg.ms);
  let progress = 1; // 1 = idle/done

  const apply = (): void => {
    const eased = 1 - Math.pow(1 - progress, 3); // fast pop, gentle settle
    // Scale 0.35 → 1 over the burst; opacity handled in-shader from progress.
    mesh.scale.setScalar((0.35 + 0.65 * eased) * cfg.radiusM);
    uniforms.uProgress!.value = eased;
  };

  return {
    mesh,

    trigger(): void {
      if (ms <= 0) return; // disabled by config: never shown
      progress = 0;
      apply();
      mesh.visible = true;
    },

    update(dt: number): void {
      if (progress >= 1) return;
      progress = Math.min(1, progress + (dt * 1000) / ms);
      if (progress >= 1) {
        mesh.visible = false;
        uniforms.uProgress!.value = 1;
        return;
      }
      apply();
    },

    reset(): void {
      progress = 1;
      mesh.visible = false;
      uniforms.uProgress!.value = 1;
    },
  };
}
