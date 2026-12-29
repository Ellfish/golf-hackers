import * as THREE from 'three';
import { config, type ClubSwingConfig } from '../config';

/**
 * Club view (M5, PLAN §3 / §8 / §10 / §13) — the strike moment made visible.
 *
 * A chunky cartoon club built from faceted low-poly primitives, toon-shaded with
 * the shared gradient map (`fog: false`), in one root group whose ORIGIN IS THE
 * FACE CENTRE:
 *   - local XY is the face plane (width × height), the face normal points
 *     downrange (−Z at contact), the back of the head runs toward the camera
 *     (+Z) — from the behind-ball camera we see the BACK of the face;
 *   - +X is the toe (right) and −X the heel; the hosel sits on the lower-left
 *     corner of the head (PLAN §13) and the shaft stub rises up-left, fading out
 *     above `club.shaft.fadeStartPct` via a per-vertex alpha gradient (no
 *     post-processing, no custom shaders);
 *   - a raised, brighter back pad gives the two-tone "muscle" look on the side
 *     that faces the camera.
 *
 * Choreography (all numbers from `config.club` + `anim.clubSwingMs`, timeline in
 * `sampleClubSwing`, seconds since expiry):
 *   [0, swing]   sweep-in: the face centre travels on a straight 3D line from the
 *                entry pose below the screen (closer to the camera) to the
 *                marker's final position — EXACTLY (x·R, y·R, 0) in the aiming
 *                rig's camera-parallel frame, i.e. the marker's world point —
 *                easing in like a real downswing so it arrives at full speed.
 *                Entry rotation offsets (roll/yaw/pitch) decay to the square
 *                contact pose.
 *   [swing, …]   follow-through: a short decelerating carry up-left + away from
 *                the camera (downrange), rotating over; the whole club fades on
 *                a smoothstep alpha from 1 at contact to 0 over `club.fadeMs`,
 *                then hides. The IMPACT state advances the sweep up to contact;
 *                FLIGHT / ROLL / RESULT keep calling `advance` for the
 *                follow-through + fade so it never lingers in the arc framing.
 *
 * `depthTest: false` + explicit render orders (all below the rings' 11) keep the
 * club legible in front of the turf/ball the way the rings and marker are — a
 * bottom-rim chunk drives the head below the ground line, and it must still
 * read. Every solid is convex and back-face culled, so draw order alone gives
 * correct self-occlusion.
 */

/** Whole-club pose sampled from the timeline. */
export interface ClubPose {
  /** Face-centre position in the camera-parallel target frame, metres: +x right, +y up, +z toward the camera. */
  x: number;
  y: number;
  z: number;
  /** Animation rotation offsets from the square contact pose, degrees. */
  rollDeg: number;
  yawDeg: number;
  pitchDeg: number;
  /** Whole-club opacity: 1 through the sweep, smoothstep 1 → 0 after contact. */
  alpha: number;
  /** True once the post-contact fade has finished (the club is gone). */
  finished: boolean;
}

export interface ClubView {
  /** Root group in world space; its origin is the face centre. Hidden while idle. */
  readonly root: THREE.Group;
  /**
   * Starts the sweep at t = 0 toward the marker's final position `(xRing, yRing)`
   * (ring-radius units, as held by the crosshair / marker). `origin` +
   * `orientation` are the aiming rig's world pose at sweep start (the ball
   * centre and the billboarded camera quaternion) — the club captures that
   * camera-parallel frame so the face centre's contact pose is the marker's
   * world point, and the target plane stays fixed while the camera later eases.
   */
  startSweep(origin: THREE.Vector3, orientation: THREE.Quaternion, xRing: number, yRing: number): void;
  /** Advances the timeline by `dt` seconds and re-poses the club (allocation-free; no-op when idle). */
  advance(dt: number): void;
  /** Cancels any sweep/follow-through and hides the club (READY / R abort). */
  reset(): void;
}

/** Face centre to the marker plane: ring radius in metres (`rings.radiusMultiple` × ball radius). */
function ringRadiusM(): number {
  return config.rings.radiusMultiple * config.scene.ball.radiusM;
}

/** Sweep-in duration, seconds (`anim.clubSwingMs`). */
export function clubSwingSeconds(): number {
  return Math.max(0, config.anim.clubSwingMs) / 1000;
}

/** Follow-through travel duration after contact, seconds (`club.follow.ms`). */
export function clubFollowSeconds(): number {
  return Math.max(0, config.club.follow.ms) / 1000;
}

/** Post-contact fade duration, seconds (`club.fadeMs`). */
export function clubFadeSeconds(): number {
  return Math.max(0, config.club.fadeMs) / 1000;
}

function clamp01(value: number): number {
  if (!(value > 0)) return 0; // also catches NaN
  if (value >= 1) return 1;
  return value;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep01(t: number): number {
  if (!(t > 0)) return 0;
  if (t >= 1) return 1;
  return t * t * (3 - 2 * t);
}

/** Sweep-in easing: accelerating, zero velocity at t = 0, peak velocity at contact (s = 1). */
function easeIn(t: number): number {
  return config.club.sweep.easing === 'inCubic' ? t * t * t : t * t;
}

/** Follow-through easing: decelerating from contact (t = 0) to rest (t = 1). */
function easeOut(t: number): number {
  const u = 1 - t;
  return config.club.follow.easing === 'outCubic' ? 1 - u * u * u : 1 - u * u;
}

/** A zeroed pose record for callers/tests that want to avoid per-frame allocation. */
export function createClubPose(): ClubPose {
  return { x: 0, y: 0, z: 0, rollDeg: 0, yawDeg: 0, pitchDeg: 0, alpha: 0, finished: false };
}

/**
 * Pure timeline: writes the club pose at `t` seconds since the sweep started,
 * for a sweep whose contact target is the marker position `(xRing, yRing)` in
 * ring-radius units. Allocation-free; `out` is mutated and returned.
 *
 * Guarantees:
 *   - t = 0: entry pose (entry offsets + `entryDepthM` toward the camera);
 *   - t = swing: EXACT contact pose `(xRing·R, yRing·R, 0)` with zero rotation
 *     offsets and alpha 1 — the face centre on the marker's final position;
 *   - t > swing: follow-through offset (ease-out over `follow.ms`) and smoothstep
 *     fade over `fadeMs`; `finished` flips at the end of the fade.
 */
export function sampleClubSwing(t: number, xRing: number, yRing: number, out: ClubPose): ClubPose {
  const sweep = config.club.sweep;
  const follow = config.club.follow;
  const radius = ringRadiusM();
  const swingSeconds = clubSwingSeconds();
  const followSeconds = clubFollowSeconds();
  const fadeSeconds = clubFadeSeconds();
  const contactX = xRing * radius;
  const contactY = yRing * radius;

  if (!(t > swingSeconds)) {
    // Sweep-in [0, swing]: entry → contact, accelerating.
    const u = swingSeconds > 0 ? clamp01(t / swingSeconds) : 1;
    if (u >= 1) {
      // Exact contact pose: bit-identical to the marker's target point (no lerp rounding)
      // with zero rotation offsets.
      out.x = contactX;
      out.y = contactY;
      out.z = 0;
      out.rollDeg = 0;
      out.yawDeg = 0;
      out.pitchDeg = 0;
    } else {
      const s = easeIn(u);
      out.x = lerp(sweep.entryXRingRadii * radius, contactX, s);
      out.y = lerp(sweep.entryYRingRadii * radius, contactY, s);
      out.z = lerp(sweep.entryDepthM, 0, s);
      out.rollDeg = lerp(sweep.entryRollDeg, 0, s);
      out.yawDeg = lerp(sweep.entryYawDeg, 0, s);
      out.pitchDeg = lerp(sweep.entryPitchDeg, 0, s);
    }
    out.alpha = 1;
    out.finished = false;
    return out;
  }

  // Follow-through + fade, both clocked from the contact instant.
  const after = t - swingSeconds;
  const e = followSeconds > 0 ? easeOut(clamp01(after / followSeconds)) : 1;
  out.x = contactX + follow.offsetXRingRadii * radius * e;
  out.y = contactY + follow.offsetYRingRadii * radius * e;
  out.z = -follow.awayM * e; // −z = away from the camera (downrange)
  out.rollDeg = follow.rollDeg * e;
  out.yawDeg = follow.yawDeg * e;
  out.pitchDeg = follow.pitchDeg * e;
  const fade = fadeSeconds > 0 ? clamp01(after / fadeSeconds) : 1;
  out.alpha = 1 - smoothstep01(fade);
  out.finished = fade >= 1;
  return out;
}

// ---------------------------------------------------------------------------
// Geometry (faceted low-poly primitives, toon-shaded with the shared gradient)
// ---------------------------------------------------------------------------

/** Radial segments of the faceted hosel / shaft cylinders. */
const HOSEL_RADIAL_SEGMENTS = 8;
const SHAFT_RADIAL_SEGMENTS = 8;
/** Height segments along the shaft stub: enough rings for a smooth vertex-alpha fade. */
const SHAFT_HEIGHT_SEGMENTS = 8;
/** How far the back pad sinks into the head body so no seam shows, metres. */
const PAD_SINK_M = 0.0006;
const DEG_TO_RAD = Math.PI / 180;
const UP = new THREE.Vector3(0, 1, 0);

/** Non-indexed + per-face normals: the chunky faceted look on the tee (MeshToonMaterial has no flatShading flag). */
function faceted(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  const flat = geometry.index !== null ? geometry.toNonIndexed() : geometry;
  flat.computeVertexNormals();
  return flat;
}

/**
 * Octagonal beveled slab for the face plane XY, spanning z ∈ [0, thicknessM]:
 * the FACE plane is the flat cap at z = 0 (origin x = y = 0 is the face centre)
 * and the back cap sits at z = thicknessM. The outline is symmetric top/bottom
 * except for fuller cut corners on the toe (+X) side, so the silhouette reads as
 * a club head rather than a rounded box.
 */
function createOctagonSlab(
  widthM: number,
  heightM: number,
  thicknessM: number,
  bevelM: number,
  chamferM: number,
): THREE.BufferGeometry {
  const hw = widthM / 2;
  const hh = heightM / 2;
  const c = Math.max(1e-4, Math.min(chamferM, hw * 0.45, hh * 0.85));
  // Outline points, starting at the heel-top corner and running along the top line to the toe.
  const points: readonly (readonly [number, number])[] = [
    [-hw, hh - c], // heel side, top
    [-hw + c, hh], // heel-top chamfer
    [hw - c * 1.3, hh], // top line → toe-top corner
    [hw, hh - c * 1.3], // toe-top chamfer
    [hw, -hh + c * 1.25], // toe side
    [hw - c * 1.15, -hh], // toe-bottom chamfer
    [-hw + c, -hh], // sole
    [-hw, -hh + c], // heel-bottom chamfer
  ];
  const shape = new THREE.Shape();
  shape.moveTo(points[0]![0], points[0]![1]);
  for (let i = 1; i < points.length; i += 1) shape.lineTo(points[i]![0], points[i]![1]);
  shape.closePath();

  const bevel = Math.min(Math.max(0, bevelM), thicknessM * 0.4);
  const depth = Math.max(1e-4, thicknessM - 2 * bevel);
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth,
    steps: 1,
    bevelEnabled: bevel > 0,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 1,
    curveSegments: 1,
  });
  // ExtrudeGeometry spans z ∈ [−bevel, depth + bevel]; shift so the front cap (the face
  // plane) sits exactly at z = 0 and the back cap at z = thicknessM.
  geometry.translate(0, 0, bevel);
  return faceted(geometry);
}

/**
 * M8: baked vertex-colour AO in the head's concavities (PLAN §11 — baked vertex
 * colour only, never a screen-space pass). Darkens the geometry subtly where
 * surfaces meet: the sole edge and the back cap where the raised pad sinks into
 * the body, so the pad reads as standing proud and the sole grounds the head.
 * `club.head.aoStrength` scales it (0 = off). Writes a `color` attribute.
 */
function bakeHeadAo(geometry: THREE.BufferGeometry, head: ClubSwingConfig['head']): void {
  const strength = THREE.MathUtils.clamp(head.aoStrength, 0, 1);
  const positions = geometry.getAttribute('position');
  const count = positions.count;
  const colors = new Float32Array(count * 3);
  const halfH = head.heightM / 2;
  const thickness = head.thicknessM;
  for (let i = 0; i < count; i += 1) {
    const y = positions.getY(i);
    const z = positions.getZ(i);
    // Sole mask: full at the bottom line, fading out over ~35% of the height.
    const sole = 1 - THREE.MathUtils.smoothstep(y, -halfH - 1e-4, -halfH + head.heightM * 0.35);
    // Pad-seam mask: full at the back cap, fading out over the back ~30% of the depth.
    const back = 1 - THREE.MathUtils.smoothstep(z, thickness * 0.7, thickness + 1e-4);
    const mask = Math.max(sole * 0.8, back * 0.6);
    const factor = 1 - strength * 0.28 * mask;
    colors[i * 3] = factor;
    colors[i * 3 + 1] = factor;
    colors[i * 3 + 2] = factor;
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}

/** Builds the club model and returns its handle. `gradientMap` is the shared toon ramp. */
export function createClubView(gradientMap: THREE.Texture): ClubView {
  const cfg = config.club;
  const head = cfg.head;

  const root = new THREE.Group();
  root.name = 'club';
  root.visible = false;

  /** Shared club material recipe: toon-shaded, unfogged, alpha-blendable, always drawn over stage geometry. */
  const clubMaterial = (params: THREE.MeshToonMaterialParameters): THREE.MeshToonMaterial =>
    new THREE.MeshToonMaterial({
      gradientMap,
      transparent: true,
      opacity: 1,
      depthTest: false, // like the rings/marker: reads in front of the turf and ball
      depthWrite: false,
      fog: false,
      ...params,
    });

  const materials: THREE.MeshToonMaterial[] = [];

  // --- Head body: octagonal beveled slab, face plane at z = 0, origin = face centre ---
  const headMaterial = clubMaterial({ color: head.color, vertexColors: true });
  materials.push(headMaterial);
  const headGeometry = createOctagonSlab(head.widthM, head.heightM, head.thicknessM, head.bevelM, head.heightM * (head.chamferPct / 100));
  bakeHeadAo(headGeometry, head);
  const headBody = new THREE.Mesh(headGeometry, headMaterial);
  headBody.name = 'club-head';
  headBody.renderOrder = 7;
  root.add(headBody);

  // --- Raised back pad: the brighter "muscle" on the camera-facing side of the head ---
  const padWidth = head.widthM * (head.backWidthPct / 100);
  const padHeight = head.heightM * (head.backHeightPct / 100);
  const padBevel = Math.min(head.bevelM * 0.8, head.backDepthM * 0.35);
  const backMaterial = clubMaterial({ color: head.backColor });
  materials.push(backMaterial);
  const backPad = new THREE.Mesh(
    createOctagonSlab(padWidth, padHeight, head.backDepthM, padBevel, padHeight * (head.chamferPct / 100) * 0.8),
    backMaterial,
  );
  backPad.name = 'club-back-pad';
  backPad.position.set(0, head.heightM * 0.04, head.thicknessM - PAD_SINK_M);
  backPad.renderOrder = 8;
  root.add(backPad);

  // --- Shaft axis: leans up-left toward the golfer's hands and slightly toward the camera ---
  const leanLeft = cfg.shaft.leanLeftDeg * DEG_TO_RAD;
  const leanForward = cfg.shaft.leanForwardDeg * DEG_TO_RAD;
  const shaftDir = new THREE.Vector3(
    -Math.sin(leanLeft),
    Math.cos(leanLeft) * Math.cos(leanForward),
    Math.cos(leanLeft) * Math.sin(leanForward),
  ).normalize();
  const axisQuat = new THREE.Quaternion().setFromUnitVectors(UP, shaftDir);

  // Hosel: short tapered faceted cylinder anchored inside the heel-bottom corner of the head.
  const hw = head.widthM / 2;
  const hh = head.heightM / 2;
  const hoselAnchor = new THREE.Vector3(
    -hw + cfg.hosel.radiusM * 0.55,
    -hh + head.heightM * 0.36,
    head.thicknessM * 0.5,
  );
  const hoselGeometry = new THREE.CylinderGeometry(
    cfg.hosel.radiusM * 0.82,
    cfg.hosel.radiusM,
    cfg.hosel.lengthM,
    HOSEL_RADIAL_SEGMENTS,
    1,
    false,
  );
  hoselGeometry.translate(0, cfg.hosel.lengthM / 2, 0); // base at local y = 0, extends along +Y
  const hoselMaterial = clubMaterial({ color: cfg.hosel.color });
  materials.push(hoselMaterial);
  const hosel = new THREE.Mesh(faceted(hoselGeometry), hoselMaterial);
  hosel.name = 'club-hosel';
  hosel.position.copy(hoselAnchor);
  hosel.quaternion.copy(axisQuat);
  hosel.renderOrder = 8;
  root.add(hosel);

  // Shaft stub: faceted open cylinder with a per-vertex alpha gradient (opaque to fadeStartPct, then → 0 at the tip).
  const shaftLength = Math.max(1e-3, cfg.shaft.lengthM);
  const shaftGeometry = new THREE.CylinderGeometry(
    cfg.shaft.radiusM * 0.92,
    cfg.shaft.radiusM,
    shaftLength,
    SHAFT_RADIAL_SEGMENTS,
    SHAFT_HEIGHT_SEGMENTS,
    true,
  );
  shaftGeometry.translate(0, shaftLength / 2, 0);
  const shaftPositions = shaftGeometry.getAttribute('position');
  const shaftColors = new Float32Array(shaftPositions.count * 4);
  const fadeStart = clamp01(cfg.shaft.fadeStartPct / 100);
  const fadeSpan = 1 - fadeStart;
  for (let i = 0; i < shaftPositions.count; i += 1) {
    const along = clamp01(shaftPositions.getY(i) / shaftLength);
    const alpha = along <= fadeStart || fadeSpan <= 0 ? 1 : 1 - smoothstep01((along - fadeStart) / fadeSpan);
    shaftColors[i * 4] = 1;
    shaftColors[i * 4 + 1] = 1;
    shaftColors[i * 4 + 2] = 1;
    shaftColors[i * 4 + 3] = alpha;
  }
  shaftGeometry.setAttribute('color', new THREE.BufferAttribute(shaftColors, 4));
  const shaftMaterial = clubMaterial({ color: cfg.shaft.color, vertexColors: true });
  materials.push(shaftMaterial);
  const shaft = new THREE.Mesh(shaftGeometry, shaftMaterial);
  shaft.name = 'club-shaft';
  shaft.position.copy(hoselAnchor).addScaledVector(shaftDir, cfg.hosel.lengthM);
  shaft.quaternion.copy(axisQuat);
  shaft.renderOrder = 9;
  root.add(shaft);

  // --- Sweep state (allocated once; the hot path only writes these) -------------------
  const origin = new THREE.Vector3();
  const basisX = new THREE.Vector3();
  const basisY = new THREE.Vector3();
  const basisZ = new THREE.Vector3();
  const baseQuat = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, head.tiltDeg * DEG_TO_RAD, 'XYZ'));
  const animEuler = new THREE.Euler(0, 0, 0, 'XYZ');
  const animQuat = new THREE.Quaternion();
  const pose = createClubPose();

  let active = false;
  /** Timeline seconds since the sweep started. */
  let elapsed = 0;
  let targetX = 0;
  let targetY = 0;

  /** Poses the root from the captured basis + the sampled timeline pose. */
  const applyPose = (): void => {
    sampleClubSwing(elapsed, targetX, targetY, pose);
    root.position.copy(origin);
    if (pose.x !== 0) root.position.addScaledVector(basisX, pose.x);
    if (pose.y !== 0) root.position.addScaledVector(basisY, pose.y);
    if (pose.z !== 0) root.position.addScaledVector(basisZ, pose.z);
    animEuler.set(pose.pitchDeg * DEG_TO_RAD, pose.yawDeg * DEG_TO_RAD, pose.rollDeg * DEG_TO_RAD, 'XYZ');
    animQuat.setFromEuler(animEuler);
    root.quaternion.copy(baseQuat).multiply(animQuat);
    for (let i = 0; i < materials.length; i += 1) materials[i]!.opacity = pose.alpha;
  };

  return {
    root,

    startSweep(rigOrigin: THREE.Vector3, orientation: THREE.Quaternion, xRing: number, yRing: number): void {
      // Capture the camera-parallel target frame at sweep start: rig local +X right, +Y up, +Z toward the camera.
      origin.copy(rigOrigin);
      basisX.set(1, 0, 0).applyQuaternion(orientation);
      basisY.set(0, 1, 0).applyQuaternion(orientation);
      basisZ.set(0, 0, 1).applyQuaternion(orientation);
      targetX = xRing;
      targetY = yRing;
      elapsed = 0;
      active = true;
      root.visible = true;
      applyPose();
    },

    advance(dt: number): void {
      if (!active) return;
      if (dt > 0) elapsed += dt;
      applyPose();
      if (pose.finished) {
        active = false;
        root.visible = false;
      }
    },

    reset(): void {
      active = false;
      elapsed = 0;
      root.visible = false;
    },
  };
}
