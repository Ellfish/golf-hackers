import * as THREE from 'three';
import { config } from '../config';
import type { TrailBuffer } from '../systems/trail';

/**
 * Trail view (M4, PLAN.md §8) — renders the pooled `TrailBuffer` as one
 * screen-space ribbon (a single triangle-list mesh, one draw call).
 *
 * WebGL ignores `LineBasicMaterial.linewidth` on Windows/ANGLE (every line is
 * 1 px), which would make the trail a hairline at the tee framing. Instead the
 * ribbon is expanded in the vertex shader: every trail point becomes two
 * vertices (left/right of the path); the shader projects the point and its
 * neighbours to NDC, takes the tangent in pixel space, offsets the vertex
 * perpendicular to it by ±`anim.trail.widthPx` / 2, and adds that offset to the
 * clip position. Width is therefore constant in CSS pixels at any distance,
 * zoom, or viewport aspect, and the M6 moving camera needs no special casing.
 *
 * Vertex colours are an alpha gradient along the ribbon: oldest point
 * `anim.trail.tailOpacity`, newest point 1, all multiplied by `fade` (the
 * post-stop fade-out, driven by view/scene.ts over `anim.trail.fadeSeconds`).
 * `fog: false` so the close-up tee fog never swallows the trail (PLAN §10 M4/M6).
 * `sync()` rewrites the dynamic attributes in place from the buffer — no
 * allocations per frame.
 */

export interface TrailView {
  readonly mesh: THREE.Mesh;
  /** CSS viewport size in px (for the constant pixel width). */
  setViewport(widthPx: number, heightPx: number): void;
  /** Post-stop fade factor: 1 = fully visible, 0 = fully faded. */
  setFade(fade: number): void;
  /** Re-uploads the ribbon from the trail buffer (safe to call every frame). */
  sync(): void;
}

const VERTEX_SHADER = /* glsl */ `
  uniform vec2 uViewport;
  uniform float uWidthPx;

  attribute vec3 aPrev;
  attribute vec3 aNext;
  attribute float aSide;
  attribute float aAlpha;

  varying float vAlpha;

  void main() {
    vec4 clip = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    vec4 prevClip = projectionMatrix * modelViewMatrix * vec4(aPrev, 1.0);
    vec4 nextClip = projectionMatrix * modelViewMatrix * vec4(aNext, 1.0);

    vec2 cur = clip.xy / clip.w;
    vec2 prev = prevClip.xy / prevClip.w;
    vec2 next = nextClip.xy / nextClip.w;

    // Tangent in CSS-pixel space so the offset is isotropic in x and y.
    vec2 halfRes = uViewport * 0.5;
    vec2 tangent = (next - prev) * halfRes;
    float len = length(tangent);
    vec2 dir = len > 1e-5 ? tangent / len : vec2(1.0, 0.0);
    vec2 normal = vec2(-dir.y, dir.x);

    vec2 offsetPx = normal * (aSide * uWidthPx * 0.5);
    clip.xy += (offsetPx / halfRes) * clip.w;

    gl_Position = clip;
    vAlpha = aAlpha;
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uColor;
  varying float vAlpha;

  void main() {
    if (vAlpha <= 0.002) discard;
    gl_FragColor = vec4(uColor, vAlpha);
    #include <colorspace_fragment>
  }
`;

export function createTrailView(buffer: TrailBuffer): TrailView {
  const maxPoints = buffer.capacity;
  const maxVertices = maxPoints * 2;
  const trailCfg = config.anim.trail;

  // --- Geometry: 2 vertices per trail point, indexed as one triangle list ----
  const geometry = new THREE.BufferGeometry();
  const position = new Float32Array(maxVertices * 3);
  const prev = new Float32Array(maxVertices * 3);
  const next = new Float32Array(maxVertices * 3);
  const side = new Float32Array(maxVertices);
  const alpha = new Float32Array(maxVertices);

  for (let i = 0; i < maxPoints; i += 1) {
    side[i * 2] = -1;
    side[i * 2 + 1] = 1;
  }

  // Two triangles per ribbon segment (point i → point i + 1).
  const indexCount = Math.max(0, maxPoints - 1) * 6;
  const IndexArray = maxVertices > 65535 ? Uint32Array : Uint16Array;
  const indices = new IndexArray(indexCount);
  for (let i = 0; i < maxPoints - 1; i += 1) {
    const left = i * 2;
    const right = left + 1;
    const nextLeft = left + 2;
    const nextRight = left + 3;
    const base = i * 6;
    indices[base] = left;
    indices[base + 1] = right;
    indices[base + 2] = nextLeft;
    indices[base + 3] = right;
    indices[base + 4] = nextRight;
    indices[base + 5] = nextLeft;
  }

  const posAttr = new THREE.BufferAttribute(position, 3).setUsage(THREE.DynamicDrawUsage);
  const prevAttr = new THREE.BufferAttribute(prev, 3).setUsage(THREE.DynamicDrawUsage);
  const nextAttr = new THREE.BufferAttribute(next, 3).setUsage(THREE.DynamicDrawUsage);
  const alphaAttr = new THREE.BufferAttribute(alpha, 1).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('position', posAttr);
  geometry.setAttribute('aPrev', prevAttr);
  geometry.setAttribute('aNext', nextAttr);
  geometry.setAttribute('aSide', new THREE.BufferAttribute(side, 1));
  geometry.setAttribute('aAlpha', alphaAttr);
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.setDrawRange(0, 0);

  const uniforms = {
    uViewport: { value: new THREE.Vector2(1, 1) },
    uWidthPx: { value: trailCfg.widthPx },
    uColor: { value: new THREE.Color(trailCfg.color) },
  };

  const material = new THREE.ShaderMaterial({
    name: 'trail-material',
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    uniforms,
    transparent: true,
    depthTest: false, // reads over the void, the field and the ball alike
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: false, // PLAN §10 M4/M6: the tee fog must not swallow the trail
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'ball-trail';
  mesh.frustumCulled = false; // vertices are displaced in the shader; never cull
  mesh.renderOrder = 4; // above the opaque stage (0) + shadow (1), below the aim rig (11+)
  mesh.visible = false;

  let fade = 1;

  return {
    mesh,

    setViewport(widthPx: number, heightPx: number): void {
      uniforms.uViewport.value.set(Math.max(1, widthPx), Math.max(1, heightPx));
    },

    setFade(value: number): void {
      fade = value < 0 ? 0 : value > 1 ? 1 : value;
    },

    sync(): void {
      const count = buffer.count;
      if (count < 2 || fade <= 0) {
        mesh.visible = false;
        return;
      }
      mesh.visible = true;

      const points = buffer.positions;
      const tail = trailCfg.tailOpacity;
      const last = count - 1;

      for (let i = 0; i < count; i += 1) {
        const i3 = i * 3;
        const prev3 = (i > 0 ? i - 1 : 0) * 3;
        const next3 = (i < last ? i + 1 : last) * 3;
        // Static gradient along the ribbon: oldest point = tailOpacity, newest = 1.
        const pointAlpha = (tail + (1 - tail) * (i / last)) * fade;
        const px = points[i3]!;
        const py = points[i3 + 1]!;
        const pz = points[i3 + 2]!;
        const qx = points[prev3]!;
        const qy = points[prev3 + 1]!;
        const qz = points[prev3 + 2]!;
        const rx = points[next3]!;
        const ry = points[next3 + 1]!;
        const rz = points[next3 + 2]!;
        for (let s = 0; s < 2; s += 1) {
          const v = i * 2 + s;
          const v3 = v * 3;
          position[v3] = px;
          position[v3 + 1] = py;
          position[v3 + 2] = pz;
          prev[v3] = qx;
          prev[v3 + 1] = qy;
          prev[v3 + 2] = qz;
          next[v3] = rx;
          next[v3 + 1] = ry;
          next[v3 + 2] = rz;
          alpha[v] = pointAlpha;
        }
      }

      posAttr.needsUpdate = true;
      prevAttr.needsUpdate = true;
      nextAttr.needsUpdate = true;
      alphaAttr.needsUpdate = true;
      geometry.setDrawRange(0, (count - 1) * 6);
    },
  };
}
