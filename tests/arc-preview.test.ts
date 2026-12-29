import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { config } from '../src/config.ts';
import { classifyOutcome, zoneFixtures } from '../src/systems/impact-model.ts';
import type { Rng } from '../src/systems/rng.ts';
import {
  createBallSim,
  flightApexPoint,
  flightDurationSeconds,
  flightLandingPoint,
  flightPositionAt,
  solveLaunch,
  teeCentreHeight,
  type LaunchParams,
} from '../src/systems/ballistics.ts';
import { computeArcFraming, type ArcFraming } from '../src/systems/arc-preview.ts';
import { createCameraRig } from '../src/systems/camera.ts';

/**
 * M4.5 interim arc-preview framing + camera rig tests.
 *
 * The expected values here are recomputed independently from the PLAN §6.3
 * closed-form formulas + `config` (and, for "inside the frustum", projected
 * through a real THREE.PerspectiveCamera aimed with the framing's own
 * az/el/fov at the tee position) — nothing is imported from arc-preview.ts
 * except `computeArcFraming` itself.
 */

const g = config.physics.gravity;
const DEG = Math.PI / 180;
const CAM_POS = config.camera.initial.pos;
const ARC = config.camera.arcPreview;
const ASPECT_DESKTOP = 1280 / 800;
const ASPECT_PORTRAIT = 390 / 844;
const NOISE_RNG: Rng = () => 0.5; // u = 0.5 ⇒ noise factors exactly 1
const NO_DRAW_RNG: Rng = () => {
  throw new Error('RNG must not be drawn for this shot');
};

function close(actual: number, expected: number, tol = 1e-9, msg?: string): void {
  assert.ok(
    Math.abs(actual - expected) <= tol * Math.max(1, Math.abs(expected)),
    msg ?? `expected ${actual} ≈ ${expected} (tol ${tol})`,
  );
}

/** INDEPENDENT closed-form flight time (PLAN §6.3 pinned solver). */
function closedFormTime(plan: LaunchParams): number {
  const vy0 = plan.vy;
  const clearance = config.scene.tee.heightM - config.scene.tee.seatDepthM;
  return (vy0 + Math.sqrt(vy0 * vy0 + 2 * g * clearance)) / g;
}

/** INDEPENDENT closed-form ball-centre position at time t. */
function closedFormAt(plan: LaunchParams, t: number): { x: number; y: number; z: number } {
  const dir = plan.startDirDeg * DEG;
  const ax = plan.lateralAccel * Math.cos(dir);
  const az = plan.lateralAccel * Math.sin(dir);
  const y0 = config.scene.tee.heightM - config.scene.tee.seatDepthM + config.scene.ball.radiusM;
  return {
    x: plan.vx * t + 0.5 * ax * t * t,
    y: y0 + plan.vy * t - 0.5 * g * t * t,
    z: plan.vz * t + 0.5 * az * t * t,
  };
}

/** Independent launch plan for a synthetic straight shot with the given carry / apex. */
function syntheticPlan(carryM: number, apexM: number, overrides: Partial<LaunchParams> = {}): LaunchParams {
  const vy = Math.sqrt(2 * g * apexM);
  const clearance = config.scene.tee.heightM - config.scene.tee.seatDepthM;
  const T = (vy + Math.sqrt(Math.max(0, vy * vy + 2 * g * clearance))) / g;
  const vh = carryM / T;
  return {
    region: 'highFace',
    hasFlight: true,
    rollClass: 'none',
    tableCarryM: carryM,
    tableApexM: apexM,
    carryNoise: 1,
    apexNoise: 1,
    carryM,
    apexM,
    startDirDeg: 0,
    curveSeverity: 0,
    lateralAccel: 0,
    launchAngleRad: Math.atan2(vy, vh),
    launchSpeed: Math.hypot(vh, vy),
    vx: 0,
    vy,
    vz: -vh,
    rollDecel: 0,
    ...overrides,
  };
}

/** Real THREE camera at the tee position, aimed with the framing's az/el + fov on the given aspect. */
function framedCamera(framing: ArcFraming, aspect: number): THREE.PerspectiveCamera {
  const az = framing.azimuthDeg * DEG;
  const el = framing.elevationDeg * DEG;
  const camera = new THREE.PerspectiveCamera(framing.fovDeg, aspect, config.camera.nearM, config.camera.farM);
  camera.position.set(CAM_POS[0], CAM_POS[1], CAM_POS[2]);
  // Aim point 100 m along the direction D = (cos el sin az, sin el, −cos el cos az).
  camera.lookAt(
    CAM_POS[0] + 100 * Math.cos(el) * Math.sin(az),
    CAM_POS[1] + 100 * Math.sin(el),
    CAM_POS[2] - 100 * Math.cos(el) * Math.cos(az),
  );
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();
  return camera;
}

/** Projects the INDEPENDENT closed-form point at time t through the real THREE camera → NDC. */
function ndcAt(plan: LaunchParams, t: number, camera: THREE.PerspectiveCamera): THREE.Vector3 {
  const p = closedFormAt(plan, t);
  return new THREE.Vector3(p.x, p.y, p.z).project(camera);
}

function isInFrame(ndc: THREE.Vector3, tol = 1e-9): boolean {
  return Math.abs(ndc.x) <= 1 + tol && Math.abs(ndc.y) <= 1 + tol && ndc.z > -1 && ndc.z < 1;
}

/** Largest |NDC| coordinate over a dense sweep of the exact trajectory t ∈ [tFrom, T]. */
function denseSweepExtent(plan: LaunchParams, camera: THREE.PerspectiveCamera, tFrom: number, steps = 400) {
  const T = closedFormTime(plan);
  let maxAbsX = 0;
  let maxAbsY = 0;
  let allInside = true;
  let firstOutsideT = -1;
  for (let i = 0; i <= steps; i += 1) {
    const t = tFrom + ((T - tFrom) * i) / steps;
    const ndc = ndcAt(plan, t, camera);
    maxAbsX = Math.max(maxAbsX, Math.abs(ndc.x));
    maxAbsY = Math.max(maxAbsY, Math.abs(ndc.y));
    if (!isInFrame(ndc)) {
      allInside = false;
      if (firstOutsideT < 0) firstOutsideT = t;
    }
  }
  return { maxAbsX, maxAbsY, allInside, firstOutsideT };
}

function withArcConfig<T>(patch: Partial<typeof ARC>, run: () => T): T {
  const saved: Partial<typeof ARC> = {};
  for (const key of Object.keys(patch) as (keyof typeof ARC)[]) {
    (saved as Record<string, unknown>)[key] = ARC[key];
    (ARC as Record<string, unknown>)[key] = patch[key];
  }
  try {
    return run();
  } finally {
    for (const key of Object.keys(saved) as (keyof typeof ARC)[]) {
      (ARC as Record<string, unknown>)[key] = saved[key];
    }
  }
}

/** The launch plan of every flying ?zone= fixture (noise neutralised to u = 0.5). */
function fixturePlans(): { name: string; plan: LaunchParams }[] {
  const plans: { name: string; plan: LaunchParams }[] = [];
  for (const fixture of zoneFixtures) {
    if (fixture.region === 'miss') continue;
    plans.push({
      name: fixture.name,
      plan: solveLaunch(classifyOutcome(fixture.x, fixture.y), fixture.x, fixture.y, NOISE_RNG),
    });
  }
  return plans;
}

// ---------------------------------------------------------------------------
// Closed-form flight helpers (ballistics.ts)
// ---------------------------------------------------------------------------

test('closed-form helpers match the pinned carry/apex and the fixed-substep simulation', () => {
  const clearance = config.scene.tee.heightM - config.scene.tee.seatDepthM;
  for (const { name, plan } of fixturePlans()) {
    const T = flightDurationSeconds(plan);
    const landing = flightLandingPoint(plan);
    const apex = flightApexPoint(plan);

    close(T, closedFormTime(plan), 1e-12, `${name}: flight time`);
    landing.t;
    close(landing.t, T, 1e-12);
    close(landing.y, config.scene.ball.radiusM, 1e-9, `${name}: landing at ground + radius`);
    close(Math.hypot(landing.x, landing.z), plan.carryM, 1e-9, `${name}: touchdown distance = pinned carry`);
    close(apex.t, plan.vy / g, 1e-12);
    close(apex.y - config.scene.ball.radiusM, plan.apexM + clearance, 1e-9, `${name}: apex above ground`);
    assert.ok(apex.t > 0 && apex.t < T, `${name}: apex lies inside the flight`);

    // Position at any t is the exact closed-form (no drift from the independent formula).
    for (const t of [0, 0.1, apex.t, T * 0.75, T]) {
      const p = flightPositionAt(plan, t, { t: 0, x: 0, y: 0, z: 0 });
      const e = closedFormAt(plan, t);
      close(p.t, t);
      close(p.x, e.x, 1e-12);
      close(p.y, e.y, 1e-12);
      close(p.z, e.z, 1e-12);
    }

    // The fixed-substep simulation lands exactly on the closed-form landing point and latches the closed-form apex.
    const sim = createBallSim();
    sim.launch(plan);
    let landedX = NaN;
    let landedZ = NaN;
    let guard = 0;
    while ((sim.phase === 'flight' || sim.phase === 'roll') && guard < 20000) {
      sim.step(1 / 120); // exactly one fixed substep per call
      guard += 1;
      if (Number.isNaN(landedX) && sim.landed) {
        landedX = sim.x;
        landedZ = sim.z;
      }
    }
    close(landedX, landing.x, 1e-9, `${name}: sim landing x`);
    close(landedZ, landing.z, 1e-9, `${name}: sim landing z`);
    close(sim.apexM, apex.y - config.scene.ball.radiusM, 1e-6, `${name}: sim latched apex`);
  }

  // MISS never flies: zero duration, helpers stay on the tee.
  const miss = solveLaunch(classifyOutcome(0, 0.96), 0, 0.96, NO_DRAW_RNG);
  assert.equal(flightDurationSeconds(miss), 0);
  const missLanding = flightLandingPoint(miss);
  close(missLanding.y, teeCentreHeight(), 1e-12);
  close(Math.hypot(missLanding.x, missLanding.z), 0, 1e-12);
});

// ---------------------------------------------------------------------------
// Arc framing — fit
// ---------------------------------------------------------------------------

test('framing fits the exact flight arc in a real THREE frustum for every fixture (desktop + portrait)', () => {
  for (const aspect of [ASPECT_DESKTOP, ASPECT_PORTRAIT, 4 / 3]) {
    for (const { name, plan } of fixturePlans()) {
      const framing = computeArcFraming(plan, CAM_POS, aspect);
      assert.notEqual(framing, null, `${name}: flying shot has a framing`);
      const f = framing!;
      const label = `${name} @ aspect ${aspect.toFixed(3)}`;

      // FOV stays inside the configured range; the sample envelope is not cropped for any real fixture.
      assert.ok(f.fovDeg >= ARC.fovMinDeg - 1e-12 && f.fovDeg <= ARC.fovMaxDeg + 1e-12, `${label}: fov ${f.fovDeg} in range`);
      assert.equal(f.clamped, false, `${label}: full arc fits at the default fovMax`);
      assert.equal(f.framedCount, f.sampleCount, `${label}: every bound sample is framed`);
      assert.equal(f.sampleCount, ARC.sampleCount + 1, `${label}: sampleCount uniform samples + the exact apex`);

      const camera = framedCamera(f, aspect);

      // Dense sweep of the exact trajectory from skipFirstSeconds to the landing time → all in NDC [-1, 1].
      const T = closedFormTime(plan);
      const skip = ARC.skipFirstSeconds < T ? ARC.skipFirstSeconds : 0;
      const sweep = denseSweepExtent(plan, camera, skip, 600);
      assert.equal(sweep.allInside, true, `${label}: dense sweep inside frustum (first outside at t=${sweep.firstOutsideT})`);
      assert.ok(sweep.maxAbsX <= 1 + 1e-9 && sweep.maxAbsY <= 1 + 1e-9, `${label}: max |NDC| ≤ 1`);

      // The exact apex and landing points are framed; the launch point (t = 0, below the skip window) is not.
      const apexNdc = ndcAt(plan, plan.vy / g, camera);
      const landNdc = ndcAt(plan, T, camera);
      const launchNdc = ndcAt(plan, 0, camera);
      assert.ok(isInFrame(apexNdc), `${label}: apex framed`);
      assert.ok(isInFrame(landNdc), `${label}: landing framed`);
      assert.equal(isInFrame(launchNdc), false, `${label}: launch moment (t=0) excluded by skipFirstSeconds`);

      // When the FOV is not pinned at fovMinDeg the arc genuinely fills the frame: the dense envelope
      // lands within the configured headroom (~1/(1 + marginPct/100) ≈ 0.89) rather than floating tiny.
      if (f.fovDeg > ARC.fovMinDeg + 1e-6) {
        const fill = Math.max(sweep.maxAbsX, sweep.maxAbsY);
        const expectedFill = 1 / (1 + ARC.marginPct / 100);
        assert.ok(fill >= 0.85 && fill <= expectedFill + 0.02, `${label}: frame fill ${fill.toFixed(3)} ≈ ${expectedFill.toFixed(3)}`);
      }
    }
  }
});

test('target framing matches an independent recomputation of fov + aim (desktop + portrait)', () => {
  // Independent version of the same spec, for a few plans where the FOV binds (hook / slice / high-face).
  const cases: [string, number, number][] = [
    ['hook', -0.75, 0],
    ['slice', 0.75, 0],
    ['highface', 0, -0.4],
    ['slice worst', 0.87, 0],
    ['hook worst', -0.99, 0],
  ];
  const uniform = ARC.sampleCount;
  const skipFirst = ARC.skipFirstSeconds;
  const margin = 1 + ARC.marginPct / 100;

  for (const aspect of [ASPECT_DESKTOP, ASPECT_PORTRAIT]) {
    for (const [name, x, y] of cases) {
      const plan = solveLaunch(classifyOutcome(x, y), x, y, NOISE_RNG);
      const framing = computeArcFraming(plan, CAM_POS, aspect)!;
      const T = closedFormTime(plan);
      const tStart = skipFirst > 0 && skipFirst < T ? skipFirst : 0;

      // 1. Sample times + angular offsets about the camera (independent of arc-preview.ts).
      const apexT = plan.vy / g;
      const times: number[] = [];
      for (let i = 0; i < uniform; i += 1) times.push(tStart + ((T - tStart) * i) / (uniform - 1));
      times.push(apexT); // exact apex
      const samples = times.map((t) => {
        const p = closedFormAt(plan, t);
        const dx = p.x - CAM_POS[0];
        const dy = p.y - CAM_POS[1];
        const dz = p.z - CAM_POS[2];
        return { t, x: p.x, y: p.y, z: p.z, az: Math.atan2(dx, -dz), el: Math.atan2(dy, Math.hypot(dx, dz)) };
      });

      // 2. Project every sample into the roll-free basis at a candidate aim (az, el):
      //    r/f, u/f = dot(d, R)/dot(d, D), dot(d, U)/dot(d, D).
      const projectAt = (az: number, el: number) => {
        const D = [Math.cos(el) * Math.sin(az), Math.sin(el), -Math.cos(el) * Math.cos(az)];
        const R = [Math.cos(az), 0, Math.sin(az)];
        const U = [-Math.sin(el) * Math.sin(az), Math.cos(el), Math.sin(el) * Math.cos(az)];
        return samples.map((a) => {
          const d = [a.x - CAM_POS[0], a.y - CAM_POS[1], a.z - CAM_POS[2]];
          const f = d[0]! * D[0]! + d[1]! * D[1]! + d[2]! * D[2]!;
          const r = d[0]! * R[0]! + d[1]! * R[1]! + d[2]! * R[2]!;
          const u = d[0]! * U[0]! + d[1]! * U[1]! + d[2]! * U[2]!;
          assert.ok(f > 0, `${name}: sample in front of the camera`);
          return { t: a.t, r: r / f, u: u / f };
        });
      };
      const angularCentre = (set: typeof samples) => ({
        az: (Math.min(...set.map((a) => a.az)) + Math.max(...set.map((a) => a.az))) / 2,
        el: (Math.min(...set.map((a) => a.el)) + Math.max(...set.map((a) => a.el))) / 2,
      });

      // 3. Guide-step at the full angular bbox centre: required vertical FOV with margin + aspect check.
      const full = angularCentre(samples);
      const fullProj = projectAt(full.az, full.el);
      const halfV = Math.max(...fullProj.map((p) => Math.abs(p.u)));
      const halfH = Math.max(...fullProj.map((p) => Math.abs(p.r)));
      const needed = (2 * Math.atan(Math.max(halfV, halfH / aspect) * margin) * 180) / Math.PI;

      // 4. Clamp. If the full arc needs more than fovMaxDeg, the aim is re-centred on apex + descent +
      //    landing (samples with t ≥ apex time) at fovMaxDeg and the earliest climb is cropped.
      let centre = full;
      let expectedFov = Math.max(ARC.fovMinDeg, needed);
      let expectedClamped = false;
      if (needed > ARC.fovMaxDeg) {
        centre = angularCentre(samples.filter((s) => s.t >= apexT));
        expectedFov = ARC.fovMaxDeg;
        expectedClamped = true;
      }
      const tanV = Math.tan((expectedFov * DEG) / 2);
      const tanH = tanV * aspect;
      const expectedFramed = projectAt(centre.az, centre.el).filter(
        (p) => Math.abs(p.u) <= tanV && Math.abs(p.r) <= tanH,
      ).length;

      const label = `${name} @ ${aspect.toFixed(3)}`;
      close(framing.fovDeg, expectedFov, 1e-9, `${label}: fov`);
      close(framing.azimuthDeg, (centre.az * 180) / Math.PI, 1e-9, `${label}: azimuth`);
      close(framing.elevationDeg, (centre.el * 180) / Math.PI, 1e-9, `${label}: elevation`);
      assert.equal(framing.clamped, expectedClamped, `${label}: clamp flag`);
      assert.equal(framing.framedCount, expectedFramed, `${label}: framed count`);
      if (!expectedClamped) assert.equal(framing.framedCount, framing.sampleCount, `${label}: full arc framed`);
    }
  }
});

test('portrait aspect binds horizontally: a curving shot gets a wider lens on a tall viewport', () => {
  // A deep slice (x = 0.80 → severity ≈ 0.77, ~3.6 m/s² lateral accel under the M4.5 4.0 curve scale): its
  // azimuth span needs a larger vertical FOV on a 390×844 portrait viewport than on 1280×800 landscape,
  // while still fitting under fovMaxDeg (higher severities clamp on portrait — see the post-boost test below).
  const plan = solveLaunch(classifyOutcome(0.8, 0), 0.8, 0, NOISE_RNG);
  const landscape = computeArcFraming(plan, CAM_POS, ASPECT_DESKTOP)!;
  const portrait = computeArcFraming(plan, CAM_POS, ASPECT_PORTRAIT)!;
  assert.equal(portrait.clamped, false, 'this plan fits on portrait without hitting fovMaxDeg');

  assert.ok(landscape.fovDeg > ARC.fovMinDeg + 5, 'landscape FOV is driven by the arc, not fovMinDeg');
  assert.ok(portrait.fovDeg > landscape.fovDeg + 1, `portrait fov ${portrait.fovDeg} > landscape fov ${landscape.fovDeg}`);
  assert.ok(portrait.fovDeg <= ARC.fovMaxDeg, 'portrait FOV stays within fovMaxDeg');
  close(portrait.azimuthDeg, landscape.azimuthDeg, 1e-12, 'aim azimuth does not depend on the aspect');
  close(portrait.elevationDeg, landscape.elevationDeg, 1e-12, 'aim elevation does not depend on the aspect');

  // Portrait: the slice arc fits horizontally AND the horizontal span is what saturates the frame
  // (|NDC x| reaches the ~1/(1 + margin) headroom), unlike on landscape where the vertical span binds.
  const portraitCam = framedCamera(portrait, ASPECT_PORTRAIT);
  const sweep = denseSweepExtent(plan, portraitCam, ARC.skipFirstSeconds, 600);
  assert.equal(sweep.allInside, true, 'portrait slice arc fits horizontally');
  const expectedFill = 1 / (1 + ARC.marginPct / 100);
  assert.ok(
    sweep.maxAbsX >= 0.85 && sweep.maxAbsX <= expectedFill + 0.02,
    `portrait horizontal fill ${sweep.maxAbsX.toFixed(3)} ≈ ${expectedFill.toFixed(3)}`,
  );
  assert.ok(sweep.maxAbsX > sweep.maxAbsY + 0.05, `horizontal span binds on portrait (x ${sweep.maxAbsX.toFixed(3)} > y ${sweep.maxAbsY.toFixed(3)})`);

  const landscapeCam = framedCamera(landscape, ASPECT_DESKTOP);
  const landscapeSweep = denseSweepExtent(plan, landscapeCam, ARC.skipFirstSeconds, 600);
  assert.ok(landscapeSweep.maxAbsY > landscapeSweep.maxAbsX + 0.05, 'vertical span binds on landscape');

  // Ignoring the aspect (portrait viewport with the landscape FOV) would consume most of the horizontal
  // headroom: the slice would sit at |NDC x| ≈ 0.95 instead of ≈ 0.89, i.e. right at the frame edge.
  const narrow = framedCamera({ ...portrait, fovDeg: landscape.fovDeg }, ASPECT_PORTRAIT);
  const narrowSweep = denseSweepExtent(plan, narrow, ARC.skipFirstSeconds, 600);
  assert.ok(narrowSweep.maxAbsX > sweep.maxAbsX + 0.02, `aspect-blind fov loses headroom (${narrowSweep.maxAbsX.toFixed(3)} vs ${sweep.maxAbsX.toFixed(3)})`);
});

// ---------------------------------------------------------------------------
// Arc framing — clamping, fallback, skip-first, degenerate
// ---------------------------------------------------------------------------

test('FOV clamp: short arcs stay at fovMinDeg; oversized arcs clamp to fovMaxDeg and keep apex + descent + landing', () => {
  // (a) Minimum clamp: a low flat top / a tiny chunk needs less than fovMinDeg → pinned at 34°.
  for (const [x, y] of [[0, 0.8], [0, -0.99], [0.99, 0]] as [number, number][]) {
    const plan = solveLaunch(classifyOutcome(x, y), x, y, NOISE_RNG);
    const framing = computeArcFraming(plan, CAM_POS, ASPECT_DESKTOP)!;
    assert.equal(framing.fovDeg, ARC.fovMinDeg, 'short arc pinned at fovMinDeg');
    assert.equal(framing.clamped, false);
    const needed = withArcConfig({ fovMinDeg: 1 }, () => computeArcFraming(plan, CAM_POS, ASPECT_DESKTOP)!.fovDeg);
    assert.ok(needed < ARC.fovMinDeg, `unclamped need ${needed.toFixed(2)}° < fovMinDeg ${ARC.fovMinDeg}°`);
  }

  // (b) Maximum clamp: a synthetic moonshot (90 m apex on a 160 m carry) needs ≈71° for the full arc
  // (the early climb near the camera peaks above 60° elevation) — more than fovMaxDeg 60°.
  const moonshot = syntheticPlan(160, 90);
  const full = withArcConfig({ fovMaxDeg: 120 }, () => computeArcFraming(moonshot, CAM_POS, ASPECT_DESKTOP)!);
  assert.equal(full.clamped, false);
  assert.equal(full.framedCount, full.sampleCount);
  assert.ok(full.fovDeg > ARC.fovMaxDeg + 5, `full-arc need ${full.fovDeg.toFixed(2)}° exceeds fovMaxDeg ${ARC.fovMaxDeg}°`);

  const clamped = computeArcFraming(moonshot, CAM_POS, ASPECT_DESKTOP)!;
  assert.equal(clamped.clamped, true, 'clamped at fovMaxDeg');
  assert.equal(clamped.fovDeg, ARC.fovMaxDeg, 'fov pinned exactly at fovMaxDeg');
  assert.ok(clamped.framedCount < clamped.sampleCount, 'the earliest climb samples are cropped');
  // The moonshot's climb lasts ~4.2 s of its ~8.6 s flight, so roughly the first third of the samples are cropped
  // and the rest (apex + descent + landing) stay framed.
  assert.ok(clamped.framedCount >= 10 && clamped.framedCount < clamped.sampleCount - 5, `cropped to the descent (${clamped.framedCount}/${clamped.sampleCount} framed)`);
  assert.ok(clamped.elevationDeg < full.elevationDeg, 'aim drops toward the apex + descent instead of the early climb');

  // Apex, the whole descent and the landing stay framed; the early climb (around the elevation peak) is cropped.
  const camera = framedCamera(clamped, ASPECT_DESKTOP);
  const T = closedFormTime(moonshot);
  const apexT = moonshot.vy / g;
  const descent = denseSweepExtent(moonshot, camera, apexT, 400);
  assert.equal(descent.allInside, true, `apex → landing stays framed (first outside at t=${descent.firstOutsideT})`);
  assert.ok(isInFrame(ndcAt(moonshot, apexT, camera)), 'apex framed');
  assert.ok(isInFrame(ndcAt(moonshot, T, camera)), 'landing framed');
  const early = denseSweepExtent(moonshot, camera, ARC.skipFirstSeconds, 400);
  assert.equal(early.allInside, false, 'the earliest climb is cropped');
  // The first out-of-frame point sits in the early climb (t < apex, at/after the skip boundary); everything
  // from the apex on is inside (descent sweep above).
  assert.ok(early.firstOutsideT > 0 && early.firstOutsideT < apexT, `cropping is confined to the early climb (first outside t=${early.firstOutsideT.toFixed(2)} s < apex ${apexT.toFixed(2)} s)`);

  // (c) The clamp reads config: lowering fovMaxDeg clamps a normal hook shot to that value and keeps apex + landing.
  const hook = solveLaunch(classifyOutcome(-0.75, 0), -0.75, 0, NOISE_RNG);
  withArcConfig({ fovMaxDeg: 40 }, () => {
    const f = computeArcFraming(hook, CAM_POS, ASPECT_DESKTOP)!;
    assert.equal(f.clamped, true);
    assert.equal(f.fovDeg, 40);
    assert.ok(f.framedCount < f.sampleCount);
    const cam = framedCamera(f, ASPECT_DESKTOP);
    const hookT = closedFormTime(hook);
    const hookApexT = hook.vy / g;
    assert.equal(denseSweepExtent(hook, cam, hookApexT, 300).allInside, true, 'hook descent stays framed at fovMax 40');
    assert.ok(isInFrame(ndcAt(hook, hookApexT, cam)) && isInFrame(ndcAt(hook, hookT, cam)), 'apex + landing framed');
    assert.ok(earlyOutside(hook, cam, hookApexT), 'the steep early climb is what gets cropped');
  });
  function earlyOutside(plan: LaunchParams, cam: THREE.PerspectiveCamera, apexTime: number): boolean {
    return !denseSweepExtent(plan, cam, ARC.skipFirstSeconds, 300).allInside && apexTime > ARC.skipFirstSeconds;
  }
});

test('post-boost wide curves: worst-end slice / hook fit on landscape but clamp on a 390×844 portrait viewport (apex + landing stay framed)', () => {
  // Interaction with the M4.5 slice/hook curve boost (+14.3%: global curveAccelPerRadius 3.5 → 4.0, slice/hook
  // pairs unchanged [0.6, 1]): the widest curves now exceed the 60° cap on a narrow portrait viewport, so the
  // clamp fallback (crop the earliest climb, keep apex + descent + landing) is what carries those shots there.
  const cases: [string, number, number][] = [
    ['slice', 0.879, 0], // worst reachable slice: x just below the shank threshold
    ['hook', -0.999, 0], // worst reachable hook: rim
  ];
  for (const [name, x, y] of cases) {
    const plan = solveLaunch(classifyOutcome(x, y), x, y, NOISE_RNG);
    const T = closedFormTime(plan);
    const apexT = plan.vy / g;

    // Landscape (1280×800): the whole arc fits under fovMaxDeg.
    const landscape = computeArcFraming(plan, CAM_POS, ASPECT_DESKTOP)!;
    assert.equal(landscape.clamped, false, `${name}: landscape fits the full arc under fovMaxDeg`);
    assert.ok(landscape.fovDeg < ARC.fovMaxDeg, `${name}: landscape fov ${landscape.fovDeg.toFixed(2)}° < ${ARC.fovMaxDeg}°`);
    assert.equal(landscape.framedCount, landscape.sampleCount, `${name}: landscape frames every bound sample`);
    assert.equal(denseSweepExtent(plan, framedCamera(landscape, ASPECT_DESKTOP), ARC.skipFirstSeconds, 500).allInside, true, `${name}: landscape dense sweep inside`);

    // Portrait (390×844): can't fit the whole arc even at fovMaxDeg → clamp + crop the early climb.
    const portrait = computeArcFraming(plan, CAM_POS, ASPECT_PORTRAIT)!;
    assert.equal(portrait.clamped, true, `${name}: portrait clamps at fovMaxDeg`);
    assert.equal(portrait.fovDeg, ARC.fovMaxDeg, `${name}: portrait fov pinned at fovMaxDeg`);
    assert.ok(portrait.framedCount < portrait.sampleCount, `${name}: early climb cropped on portrait`);
    const cam = framedCamera(portrait, ASPECT_PORTRAIT);
    const descent = denseSweepExtent(plan, cam, apexT, 400);
    assert.equal(descent.allInside, true, `${name}: apex → descent → landing stay framed on portrait (first outside at t=${descent.firstOutsideT})`);
    assert.ok(isInFrame(ndcAt(plan, apexT, cam)), `${name}: apex framed on portrait`);
    assert.ok(isInFrame(ndcAt(plan, T, cam)), `${name}: landing framed on portrait`);
    const early = denseSweepExtent(plan, cam, ARC.skipFirstSeconds, 400);
    assert.equal(early.allInside, false, `${name}: early climb is what gets cropped on portrait`);
    assert.ok(early.firstOutsideT > 0 && early.firstOutsideT < apexT, `${name}: cropping confined to the climb before the apex`);

    // Precondition: it is the widened curve that pushes the portrait framing over the cap.
    const lifted = withArcConfig({ fovMaxDeg: 150 }, () => computeArcFraming(plan, CAM_POS, ASPECT_PORTRAIT)!);
    assert.equal(lifted.clamped, false);
    assert.ok(lifted.fovDeg > ARC.fovMaxDeg, `${name}: portrait would need ${lifted.fovDeg.toFixed(2)}° > fovMaxDeg ${ARC.fovMaxDeg}°`);
  }
});

test('skipFirstSeconds: early trajectory points do not bound the frame; shorter flights start at launch', () => {
  // (a) Default: the launch point is ~20° below the tee aim and excluded; changing the skip moves the bounds.
  const top = solveLaunch(classifyOutcome(0, 0.8), 0, 0.8, NOISE_RNG); // low flat shot
  const topDefault = computeArcFraming(top, CAM_POS, ASPECT_DESKTOP)!;
  const topCam = framedCamera(topDefault, ASPECT_DESKTOP);
  assert.equal(isInFrame(ndcAt(top, 0, topCam)), false, 'default skip: launch point is outside the frame');
  assert.equal(denseSweepExtent(top, topCam, ARC.skipFirstSeconds, 300).allInside, true, 'default skip: sampled window fits');

  const topNoSkip = withArcConfig({ skipFirstSeconds: 0 }, () => computeArcFraming(top, CAM_POS, ASPECT_DESKTOP)!);
  assert.ok(topNoSkip.elevationDeg < topDefault.elevationDeg - 5, 'skip 0 pulls the aim down to include the launch point');
  const topNoSkipCam = framedCamera(topNoSkip, ASPECT_DESKTOP);
  assert.equal(isInFrame(ndcAt(top, 0, topNoSkipCam)), true, 'skip 0: launch point is inside the frame');
  assert.equal(denseSweepExtent(top, topNoSkipCam, 0, 300).allInside, true, 'skip 0: whole flight from launch fits');

  // (b) A longer skip narrows the bounds to a later window (PERFECT: 0.5 s skips the early climb peak).
  const perfect = solveLaunch(classifyOutcome(0, 0), 0, 0, NO_DRAW_RNG);
  const perfectDefault = computeArcFraming(perfect, CAM_POS, ASPECT_DESKTOP)!;
  const perfectLate = withArcConfig({ skipFirstSeconds: 0.5 }, () => computeArcFraming(perfect, CAM_POS, ASPECT_DESKTOP)!);
  assert.notEqual(perfectLate.fovDeg, perfectDefault.fovDeg, 'different skip window ⇒ different bounds');
  assert.notEqual(perfectLate.elevationDeg, perfectDefault.elevationDeg);
  const lateCam = framedCamera(perfectLate, ASPECT_DESKTOP);
  assert.equal(denseSweepExtent(perfect, lateCam, 0.5, 400).allInside, true, 't ≥ 0.5 s fits the late-skip frame');
  assert.equal(isInFrame(ndcAt(perfect, 0, lateCam)), false, 'launch point still excluded');

  // (c) A flight shorter than skipFirstSeconds is sampled whole: from launch (no empty window).
  const tiny = syntheticPlan(0.05, 0.001);
  const tinyT = closedFormTime(tiny);
  assert.ok(tinyT < ARC.skipFirstSeconds, `tiny flight ${tinyT.toFixed(3)} s < skip ${ARC.skipFirstSeconds} s`);
  const tinyFraming = computeArcFraming(tiny, CAM_POS, ASPECT_DESKTOP)!;
  assert.equal(tinyFraming.clamped, false);
  assert.equal(tinyFraming.framedCount, tinyFraming.sampleCount);
  const tinyCam = framedCamera(tinyFraming, ASPECT_DESKTOP);
  assert.equal(isInFrame(ndcAt(tiny, 0, tinyCam), 1e-6), true, 'whole tiny flight incl. launch is framed');
  assert.equal(denseSweepExtent(tiny, tinyCam, 0, 200).allInside, true);
});

test('degenerate MISS: no arc framing', () => {
  const miss = solveLaunch(classifyOutcome(0, 0.96), 0, 0.96, NO_DRAW_RNG);
  assert.equal(miss.hasFlight, false);
  for (const aspect of [ASPECT_DESKTOP, ASPECT_PORTRAIT, 1]) {
    assert.equal(computeArcFraming(miss, CAM_POS, aspect), null, 'MISS never produces a framing');
  }
  // Defensive: non-finite aspect falls back to 1 instead of producing NaN.
  const good = solveLaunch(classifyOutcome(0, 0), 0, 0, NO_DRAW_RNG);
  const fallback = computeArcFraming(good, CAM_POS, Number.NaN)!;
  const square = computeArcFraming(good, CAM_POS, 1)!;
  assert.equal(fallback.fovDeg, square.fovDeg);
  assert.equal(fallback.azimuthDeg, square.azimuthDeg);
  assert.equal(fallback.elevationDeg, square.elevationDeg);
});

// ---------------------------------------------------------------------------
// Camera rig — transitions, cut, disabled, aspect changes (M4.5 interim)
// ---------------------------------------------------------------------------

/** Fresh tee-framed THREE camera to compare the rig against. */
function teeReference(aspect: number): THREE.PerspectiveCamera {
  const { pos, lookAt, fov } = config.camera.initial;
  const cam = new THREE.PerspectiveCamera(fov, aspect, config.camera.nearM, config.camera.farM);
  cam.position.set(pos[0], pos[1], pos[2]);
  cam.lookAt(lookAt[0], lookAt[1], lookAt[2]);
  cam.updateMatrixWorld(true);
  cam.updateProjectionMatrix();
  return cam;
}

/** Largest component gap between two unit quaternions, sign-insensitive (angleTo bottoms out around 1e-8). */
function quatGap(a: THREE.Quaternion, b: THREE.Quaternion): number {
  const sign = a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w < 0 ? -1 : 1;
  return Math.max(
    Math.abs(a.x - sign * b.x),
    Math.abs(a.y - sign * b.y),
    Math.abs(a.z - sign * b.z),
    Math.abs(a.w - sign * b.w),
  );
}

function assertTeeFraming(camera: THREE.PerspectiveCamera, aspect: number, label: string): void {
  const ref = teeReference(aspect);
  assert.equal(camera.fov, config.camera.initial.fov, `${label}: tee fov`);
  assert.ok(quatGap(camera.quaternion, ref.quaternion) < 1e-12, `${label}: tee orientation`);
  assert.ok(camera.position.distanceTo(ref.position) < 1e-12, `${label}: tee position`);
  close(camera.aspect, aspect, 1e-12, `${label}: aspect`);
}

function assertMatchesFraming(camera: THREE.PerspectiveCamera, f: ArcFraming, label: string): void {
  close(camera.fov, f.fovDeg, 1e-12, `${label}: fov`);
  const dir = camera.getWorldDirection(new THREE.Vector3());
  const az = (Math.atan2(dir.x, -dir.z) * 180) / Math.PI;
  const el = (Math.asin(Math.max(-1, Math.min(1, dir.y))) * 180) / Math.PI;
  close(az, f.azimuthDeg, 1e-9, `${label}: live aim azimuth (debug overlay formula)`);
  close(el, f.elevationDeg, 1e-9, `${label}: live aim elevation (debug overlay formula)`);
  const { pos } = config.camera.initial;
  assert.deepEqual([camera.position.x, camera.position.y, camera.position.z], [pos[0], pos[1], pos[2]], `${label}: position fixed`);
}

/** Teed ball centre — passed to rig.update in these arc-view tests (the arc path ignores it). */
const TEE_BALL_Y = config.scene.tee.heightM - config.scene.tee.seatDepthM + config.scene.ball.radiusM;
/** Viewport pixel sizes used for setViewport (aspect = w / h). */
const DESKTOP_PX = [1280, 800] as const;
const PORTRAIT_PX = [390, 844] as const;

test('rig: eased tee → arc transition, exact hold, instant READY cut back to the tee framing', () => {
  const aspect = ASPECT_DESKTOP;
  // M6: the arc view is opt-in — the rig is created with arcView = true (camera.arcPreview.enabled
  // or ?arc=1); the default drone rig never takes this path (tests/camera.test.ts).
  const rig = createCameraRig(aspect, true);
  const camera = rig.camera;
  const perfect = solveLaunch(classifyOutcome(0, 0), 0, 0, NO_DRAW_RNG);
  const expected = computeArcFraming(perfect, CAM_POS, aspect)!;

  // Boot: tee framing + tee fog.
  assertTeeFraming(camera, aspect, 'boot');
  assert.equal(rig.fogNear, config.scene.fog.nearM, 'arc view: tee fog near');
  assert.equal(rig.fogFar, config.scene.fog.farM, 'arc view: tee fog far');
  rig.update(0.1, 0, TEE_BALL_Y, 0); // idle on the tee: nothing moves
  assertTeeFraming(camera, aspect, 'tee idle');

  // FLIGHT enter arms the transition: the camera has not jumped yet (eased from the tee framing).
  rig.previewArc(perfect);
  assertTeeFraming(camera, aspect, 'transition start');
  assert.ok(expected.fovDeg > config.camera.initial.fov, 'PERFECT widens the lens a little');

  // Half-way: in between (inOutCubic at t = 0.5 is exactly 0.5), still at the tee position.
  rig.update(ARC.transitionMs / 2000, 0, TEE_BALL_Y, 0);
  assert.ok(Math.abs(camera.fov - (config.camera.initial.fov + (expected.fovDeg - config.camera.initial.fov) * 0.5)) < 1e-9, 'half-way fov');
  const halfDir = camera.getWorldDirection(new THREE.Vector3());
  const halfEl = (Math.asin(halfDir.y) * 180) / Math.PI;
  assert.ok(halfEl > -19 && halfEl < 0, `half-way elevation ${halfEl.toFixed(2)}° between tee and arc`);
  close(camera.position.x, CAM_POS[0], 1e-12);
  close(camera.position.y, CAM_POS[1], 1e-12);
  close(camera.position.z, CAM_POS[2], 1e-12);

  // A quarter of the way: eased is slow at the start (inOutCubic(0.1) = 0.004), so barely moved yet.
  const rig2 = createCameraRig(aspect, true);
  rig2.previewArc(perfect);
  rig2.update(ARC.transitionMs * 0.1 / 1000, 0, TEE_BALL_Y, 0);
  const easedEarly = (rig2.camera.fov - config.camera.initial.fov) / (expected.fovDeg - config.camera.initial.fov);
  assert.ok(easedEarly > 0 && easedEarly < 0.02, `ease-in at 10% progress (eased ${easedEarly.toFixed(4)})`);

  // Finish: lands exactly on the computed framing and then holds static for the rest of the shot.
  rig.update(ARC.transitionMs / 2000, 0, TEE_BALL_Y, 0);
  assertMatchesFraming(camera, expected, 'arc settled');
  const quatAfter = camera.quaternion.clone();
  const fovAfter = camera.fov;
  // FLIGHT / ROLL / RESULT frames: static camera AND tee fog throughout (white trail on black void).
  for (let i = 0; i < 30; i += 1) rig.update(1 / 60, 0, TEE_BALL_Y, 0);
  assert.equal(camera.fov, fovAfter, 'static during the shot');
  assert.equal(quatGap(camera.quaternion, quatAfter), 0, 'static orientation during the shot');
  assert.equal(rig.fogNear, config.scene.fog.nearM, 'arc view: fog stays at the tee near value');
  assert.equal(rig.fogFar, config.scene.fog.farM, 'arc view: fog stays at the tee far value');

  // READY: instant cut back to the tee framing (exact, no residual).
  rig.cutToTee();
  assertTeeFraming(camera, aspect, 'READY cut');
  rig.update(0.1, 0, TEE_BALL_Y, 0);
  assertTeeFraming(camera, aspect, 'tee after cut');

  // R abort mid-transition: cut from a half-finished ease also restores the tee framing exactly.
  rig.previewArc(perfect);
  rig.update(ARC.transitionMs / 3000, 0, TEE_BALL_Y, 0);
  assert.ok(camera.fov !== config.camera.initial.fov);
  rig.cutToTee();
  assertTeeFraming(camera, aspect, 'abort cut');

  // Next shot: a different plan re-frames from the tee framing again.
  const hook = solveLaunch(classifyOutcome(-0.75, 0), -0.75, 0, NOISE_RNG);
  const hookExpected = computeArcFraming(hook, CAM_POS, aspect)!;
  rig.previewArc(hook);
  rig.update(ARC.transitionMs / 1000, 0, TEE_BALL_Y, 0);
  assertMatchesFraming(camera, hookExpected, 'second shot');
  rig.cutToTee();
});

test('rig: MISS never re-aims; arc view off ⇒ previewArc is a no-op; transitionMs 0 snaps', () => {
  const aspect = ASPECT_DESKTOP;
  const rig = createCameraRig(aspect, true);
  const camera = rig.camera;
  const miss = solveLaunch(classifyOutcome(0, 0.96), 0, 0.96, NO_DRAW_RNG);
  const perfect = solveLaunch(classifyOutcome(0, 0), 0, 0, NO_DRAW_RNG);
  const expected = computeArcFraming(perfect, CAM_POS, aspect)!;

  // MISS: previewArc is a no-op for the whole shot.
  rig.previewArc(miss);
  for (let i = 0; i < 20; i += 1) rig.update(1 / 60, 0, TEE_BALL_Y, 0);
  assertTeeFraming(camera, aspect, 'MISS');

  // Arc view off (the M6 default, drone follow): previewArc is a no-op — the camera stays
  // on the tee here (the drone chase is armed by armFollow, covered in tests/camera.test.ts).
  const droneRig = createCameraRig(aspect, false);
  droneRig.previewArc(perfect);
  for (let i = 0; i < 20; i += 1) droneRig.update(1 / 60, 0, TEE_BALL_Y, 0);
  assertTeeFraming(droneRig.camera, aspect, 'arc view off');

  // transitionMs = 0 snaps immediately at previewArc time.
  withArcConfig({ transitionMs: 0 }, () => {
    rig.previewArc(perfect);
    assertMatchesFraming(camera, expected, 'instant snap');
  });
  rig.cutToTee();
  assertTeeFraming(camera, aspect, 'cut after snap');
});

test('rig: resize mid-flight retargets the arc framing (landscape → portrait slice)', () => {
  const slice = solveLaunch(classifyOutcome(0.87, 0), 0.87, 0, NOISE_RNG);
  const rig = createCameraRig(ASPECT_DESKTOP, true);
  const camera = rig.camera;
  rig.setViewport(DESKTOP_PX[0], DESKTOP_PX[1]);

  rig.previewArc(slice);
  rig.update(ARC.transitionMs / 1000, 0, TEE_BALL_Y, 0);
  const landscape = computeArcFraming(slice, CAM_POS, ASPECT_DESKTOP)!;
  assertMatchesFraming(camera, landscape, 'landscape arc');

  // Rotate / resize to portrait while the shot is on screen: the target is recomputed for the new aspect.
  rig.setViewport(PORTRAIT_PX[0], PORTRAIT_PX[1]);
  const portrait = computeArcFraming(slice, CAM_POS, ASPECT_PORTRAIT)!;
  assert.ok(portrait.fovDeg > landscape.fovDeg + 1, 'portrait target is wider');
  assertMatchesFraming(camera, portrait, 'portrait retarget');
  close(camera.aspect, ASPECT_PORTRAIT, 1e-12);

  // Resize mid-transition: the ease keeps its progress and heads for the new-aspect target.
  rig.cutToTee();
  rig.setViewport(DESKTOP_PX[0], DESKTOP_PX[1]);
  rig.previewArc(slice);
  rig.update(ARC.transitionMs / 2000, 0, TEE_BALL_Y, 0);
  rig.setViewport(PORTRAIT_PX[0], PORTRAIT_PX[1]);
  rig.update(ARC.transitionMs / 1000, 0, TEE_BALL_Y, 0);
  assertMatchesFraming(camera, portrait, 'mid-transition retarget');

  // Back on the tee a resize must not move the camera at all (tee framing is aspect-independent).
  rig.cutToTee();
  rig.setViewport(DESKTOP_PX[0], DESKTOP_PX[1]);
  assertTeeFraming(camera, ASPECT_DESKTOP, 'tee after resize');
});
