import * as THREE from 'three';
import { config } from '../config';
import type { TrailBuffer } from '../systems/trail';

/**
 * Trail view (M4, PLAN.md §8; M8 glow lift) — renders the pooled `TrailBuffer`
 * as one screen-space ribbon (a single triangle-list mesh, one draw call).
 *
 * WebGL ignores `LineBasicMaterial.linewidth` on Windows/ANGLE (every line is
 * 1 px), which would make the trail a hairline at the tee framing. Instead the
 * ribbon is expanded in the vertex shader: every trail point becomes FOUR
 * vertices (M8: an inner core pair + an outer glow-skirt pair); the shader
 * projects the point and its neighbours to NDC, takes the tangent in pixel
 * space, and offsets each vertex perpendicular to it — the core pair by
 * ±`anim.trail.widthPx` / 2, the skirt pair by ±`widthPx` (one extra core-half
 * of soft glow outside the core). Width is therefore constant in CSS pixels at
 * any distance, zoom, or viewport aspect, and the M6 moving camera needs no
 * special casing.
 *
 * Fragment profile (M8): the core feathers to 0 over the outer
 * `anim.trail.edgeSoftness` fraction of its half-width (a soft edge instead of
 * the M4 hard ribbon edge), and the glow skirt outside it is a smooth falloff
 * whose opacity is `anim.trail.glowStrength` × the segment's own brightness —
 * so the newest (hottest) segment blooms hardest and the tail stays dim.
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
  /** Re-uploads the ribbon from the trail buffer (safe to call every frame).
   *  M9.4: when the live ball position is given, the ribbon extends to it as a
   *  per-frame VIRTUAL HEAD — smooth attachment at render rate instead of the
   *  15 Hz buffer-sample snap (the head-flicker fix). */
  sync(headX?: number, headY?: number, headZ?: number): void;
}

/**
 * Band encoding in the `aSide` attribute: |aSide| ≤ 1 is the core (−1 / +1 at its
 * half-width edges); the skirt lives at |aSide| = 2 (one core-half further out).
 * The fragment shader derives its band position from this.
 */
const CORE_SIDE = 1;
const SKIRT_SIDE = 2;

const VERTEX_SHADER = /* glsl */ `
  uniform vec2 uViewport;
  uniform float uWidthPx;

  attribute vec3 aPrev;
  attribute vec3 aNext;
  attribute float aSide;
  attribute float aAlpha;

  varying float vAlpha;
  varying float vSide;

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

    // |aSide| 1 = core half-width; 2 = one core-half further out (the glow skirt).
    vec2 offsetPx = normal * (aSide * uWidthPx * 0.5);
    clip.xy += (offsetPx / halfRes) * clip.w;

    gl_Position = clip;
    vAlpha = aAlpha;
    vSide = aSide;
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uColor;
  uniform vec3 uInkColor;
  uniform float uEdgeSoftness;
  uniform float uGlowStrength;
  uniform float uInkStrength;

  varying float vAlpha;
  varying float vSide;

  void main() {
    if (vAlpha <= 0.002) discard;

    float t = abs(vSide);
    vec3 col = uColor;
    float alpha;
    if (t <= 1.0) {
      // Core: solid at the centre line, feathering to 0 at the edge over the
      // outer uEdgeSoftness fraction of the half-width.
      float soft = clamp(uEdgeSoftness, 0.0, 1.0);
      alpha = 1.0 - smoothstep(1.0 - soft, 1.0, t);
      // M9 ink edge: the outer rim of the core tints toward the ink colour —
      // a subtle darker edge that keeps the white ribbon legible on the M9 sky
      // (the ribbon was designed for the black void).
      col = mix(uColor, uInkColor, uInkStrength * smoothstep(max(0.0, 1.0 - soft - 0.12), 1.0, t));
    } else {
      // Glow skirt outside the core: smooth quadratic falloff, scaled by the
      // segment's own brightness so the newest segment blooms hardest.
      float skirt = 1.0 - clamp(t - 1.0, 0.0, 1.0);
      alpha = uGlowStrength * skirt * skirt * vAlpha;
    }
    alpha *= vAlpha;
    if (alpha <= 0.002) discard;
    gl_FragColor = vec4(col, alpha);
    #include <colorspace_fragment>
  }
`;

export function createTrailView(buffer: TrailBuffer): TrailView {
  const maxPoints = buffer.capacity;
  const vertsPerPoint = 4;
  // M9.4: one extra point of capacity for the live-ball virtual head.
  const pointCapacity = maxPoints + 1;
  const maxVertices = pointCapacity * vertsPerPoint;
  const trailCfg = config.anim.trail;

  // --- Geometry: 4 vertices per trail point, indexed as one triangle list ----
  // Per point: [core-left(-1), core-right(+1), skirt-left(-2), skirt-right(+2)].
  const geometry = new THREE.BufferGeometry();
  const position = new Float32Array(maxVertices * 3);
  const prev = new Float32Array(maxVertices * 3);
  const next = new Float32Array(maxVertices * 3);
  const side = new Float32Array(maxVertices);
  const alpha = new Float32Array(maxVertices);

  for (let i = 0; i < pointCapacity; i += 1) {
    const v = i * vertsPerPoint;
    side[v] = -CORE_SIDE;
    side[v + 1] = CORE_SIDE;
    side[v + 2] = -SKIRT_SIDE;
    side[v + 3] = SKIRT_SIDE;
  }

  // Three quads per ribbon segment (point i → point i + 1): the core band plus
  // a glow skirt on each side of it.
  const indexCount = Math.max(0, pointCapacity - 1) * 18;
  const IndexArray = maxVertices > 65535 ? Uint32Array : Uint16Array;
  const indices = new IndexArray(indexCount);
  {
    let base = 0;
    for (let i = 0; i < pointCapacity - 1; i += 1) {
      const a = i * vertsPerPoint;
      const b = a + vertsPerPoint;
      // Quad writer: (l0, r0, l1, r1) → two triangles.
      const quad = (l0: number, r0: number, l1: number, r1: number): void => {
        indices[base] = l0;
        indices[base + 1] = r0;
        indices[base + 2] = l1;
        indices[base + 3] = r0;
        indices[base + 4] = r1;
        indices[base + 5] = l1;
        base += 6;
      };
      quad(a, a + 1, b, b + 1); // core band
      quad(a + 2, a, b + 2, b); // left skirt (core-left → skirt-left)
      quad(a + 1, a + 3, b + 1, b + 3); // right skirt (core-right → skirt-right)
    }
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
    uInkColor: { value: new THREE.Color(trailCfg.inkColor) },
    uEdgeSoftness: { value: THREE.MathUtils.clamp(trailCfg.edgeSoftness, 0, 1) },
    uGlowStrength: { value: THREE.MathUtils.clamp(trailCfg.glowStrength, 0, 1) },
    uInkStrength: { value: THREE.MathUtils.clamp(trailCfg.inkStrength, 0, 1) },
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
  mesh.renderOrder = 4; // above the opaque stage (0) + AO/shadow (1-2), below the aim rig (11+)
  mesh.visible = false;

  // M9.5: scratch for the view-side decimation pass (allocation-free hot loop).
  const keptScratch = new Int32Array(pointCapacity);

  let fade = 1;

  return {
    mesh,

    setViewport(widthPx: number, heightPx: number): void {
      uniforms.uViewport.value.set(Math.max(1, widthPx), Math.max(1, heightPx));
    },

    setFade(value: number): void {
      fade = value < 0 ? 0 : value > 1 ? 1 : value;
    },

    sync(headX?: number, headY?: number, headZ?: number): void {
      const count = buffer.count;
      // M9.4 (user review): the optional virtual head extends the ribbon to the
      // LIVE ball position each frame — a smooth render-rate attachment instead
      // of the 15 Hz sample lag/snap that flickered just behind the ball.
      const hasHead = headX !== undefined && headY !== undefined && headZ !== undefined;
      if (count < 1 || fade <= 0) {
        mesh.visible = false;
        return;
      }
      mesh.visible = true;

      const points = buffer.positions;
      const tail = trailCfg.tailOpacity;

      // M9.5 (user review): view-side decimation. In late roll the 15 Hz samples land
      // centimetres apart; the cluster of near-coincident points right behind the ball
      // built sub-pixel segments whose miter joints re-shuffled on every push — the
      // flicker immediately behind the ball. Walk the buffer keeping only points at
      // least `minPointSpacingM` (world) from the previous KEPT point; the virtual
      // head is always written last and always attaches to the live ball.
      const minSpacing = Math.max(0, trailCfg.minPointSpacingM);
      const minSq = minSpacing * minSpacing;

      // First pass: which buffer points are kept (0 is always kept).
      // keptScratch[w] = buffer index of the w-th written point.
      const keptIdx = keptScratch;
      let keptCount = 1;
      keptIdx[0] = 0;
      for (let i = 1; i < count; i += 1) {
        const k = keptIdx[keptCount - 1]!;
        const dx = points[i * 3]! - points[k * 3]!;
        const dy = points[i * 3 + 1]! - points[k * 3 + 1]!;
        const dz = points[i * 3 + 2]! - points[k * 3 + 2]!;
        if (minSq <= 0 || dx * dx + dy * dy + dz * dz >= minSq) keptIdx[keptCount++] = i;
      }
      // Second pass: write the kept points (+ the virtual head) into the vertex arrays.
      // The virtual head is appended whenever it is at least minSpacing from the last
      // kept buffer point OR it is the only thing giving the ribbon its length; when it
      // is closer than minSpacing it REPLACES nothing — it still extends smoothly from
      // the last kept point (that smooth 0→minSpacing growth is exactly the fix).
      const keptCountFinal = keptCount;
      const hasHeadNow = hasHead;
      const total = keptCountFinal >= 1 && hasHeadNow ? keptCountFinal + 1 : keptCountFinal;
      if (total < 2) {
        mesh.visible = false;
        return;
      }
      mesh.visible = true;
      const denom = Math.max(1, total - 1);

      for (let w = 0; w < total; w += 1) {
        const virtual = w === keptCount; // the live-ball head point (only when hasHead)
        const bi = virtual ? keptIdx[keptCount - 1]! : keptIdx[w]!;
        const i3 = bi * 3;
        // prev: the previous WRITTEN point's buffer index; self at the first.
        const prevB = w > 0 ? (virtual ? keptIdx[keptCount - 1]! : keptIdx[w - 1]!) : bi;
        const prev3 = prevB * 3;
        // next: the next written point. The last kept buffer point flows into the live
        // head (a smooth tangent); the head's next is ITSELF (M9.6 fix — it used to point
        // back at the last kept buffer point, giving the head a zero tangent and the
        // shader's vertical fallback normal: the last segment twisted and tapered to a
        // needle at the ball, pumping with the 15 Hz sample clock).
        const nextB = virtual ? bi : w + 1 < keptCount ? keptIdx[w + 1]! : hasHeadNow ? count : bi;
        const nextIsHead = !virtual && nextB === count;
        const nextIsSelf = virtual;
        const pointAlpha = (virtual ? 1 : tail + (1 - tail) * (w / denom)) * fade;
        const px = virtual ? headX! : points[i3]!;
        const py = virtual ? headY! : points[i3 + 1]!;
        const pz = virtual ? headZ! : points[i3 + 2]!;
        const qx = points[prev3]!;
        const qy = points[prev3 + 1]!;
        const qz = points[prev3 + 2]!;
        const rx = nextIsHead || nextIsSelf ? headX! : points[nextB * 3]!;
        const ry = nextIsHead || nextIsSelf ? headY! : points[nextB * 3 + 1]!;
        const rz = nextIsHead || nextIsSelf ? headZ! : points[nextB * 3 + 2]!;
        for (let s = 0; s < vertsPerPoint; s += 1) {
          const v = w * vertsPerPoint + s;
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
      geometry.setDrawRange(0, (total - 1) * 18);
    },
  };
}
