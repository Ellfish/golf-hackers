import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config.ts';
import { classifyOutcome, zoneFixtures, type Outcome } from '../src/systems/impact-model.ts';
import { createRng, type Rng } from '../src/systems/rng.ts';
import { createBallSim, solveLaunch, type LaunchParams } from '../src/systems/ballistics.ts';
import { createTrailBuffer } from '../src/systems/trail.ts';

/**
 * M4 launch solver + flight/roll simulation (PLAN §6.3). Every expected value
 * below is recomputed here from the PLAN formulas and `config` — nothing is
 * imported from the implementation under test except `solveLaunch` and
 * `createBallSim` themselves (plus the M3 `classifyOutcome` that feeds them).
 */

const club = config.clubs.find((c) => c.id === config.activeClubId) ?? config.clubs[0]!;
const physics = config.physics;
const DEG = Math.PI / 180;
const NOISE_RNG: Rng = () => 0.5; // u = 0.5 ⇒ noise factors exactly 1
const throwingRng: Rng = () => {
  throw new Error('RNG must not be drawn for this shot');
};

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * Independent PLAN §6.3 solver: outcome + crosshair (x, y) + the two noise
 * factors + the signed M7.5 angle-scatter offset → expected launch.
 */
function expectedLaunch(outcome: Outcome, x: number, y: number, carryNoise = 1, apexNoise = 1, scatterDeg = 0) {
  const g = physics.gravity;
  const shape = config.outcomes[outcome.region];
  const s = clamp01(outcome.severity);
  const C = Math.max(physics.minCarryM, outcome.carryM * carryNoise);
  const A = Math.max(physics.minApexM, outcome.apexM * apexNoise);
  let dir = shape.startDirDeg[0] + (shape.startDirDeg[1] - shape.startDirDeg[0]) * s;
  if (outcome.region === 'top' || outcome.region === 'chunk') dir = x < 0 ? -dir : x > 0 ? dir : 0;
  dir += scatterDeg; // M7.5 angle scatter (signed offset added to the table start direction)
  const curve = Math.max(-1, Math.min(1, shape.curveDir * (shape.curve[0] + (shape.curve[1] - shape.curve[0]) * s)));
  // Pinned solver (M4 review ruling): v_y from the apex, flight time from the
  // tee clearance, horizontal speed solved so the touchdown distance equals C
  // exactly — curve drift included.
  const lateral = physics.curveAccelPerRadius * curve;
  const vy = Math.sqrt(2 * g * A);
  const clearance = config.scene.tee.heightM - config.scene.tee.seatDepthM;
  const T = (vy + Math.sqrt(Math.max(0, vy * vy + 2 * g * clearance))) / g;
  const drift = 0.5 * lateral * T * T;
  const vh = Math.sqrt(Math.max(0, C * C - drift * drift)) / T;
  const theta = Math.atan2(vy, vh);
  const v0 = Math.sqrt(vh * vh + vy * vy);
  const rollDecel = shape.roll === 'none' ? 0 : club.rollFriction * config.outcomes.rollFrictionScale[shape.roll];
  return {
    carryM: C,
    apexM: A,
    startDirDeg: dir,
    curveSeverity: curve,
    lateralAccel: physics.curveAccelPerRadius * curve,
    launchAngleRad: theta,
    launchSpeed: v0,
    vx: vh * Math.sin(dir * DEG),
    vy: v0 * Math.sin(theta),
    vz: -vh * Math.cos(dir * DEG),
    rollDecel,
    rollClass: shape.roll,
  };
}

function close(actual: number, expected: number, tol = 1e-9, msg?: string): void {
  assert.ok(
    Math.abs(actual - expected) <= tol * Math.max(1, Math.abs(expected)),
    msg ?? `expected ${actual} ≈ ${expected} (tol ${tol})`,
  );
}

// ---------------------------------------------------------------------------
// Launch solver
// ---------------------------------------------------------------------------

test('every ?zone= fixture matches the independently computed launch vector', () => {
  for (const fixture of zoneFixtures) {
    const outcome = classifyOutcome(fixture.x, fixture.y);
    const rng: Rng = fixture.region === 'perfect' || fixture.region === 'miss' ? throwingRng : NOISE_RNG;
    const plan = solveLaunch(outcome, fixture.x, fixture.y, rng);

    if (fixture.region === 'miss') {
      assert.equal(plan.hasFlight, false, 'MISS never flies');
      assert.equal(plan.carryM, 0);
      assert.equal(plan.apexM, 0);
      assert.equal(plan.launchSpeed, 0);
      assert.equal(plan.launchAngleRad, 0);
      assert.equal(plan.vx, 0);
      assert.equal(plan.vy, 0);
      assert.equal(plan.vz, 0);
      assert.equal(plan.lateralAccel, 0);
      assert.equal(plan.rollDecel, 0);
      assert.equal(plan.rollClass, 'none');
      continue;
    }

    const exp = expectedLaunch(outcome, fixture.x, fixture.y);
    assert.equal(plan.hasFlight, true, `${fixture.name}: flies`);
    assert.equal(plan.region, fixture.region);
    assert.equal(plan.rollClass, exp.rollClass);
    close(plan.tableCarryM, outcome.carryM);
    close(plan.tableApexM, outcome.apexM);
    assert.equal(plan.carryNoise, 1, `${fixture.name}: noise factor 1 at u = 0.5`);
    assert.equal(plan.apexNoise, 1);
    close(plan.carryM, exp.carryM);
    close(plan.apexM, exp.apexM);
    close(plan.startDirDeg, exp.startDirDeg);
    close(plan.curveSeverity, exp.curveSeverity);
    close(plan.lateralAccel, exp.lateralAccel);
    close(plan.launchAngleRad, exp.launchAngleRad);
    close(plan.launchSpeed, exp.launchSpeed);
    close(plan.vx, exp.vx);
    close(plan.vy, exp.vy);
    close(plan.vz, exp.vz);
    close(plan.rollDecel, exp.rollDecel);

    // Identity checks straight from the PLAN formulas (pinned solver).
    close(Math.hypot(plan.vx, plan.vy, plan.vz), plan.launchSpeed);
    close(plan.vy, Math.sqrt(2 * physics.gravity * plan.apexM)); // v₀·sinθ = √(2gA), always
    close(plan.vy / plan.launchSpeed, Math.sin(plan.launchAngleRad)); // θ = atan2(v_y, v_h)
  }
});

test('start direction: table lerp with severity; top/chunk magnitude cap signed by x', () => {
  // Top band: at y = 0.81 (halfway 0.70→0.92 raw, smoothstep 0.5) the cap is 1.5°.
  const top = classifyOutcome(0.3, 0.81);
  assert.equal(top.region, 'top');
  close(top.severity, 0.5, 1e-12);
  close(solveLaunch(top, 0.3, 0.81, NOISE_RNG).startDirDeg, 1.5);
  close(solveLaunch(top, -0.3, 0.81, NOISE_RNG).startDirDeg, -1.5);
  assert.equal(solveLaunch(top, 0, 0.81, NOISE_RNG).startDirDeg, 0);

  // Chunk band: at y = −0.925 (raw 0.5 ⇒ smoothstep 0.5) the cap is 1.5°.
  const chunk = classifyOutcome(-0.2, -0.925);
  assert.equal(chunk.region, 'chunk');
  close(chunk.severity, 0.5, 1e-12);
  close(solveLaunch(chunk, -0.2, -0.925, NOISE_RNG).startDirDeg, -1.5);
  close(solveLaunch(chunk, 0.2, -0.925, NOISE_RNG).startDirDeg, 1.5);
  assert.equal(solveLaunch(chunk, 0, -0.925, NOISE_RNG).startDirDeg, 0);

  // Slice / hook are signed table entries: slice starts LEFT (−5→−10°), hook RIGHT (+5→+10°).
  const slice = solveLaunch(classifyOutcome(0.75, 0), 0.75, 0, NOISE_RNG);
  assert.ok(slice.startDirDeg < -5 && slice.startDirDeg > -10, 'slice starts left');
  const hook = solveLaunch(classifyOutcome(-0.75, 0), -0.75, 0, NOISE_RNG);
  assert.ok(hook.startDirDeg > 5 && hook.startDirDeg < 10, 'hook starts right');
  // Heel starts left of centre (0 → −8°) and curves right; toe mirrors it.
  const heel = solveLaunch(classifyOutcome(0.5, 0), 0.5, 0, NOISE_RNG);
  assert.ok(heel.startDirDeg < 0 && heel.startDirDeg > -8 && heel.lateralAccel > 0);
  const toe = solveLaunch(classifyOutcome(-0.5, 0), -0.5, 0, NOISE_RNG);
  assert.ok(toe.startDirDeg > 0 && toe.startDirDeg < 8 && toe.lateralAccel < 0);
  // Shank: hard right (25→35°), low.
  const shank = solveLaunch(classifyOutcome(0.93, 0), 0.93, 0, NOISE_RNG);
  assert.ok(shank.startDirDeg > 25 && shank.startDirDeg < 35);
  assert.ok(shank.vx > 0, 'shank launches to the right (+X)');
});

test('lateral curve is bounded to the unit severity domain', () => {
  // Unit test 1: sign flips with curveDir, magnitude = curveAccelPerRadius × severity.
  const heel = solveLaunch(classifyOutcome(0.5, 0), 0.5, 0, NOISE_RNG);
  assert.ok(heel.curveSeverity > 0 && heel.curveSeverity <= 1);
  const slice = solveLaunch(classifyOutcome(0.75, 0), 0.75, 0, NOISE_RNG);
  assert.ok(slice.curveSeverity > 0 && slice.curveSeverity <= 1);
  const hookOutcome = classifyOutcome(-0.75, 0);
  const hook = solveLaunch(hookOutcome, -0.75, 0, NOISE_RNG);
  assert.ok(hook.curveSeverity < 0 && hook.curveSeverity >= -1, 'hook curves left, bounded');
  close(hook.curveSeverity, expectedLaunch(hookOutcome, -0.75, 0).curveSeverity, 1e-12);
  close(hook.lateralAccel, physics.curveAccelPerRadius * hook.curveSeverity, 1e-12);
  close(slice.lateralAccel, physics.curveAccelPerRadius * slice.curveSeverity, 1e-12);

  // Defensive clamp: an out-of-domain severity can never push |curve| past 1.
  const extreme: Outcome = {
    region: 'slice',
    label: 'SLICE',
    severity: 7,
    carryPct: 45,
    apexPct: 75,
    carryM: 72,
    apexM: 22.5,
  };
  const clamped = solveLaunch(extreme, 0.8, 0, NOISE_RNG);
  assert.equal(clamped.curveSeverity, 1);
  assert.equal(clamped.lateralAccel, physics.curveAccelPerRadius);
  assert.equal(clamped.startDirDeg, -10);
});

test('noise: ±mistakeNoisePct on carry and apex, 2 draws, PERFECT and MISS draw nothing', () => {
  const amp = physics.mistakeNoisePct / 100;
  const good = classifyOutcome(0.2, 0);

  // Draw count & boundary mapping using a scripted RNG (u = 0 ⇒ −amp, u = 1 ⇒ +amp).
  const zeroRng = () => 0;
  const oneRng = () => 1;
  const lo = solveLaunch(good, 0.2, 0, zeroRng);
  const hi = solveLaunch(good, 0.2, 0, oneRng);
  close(lo.carryNoise, 1 - amp);
  close(lo.apexNoise, 1 - amp);
  close(hi.carryNoise, 1 + amp);
  close(hi.apexNoise, 1 + amp);
  close(lo.carryM, good.carryM * (1 - amp));
  close(lo.apexM, good.apexM * (1 - amp));
  close(hi.carryM, good.carryM * (1 + amp));
  close(hi.apexM, good.apexM * (1 + amp));

  // First uniform scales carry, second scales apex, third (M7.5) is the angle scatter.
  let calls = 0;
  const seq: Rng = () => {
    calls += 1;
    return calls === 1 ? 0 : 1;
  };
  const split = solveLaunch(good, 0.2, 0, seq);
  assert.equal(calls, 3);
  close(split.carryNoise, 1 - amp);
  close(split.apexNoise, 1 + amp);

  // PERFECT: deterministic, no draws. MISS: no draws.
  const perfectOutcome = classifyOutcome(0, 0);
  const perfect = solveLaunch(perfectOutcome, 0, 0, throwingRng);
  assert.equal(perfect.carryM, club.maxCarryM);
  assert.equal(perfect.apexM, club.maxApexM);
  assert.equal(perfect.carryNoise, 1);
  assert.equal(perfect.apexNoise, 1);
  const miss = solveLaunch(classifyOutcome(0, 0.96), 0, 0.96, throwingRng);
  assert.equal(miss.hasFlight, false);

  // Statistical bounds over many seeds: factors stay within [1 − amp, 1 + amp]
  // and actually explore both ends of the band.
  let minFactor = Infinity;
  let maxFactor = -Infinity;
  for (let seed = 1; seed <= 400; seed += 1) {
    const plan = solveLaunch(classifyOutcome(0.75, 0), 0.75, 0, createRng(seed));
    for (const factor of [plan.carryNoise, plan.apexNoise]) {
      assert.ok(factor >= 1 - amp - 1e-12 && factor <= 1 + amp + 1e-12, `noise factor ${factor} in band`);
      minFactor = Math.min(minFactor, factor);
      maxFactor = Math.max(maxFactor, factor);
    }
    // Resulting targets obey the clamps (never below the minimums).
    assert.ok(plan.carryM >= physics.minCarryM);
    assert.ok(plan.apexM >= physics.minApexM);
  }
  assert.ok(minFactor < 1 - amp + 0.01, `explores the low end (min ${minFactor})`);
  assert.ok(maxFactor > 1 + amp - 0.01, `explores the high end (max ${maxFactor})`);

  // Same seed + same outcome ⇒ identical plan (reproducible ?seed=).
  const a = solveLaunch(classifyOutcome(-0.75, 0), -0.75, 0, createRng(12345));
  const b = solveLaunch(classifyOutcome(-0.75, 0), -0.75, 0, createRng(12345));
  assert.deepEqual(a, b);
});

test('degenerate clamps (open item #18): carry ≥ minCarryM, apex ≥ minApexM, always finite', () => {
  const degenerate: Outcome = {
    region: 'chunk',
    label: 'CHUNK',
    severity: 1,
    carryPct: 0,
    apexPct: 0,
    carryM: 0.001,
    apexM: 0.01,
  };
  const plan = solveLaunch(degenerate, 0.1, 0, NOISE_RNG);
  assert.equal(plan.carryM, physics.minCarryM);
  assert.equal(plan.apexM, physics.minApexM);
  assert.ok(Number.isFinite(plan.launchAngleRad) && plan.launchAngleRad > 0);
  assert.ok(Number.isFinite(plan.launchSpeed) && plan.launchSpeed > 0);
  for (const v of [plan.vx, plan.vy, plan.vz]) assert.ok(Number.isFinite(v));
  close(plan.vy, Math.sqrt(2 * physics.gravity * physics.minApexM));
  close(Math.hypot(plan.vx, plan.vy, plan.vz), plan.launchSpeed);

  // Zero table numbers + the lowest possible noise draw still clamp cleanly.
  const zero: Outcome = { region: 'hook', label: 'HOOK', severity: 1, carryPct: 0, apexPct: 0, carryM: 0, apexM: 0 };
  const zeroPlan = solveLaunch(zero, -0.8, 0, () => 0);
  assert.equal(zeroPlan.carryM, physics.minCarryM);
  assert.equal(zeroPlan.apexM, physics.minApexM);
  assert.ok(Number.isFinite(zeroPlan.launchSpeed));

  // Negative garbage clamps up too.
  const negative: Outcome = { region: 'top', label: 'TOP', severity: 0.5, carryPct: -5, apexPct: -5, carryM: -3, apexM: -1 };
  const negPlan = solveLaunch(negative, 0.2, 0, NOISE_RNG);
  assert.equal(negPlan.carryM, physics.minCarryM);
  assert.equal(negPlan.apexM, physics.minApexM);
});


// ---------------------------------------------------------------------------
// M7.5 angle scatter (PLAN §6.3)
// ---------------------------------------------------------------------------

/** Good-region outcome shape as a standalone fixture (lets the scatter test pick any crosshair point). */
function goodFixtureAt(x: number, y: number): Outcome {
  // classifyOutcome at (0.2, 0) gives a severity-0 good outcome; reuse its numbers so
  // the fixture stays valid at any r without touching the classifier.
  const base = classifyOutcome(0.2, 0);
  return { ...base, region: 'good', label: 'GOOD', severity: 0, carryPct: 100, apexPct: 100, carryM: club.maxCarryM, apexM: club.maxApexM };
}

/** M7.5 scatter magnitude (degrees) at crosshair distance r: max × clamp01((r − r_tc)/(1 − r_tc)). */
function scatterMagnitudeDeg(r: number): number {
  const tc = config.zones.trueCentrePct / 100;
  return physics.angleScatterMaxDeg * clamp01((r - tc) / (1 - tc));
}

test('M7.5 angle scatter: config defaults + formula at the good-ring edge', () => {
  assert.equal(config.zones.trueCentrePct, 1.0);
  assert.equal(physics.angleScatterMaxDeg, 3.0);
  assert.equal(goodFixtureAt(0, 0).region, 'good');
  // Good-ring edge r ≈ 36.4%: ~±1.07° (PLAN §6.3: ~±1° at the good-ring edge).
  const edge = config.zones.goodRadiusPct / 100;
  close(scatterMagnitudeDeg(edge), 1.0727, 1e-4);
  assert.ok(scatterMagnitudeDeg(edge) > 1 && scatterMagnitudeDeg(edge) < 1.1);
  assert.equal(scatterMagnitudeDeg(1), physics.angleScatterMaxDeg);
});

test('M7.5 dead centre (r ≤ trueCentre): no scatter draw, bit-identical to the zero-scatter launch', () => {
  const tc = config.zones.trueCentrePct / 100;
  // (0, 0) PERFECT: a throwing RNG proves no draw at all.
  const perfectOutcome = classifyOutcome(0, 0);
  const perfect = solveLaunch(perfectOutcome, 0, 0, throwingRng);
  const exp = expectedLaunch(perfectOutcome, 0, 0); // scatter 0
  assert.equal(perfect.scatterDeg, 0);
  assert.equal(perfect.startDirDeg, 0);
  assert.equal(perfect.hasFlight, true);
  assert.equal(perfect.carryM, exp.carryM);
  assert.equal(perfect.apexM, exp.apexM);
  assert.equal(perfect.carryNoise, 1);
  assert.equal(perfect.apexNoise, 1);
  assert.equal(perfect.launchAngleRad, exp.launchAngleRad);
  assert.equal(perfect.launchSpeed, exp.launchSpeed);
  assert.equal(perfect.vx, exp.vx);
  close(perfect.vy, exp.vy, 1e-12);
  assert.equal(perfect.vz, exp.vz);
  assert.equal(perfect.curveSeverity, 0);
  assert.equal(perfect.lateralAccel, 0);

  // Exactly on the true-centre boundary (strict >): the scatter uniform is not drawn, offset 0.
  // A non-PERFECT region inside the true centre still draws its carry/apex noise ([8], [9]) —
  // only the scatter draw [10] is skipped (r is the condition, not the region).
  let boundaryCalls = 0;
  const boundary = solveLaunch(goodFixtureAt(tc, 0), tc, 0, () => {
    boundaryCalls += 1;
    return 0.5;
  });
  assert.equal(boundaryCalls, 2, 'good inside true centre: carry + apex noise only, no scatter draw');
  assert.equal(boundary.scatterDeg, 0);
  let insideCalls = 0;
  const goodInside = solveLaunch(goodFixtureAt(0, tc * 0.5), 0, tc * 0.5, () => {
    insideCalls += 1;
    return 0.5;
  });
  assert.equal(insideCalls, 2, 'inside true centre: no scatter draw');
  assert.equal(goodInside.scatterDeg, 0);
  assert.equal(goodInside.startDirDeg, 0);
  // Diagonal points use r = hypot(x, y): (tc/√2, tc/√2) lies inside the true centre (r ≤ tc).
  const diag = tc / Math.SQRT2;
  let diagCalls = 0;
  const diagonal = solveLaunch(goodFixtureAt(diag, diag), diag, diag, () => {
    diagCalls += 1;
    return 0.5;
  });
  assert.equal(diagCalls, 2, 'diagonal inside true centre: no scatter draw');
  assert.equal(diagonal.scatterDeg, 0);
});

test('M7.5 scatter magnitude: zero at the true centre, linear + monotone in r, bounded by the max at the rim', () => {
  const tc = config.zones.trueCentrePct / 100;
  const plusRng: Rng = () => 1; // u = 1 ⇒ +magnitude (and carry/apex noise +amp; irrelevant here)
  const minusRng: Rng = () => 0; // u = 0 ⇒ −magnitude

  assert.equal(solveLaunch(goodFixtureAt(tc, 0), tc, 0, plusRng).scatterDeg, 0);
  const radii = [tc + 0.001, 0.05, 0.2, 0.364, 0.5, 0.75, 0.99, 1];
  let prev = 0;
  for (const r of radii) {
    const expected = scatterMagnitudeDeg(r);
    const plus = solveLaunch(goodFixtureAt(r, 0), r, 0, plusRng).scatterDeg;
    const minus = solveLaunch(goodFixtureAt(-r, 0), -r, 0, minusRng).scatterDeg;
    close(plus, expected, 1e-12, `r=${r}: +magnitude`);
    close(minus, -expected, 1e-12, `r=${r}: −magnitude`);
    assert.ok(plus > prev, `monotone increasing through r=${r}`);
    assert.ok(plus <= physics.angleScatterMaxDeg && minus >= -physics.angleScatterMaxDeg, 'bounded by the max');
    prev = plus;
  }
  // At the rim the magnitude equals the configured maximum exactly.
  assert.equal(solveLaunch(goodFixtureAt(1, 0), 1, 0, plusRng).scatterDeg, physics.angleScatterMaxDeg);
  assert.equal(solveLaunch(goodFixtureAt(0, -1), 0, -1, minusRng).scatterDeg, -physics.angleScatterMaxDeg);

  // r is the radial distance: (x, y) on the same circle gives the same magnitude, on either side.
  const r = 0.6;
  const mag = scatterMagnitudeDeg(r);
  const onX = solveLaunch(goodFixtureAt(r, 0), r, 0, plusRng).scatterDeg;
  const onDiag = solveLaunch(goodFixtureAt(r / Math.SQRT2, r / Math.SQRT2), r / Math.SQRT2, r / Math.SQRT2, plusRng).scatterDeg;
  const onNegDiag = solveLaunch(goodFixtureAt(-r / Math.SQRT2, -r / Math.SQRT2), -r / Math.SQRT2, -r / Math.SQRT2, plusRng).scatterDeg;
  close(onX, mag, 1e-12);
  close(onDiag, mag, 1e-12);
  close(onNegDiag, mag, 1e-12);
});

test('M7.5 draw order: [8] carry, [9] apex, [10] scatter — exactly one scatter draw per qualifying flying shot', () => {
  // GOOD at r = 0.2 (outside the true centre, not PERFECT): 3 draws, values land in [8], [9], [10].
  const values = [0.1, 0.9, 1];
  let calls = 0;
  const scripted: Rng = () => values[calls++] ?? 0.5;
  const good = solveLaunch(classifyOutcome(0.2, 0), 0.2, 0, scripted);
  assert.equal(calls, 3);
  const amp = physics.mistakeNoisePct / 100;
  close(good.carryNoise, 1 + (2 * 0.1 - 1) * amp);
  close(good.apexNoise, 1 + (2 * 0.9 - 1) * amp);
  close(good.scatterDeg, scatterMagnitudeDeg(0.2), 1e-12);

  // PERFECT outside the true centre (e.g. r = 0.05): only the scatter draw [10] — one draw.
  let perfectCalls = 0;
  const perfectOut = classifyOutcome(0.05, 0);
  assert.equal(perfectOut.region, 'perfect');
  const perfectOffCentre = solveLaunch(perfectOut, 0.05, 0, () => {
    perfectCalls += 1;
    return 0;
  });
  assert.equal(perfectCalls, 1);
  assert.equal(perfectOffCentre.carryNoise, 1);
  assert.equal(perfectOffCentre.apexNoise, 1);
  close(perfectOffCentre.scatterDeg, -scatterMagnitudeDeg(0.05), 1e-12);

  // PERFECT at the centre: zero draws. MISS (anywhere): zero draws.
  let centreCalls = 0;
  solveLaunch(classifyOutcome(0, 0), 0, 0, () => {
    centreCalls += 1;
    return 0.5;
  });
  assert.equal(centreCalls, 0);
  let missCalls = 0;
  const miss = solveLaunch(classifyOutcome(0, 0.96), 0, 0.96, () => {
    missCalls += 1;
    return 0.5;
  });
  assert.equal(missCalls, 0);
  assert.equal(miss.scatterDeg, 0);
  assert.equal(miss.startDirDeg, 0);
});

test('M7.5 same seed + same position ⇒ identical launch vector; different seeds ⇒ different angles within bounds', () => {
  const outcome = classifyOutcome(0.75, 0);
  const a = solveLaunch(outcome, 0.75, 0, createRng(12345));
  const b = solveLaunch(outcome, 0.75, 0, createRng(12345));
  assert.deepEqual(a, b);
  assert.notEqual(a.scatterDeg, 0, 'a slice at r = 0.75 actually scatters');

  const bound = scatterMagnitudeDeg(0.75);
  const angles = new Set<number>();
  const vxs = new Set<number>();
  let minScatter = Infinity;
  let maxScatter = -Infinity;
  for (let seed = 1; seed <= 200; seed += 1) {
    const plan = solveLaunch(outcome, 0.75, 0, createRng(seed));
    assert.ok(Math.abs(plan.scatterDeg) <= bound + 1e-12, `seed ${seed}: |scatter| ${plan.scatterDeg} ≤ ${bound}`);
    assert.notEqual(plan.scatterDeg, 0);
    angles.add(plan.scatterDeg);
    vxs.add(plan.vx);
    minScatter = Math.min(minScatter, plan.scatterDeg);
    maxScatter = Math.max(maxScatter, plan.scatterDeg);
  }
  assert.ok(angles.size > 190, `different seeds give different scatter offsets (${angles.size} distinct of 200)`);
  assert.ok(vxs.size > 190, 'different seeds give different launch vectors');
  assert.ok(minScatter < -0.8 * bound && maxScatter > 0.8 * bound, 'scatter covers both sides of the bound');
  assert.ok(minScatter >= -bound && maxScatter <= bound);

  // Scatter is added on top of the table start direction (table slice entry ≈ −8.75° at r = 0.75).
  const exp = expectedLaunch(outcome, 0.75, 0, a.carryNoise, a.apexNoise, a.scatterDeg);
  assert.equal(a.startDirDeg, exp.startDirDeg);
  assert.equal(a.vx, exp.vx);
  close(a.vy, exp.vy, 1e-12);
  assert.equal(a.vz, exp.vz);
  assert.equal(a.launchSpeed, exp.launchSpeed);
  assert.equal(a.launchAngleRad, exp.launchAngleRad);
  // Carry / apex are untouched by the scatter term.
  assert.equal(a.carryNoise, b.carryNoise);
  assert.equal(a.carryM, b.carryM);
});

test('M7.5 scatter adds to top/chunk signed table directions without touching the sign rule', () => {
  // Top at (0.3, 0.81): table cap is +1.5°; scatter adds on top (scripted u = 0.5 → 0 keeps the
  // existing ±1.5° assertions in the start-direction test green, u = 1 adds the full magnitude).
  const top = classifyOutcome(0.3, 0.81);
  const r = Math.hypot(0.3, 0.81);
  const shifted = solveLaunch(top, 0.3, 0.81, () => 1);
  close(shifted.scatterDeg, scatterMagnitudeDeg(r), 1e-12);
  close(shifted.startDirDeg, 1.5 + scatterMagnitudeDeg(r), 1e-12);
  // The launch velocity always points along the final start direction (scatter included).
  const dirRad = shifted.startDirDeg * DEG;
  close(shifted.vx, Math.hypot(shifted.vx, shifted.vz) * Math.sin(dirRad), 1e-12);
  close(shifted.vz, -Math.hypot(shifted.vx, shifted.vz) * Math.cos(dirRad), 1e-12);
});

// ---------------------------------------------------------------------------
// Flight + roll simulation
// ---------------------------------------------------------------------------

/** Independent closed-form landing + roll for a launch plan (constant-accel kinematics). */
function expectedFlight(plan: LaunchParams) {
  const g = physics.gravity;
  const r = config.scene.ball.radiusM;
  const y0 = config.scene.tee.heightM - config.scene.tee.seatDepthM + r; // teeCentreY
  const dir = plan.startDirDeg * DEG;
  const ax = plan.lateralAccel * Math.cos(dir);
  const az = plan.lateralAccel * Math.sin(dir);
  const vh = plan.launchSpeed * Math.cos(plan.launchAngleRad);
  const vy0 = plan.launchSpeed * Math.sin(plan.launchAngleRad);
  const vx0 = vh * Math.sin(dir);
  const vz0 = -vh * Math.cos(dir);

  // Time to return to ground + radius: y0 + vy0·t − ½g·t² = r.
  const tLand = (vy0 + Math.sqrt(vy0 * vy0 + 2 * g * (y0 - r))) / g;
  const lx = vx0 * tLand + 0.5 * ax * tLand * tLand;
  const lz = vz0 * tLand + 0.5 * az * tLand * tLand;
  const lvx = vx0 + ax * tLand;
  const lvz = vz0 + az * tLand;
  const carry = Math.hypot(lx, lz);
  const apex = (vy0 * vy0) / (2 * g) + (y0 - r); // rise above the tee + tee clearance
  const landSpeed = Math.hypot(lvx, lvz);

  // Roll: stops straight along the landing horizontal velocity at v²/(2f).
  let rollDistance = 0;
  let fx = lx;
  let fz = lz;
  if (plan.rollDecel > 0 && landSpeed > 0) {
    rollDistance = (landSpeed * landSpeed) / (2 * plan.rollDecel);
    fx = lx + (lvx / landSpeed) * rollDistance;
    fz = lz + (lvz / landSpeed) * rollDistance;
  }
  return {
    tLand,
    carry,
    apex,
    landSpeed,
    rollDistance,
    total: Math.hypot(fx, fz),
    lateral: fx,
    downrange: -fz,
    landingLateral: lx,
    landingDownrange: -lz,
  };
}

interface SimRun {
  finalDistance: number;
  finalApex: number;
  finalLateral: number;
  finalDownrange: number;
  landingDistance: number;
  landingLateral: number;
  apexMonotone: boolean;
  distanceMonotone: boolean;
  frames: number;
  phaseAtEnd: string;
  landed: boolean;
}

function runSim(plan: LaunchParams, dt: number, maxSeconds = 60): SimRun {
  const sim = createBallSim();
  sim.launch(plan);
  let elapsed = 0;
  let prevApex = 0;
  let prevDistance = 0;
  let apexMonotone = true;
  let distanceMonotone = true;
  let landingDistance = 0;
  let landingLateral = 0;
  let sawLanding = false;
  let frames = 0;

  while (sim.phase === 'flight' || sim.phase === 'roll') {
    sim.step(dt);
    elapsed += dt;
    frames += 1;
    if (sim.apexM < prevApex) apexMonotone = false;
    if (sim.distanceM < prevDistance - 1e-9) distanceMonotone = false;
    prevApex = sim.apexM;
    prevDistance = sim.distanceM;
    if (!sawLanding && sim.landed) {
      sawLanding = true;
      // distanceM/lateralM at the frame the ball first touches down (may include
      // a few substeps of roll inside the same frame); exact landing values are
      // checked separately via the closed form below.
      landingDistance = sim.distanceM;
      landingLateral = sim.lateralM;
    }
    if (elapsed > maxSeconds) break;
  }

  return {
    finalDistance: sim.distanceM,
    finalApex: sim.apexM,
    finalLateral: sim.lateralM,
    finalDownrange: -sim.z,
    landingDistance,
    landingLateral,
    apexMonotone,
    distanceMonotone,
    frames,
    phaseAtEnd: sim.phase,
    landed: sim.landed,
  };
}

test('zone sweep: simulated flight + roll match the closed-form landing and roll-out', () => {
  for (const fixture of zoneFixtures) {
    if (fixture.region === 'miss') continue;
    const outcome = classifyOutcome(fixture.x, fixture.y);
    const plan = solveLaunch(outcome, fixture.x, fixture.y, NOISE_RNG);
    const exp = expectedFlight(plan);
    const run = runSim(plan, 1 / 60);

    assert.equal(run.phaseAtEnd, 'stopped', `${fixture.name}: comes to rest`);
    assert.equal(run.landed, true, `${fixture.name}: landed`);
    assert.equal(run.apexMonotone, true, `${fixture.name}: apex latches (never decreases)`);
    assert.equal(run.distanceMonotone, true, `${fixture.name}: distance never decreases`);
    close(run.finalDistance, exp.total, 1e-9, `${fixture.name}: final distance ${run.finalDistance} vs ${exp.total}`);
    close(run.finalApex, exp.apex, 1e-6, `${fixture.name}: latched apex ${run.finalApex} vs ${exp.apex}`);
    close(run.finalLateral, exp.lateral, 1e-9, `${fixture.name}: final lateral ${run.finalLateral} vs ${exp.lateral}`);
    close(run.finalDownrange, exp.downrange, 1e-9, `${fixture.name}: downrange`);
    // Sanity: the latched apex is the solved apex plus the tee-height clearance.
    close(run.finalApex, plan.apexM + (config.scene.tee.heightM - config.scene.tee.seatDepthM), 1e-3);
  }
});

test('closed-form landing check: distance at touchdown equals carry (before any roll)', () => {
  // Use a long-roll-free shot? No — instead sample a chunk (roll 'none') where
  // the final distance IS the carry, and a perfect shot where distance at the
  // exact landing substep is checked through a 120 Hz frame start.
  const chunkPlan = solveLaunch(classifyOutcome(0, -0.9), 0, -0.9, NOISE_RNG);
  const chunkExp = expectedFlight(chunkPlan);
  const chunkRun = runSim(chunkPlan, 1 / 60);
  assert.equal(chunkPlan.rollDecel, 0, "chunk roll class is 'none'");
  assert.equal(chunkExp.rollDistance, 0);
  close(chunkRun.finalDistance, chunkExp.carry, 1e-9, 'chunk carry = touchdown distance (stops dead)');
  close(chunkRun.finalApex, chunkExp.apex, 1e-6);

  // Top: low apex, carries mostly forward, long roll class.
  const topPlan = solveLaunch(classifyOutcome(0, 0.8), 0, 0.8, NOISE_RNG);
  const topExp = expectedFlight(topPlan);
  assert.ok(topExp.apex < 3, `top apex is low (${topExp.apex.toFixed(2)} m)`);
  assert.ok(topPlan.rollDecel > 0 && topPlan.rollDecel < club.rollFriction, 'long roll = lowest friction');
  const topRun = runSim(topPlan, 1 / 60);
  close(topRun.finalDistance, topExp.total, 1e-9);
});

test('carry is pinned: touchdown distance equals the table carry even under lateral curve', () => {
  // M4 review ruling (PLAN §6.3): real-golf carry semantics — the tee-to-landing
  // distance equals C exactly, curve drift and tee clearance included. The
  // unpinned solver landed curved shots ~5% long.
  for (const fixture of zoneFixtures) {
    if (fixture.region === 'miss') continue;
    const outcome = classifyOutcome(fixture.x, fixture.y);
    const plan = solveLaunch(outcome, fixture.x, fixture.y, NOISE_RNG);
    const exp = expectedFlight(plan);
    close(exp.carry, plan.carryM, 1e-9, `${fixture.name}: touchdown ${exp.carry} vs pinned carry ${plan.carryM}`);
  }
  const slice = solveLaunch(classifyOutcome(0.75, 0), 0.75, 0, NOISE_RNG);
  assert.ok(slice.lateralAccel > 0, 'slice actually curves');
  close(expectedFlight(slice).carry, slice.carryM, 1e-9);
});

test('roll classes: perfect rolls longer than slice; friction scaling matches config', () => {
  const perfect = solveLaunch(classifyOutcome(0, 0), 0, 0, throwingRng);
  const slice = solveLaunch(classifyOutcome(0.75, 0), 0.75, 0, NOISE_RNG);
  const hook = solveLaunch(classifyOutcome(-0.75, 0), -0.75, 0, NOISE_RNG);

  assert.equal(perfect.rollClass, 'long');
  assert.equal(slice.rollClass, 'short');
  close(perfect.rollDecel, club.rollFriction * config.outcomes.rollFrictionScale.long);
  close(slice.rollDecel, club.rollFriction * config.outcomes.rollFrictionScale.short);

  const perfectExp = expectedFlight(perfect);
  const sliceExp = expectedFlight(slice);
  const perfectRun = runSim(perfect, 1 / 60);
  const sliceRun = runSim(slice, 1 / 60);
  // Roll-out length = distance between the touchdown point and the resting
  // point (the distance counter measures from the tee, so for a curving shot
  // that is slightly less than carry + roll-out length).
  const rollOut = (run: SimRun, exp: ReturnType<typeof expectedFlight>): number =>
    Math.hypot(run.finalLateral - exp.landingLateral, run.finalDownrange - exp.landingDownrange);
  const perfectRoll = rollOut(perfectRun, perfectExp);
  const sliceRoll = rollOut(sliceRun, sliceExp);

  close(perfectRoll, perfectExp.rollDistance, 1e-9);
  close(sliceRoll, sliceExp.rollDistance, 1e-9);
  assert.ok(
    perfectRoll > sliceRoll * 1.5,
    `perfect roll (${perfectRoll.toFixed(1)} m) visibly longer than slice roll (${sliceRoll.toFixed(1)} m)`,
  );
  assert.ok(perfectRoll > 10, `perfect roll is a real roll-out (${perfectRoll.toFixed(1)} m)`);
  // Straight shots roll radially: teed distance at rest = carry + roll-out.
  close(perfectRun.finalDistance, perfectExp.carry + perfectExp.rollDistance, 1e-9);

  // Hook curls LEFT (negative lateral), slice curls RIGHT (positive lateral).
  const hookExp = expectedFlight(hook);
  const hookRun = runSim(hook, 1 / 60);
  close(hookRun.finalLateral, hookExp.lateral, 1e-9);
  close(sliceRun.finalLateral, sliceExp.lateral, 1e-9);
  assert.ok(hookRun.finalLateral < -0.5, `hook finishes left of centre (${hookRun.finalLateral.toFixed(2)} m)`);
  assert.ok(sliceRun.finalLateral > 0.5, `slice finishes right of centre (${sliceRun.finalLateral.toFixed(2)} m)`);
  // Both start the "wrong" way (hook starts right, slice starts left) — the
  // lateral acceleration is what turns them around.
  assert.ok(hook.vx > 0, 'hook starts right (+X)');
  assert.ok(slice.vx < 0, 'slice starts left (−X)');
  // In-flight lateral offset at touchdown = v_x0·t + ½·a_x·t² (sign & magnitude),
  // and the roll then continues straight along the landing velocity.
  const hx = hook.vx * hookExp.tLand + 0.5 * hook.lateralAccel * Math.cos(hook.startDirDeg * DEG) * hookExp.tLand ** 2;
  close(hookExp.landingLateral, hx, 1e-9, 'hook landing lateral = start drift + ½·a·t²');
  const hookLandingSpeed = Math.hypot(
    hook.vx + hook.lateralAccel * Math.cos(hook.startDirDeg * DEG) * hookExp.tLand,
    hook.vz + hook.lateralAccel * Math.sin(hook.startDirDeg * DEG) * hookExp.tLand,
  );
  close(hookExp.landSpeed, hookLandingSpeed, 1e-9);
  close(hookExp.rollDistance, (hookLandingSpeed * hookLandingSpeed) / (2 * hook.rollDecel), 1e-9);
});

test('frame pacing does not change the result (fixed substeps + exact stop)', () => {
  const plan = solveLaunch(classifyOutcome(-0.75, 0), -0.75, 0, createRng(777));
  const reference = runSim(plan, 1 / 120);
  for (const dt of [1 / 60, 1 / 144, 1 / 30, 0.05]) {
    const run = runSim(plan, dt);
    assert.equal(run.phaseAtEnd, 'stopped');
    // Stopping inside a substep is resolved analytically, so the final state is
    // frame-rate independent up to floating-point summation noise.
    close(run.finalDistance, reference.finalDistance, 1e-9, `distance at dt=${dt}`);
    close(run.finalApex, reference.finalApex, 1e-9, `apex at dt=${dt}`);
    close(run.finalLateral, reference.finalLateral, 1e-9, `lateral at dt=${dt}`);
  }
  // Irregular frame times (hitches, tiny frames) land on the same final state.
  const sim = createBallSim();
  sim.launch(plan);
  const chunks = [0.016, 0.05, 0.001, 0.033, 0.008, 0.05, 0.004];
  let i = 0;
  let guard = 0;
  while ((sim.phase === 'flight' || sim.phase === 'roll') && guard < 5000) {
    sim.step(chunks[i % chunks.length]!);
    i += 1;
    guard += 1;
  }
  assert.equal(sim.phase, 'stopped');
  close(sim.distanceM, reference.finalDistance, 1e-9);
  close(sim.apexM, reference.finalApex, 1e-9);
  close(sim.lateralM, reference.finalLateral, 1e-9);
});

test('apex latches at its maximum during flight and stays put through roll', () => {
  const plan = solveLaunch(classifyOutcome(0, 0.8), 0, 0.8, NOISE_RNG); // low flat top shot
  const exp = expectedFlight(plan);
  const sim = createBallSim();
  sim.launch(plan);
  let peak = 0;
  let apexAtLanding = -1;
  let landed = false;
  let apexDuringRoll = -1;
  for (let f = 0; f < 4000 && (sim.phase === 'flight' || sim.phase === 'roll'); f += 1) {
    sim.step(1 / 60);
    assert.ok(sim.apexM >= peak, 'apex never decreases');
    peak = sim.apexM;
    if (!landed && sim.landed) {
      landed = true;
      apexAtLanding = sim.apexM;
    }
    if (sim.phase === 'roll') {
      if (apexDuringRoll < 0) apexDuringRoll = sim.apexM;
      assert.equal(sim.apexM, apexAtLanding, 'apex is frozen at its flight maximum through roll');
    }
  }
  assert.ok(landed);
  assert.ok(apexDuringRoll >= 0, 'the top shot actually rolls');
  close(apexAtLanding, exp.apex, 1e-6);
});

test('MISS launch never leaves the tee (no flight, zero distance/apex)', () => {
  const plan = solveLaunch(classifyOutcome(0, 0.96), 0, 0.96, throwingRng);
  const sim = createBallSim();
  sim.launch(plan);
  assert.equal(sim.phase, 'idle');
  for (let i = 0; i < 120; i += 1) sim.step(1 / 60);
  assert.equal(sim.phase, 'idle');
  assert.equal(sim.landed, false);
  assert.equal(sim.distanceM, 0);
  assert.equal(sim.apexM, 0);
  assert.equal(sim.lateralM, 0);
  assert.equal(sim.y, config.scene.ball.radiusM + config.scene.tee.heightM - config.scene.tee.seatDepthM);
});

test('trail sampling: fixed sim clock, frame-rate independent, ends at the resting position', () => {
  const plan = solveLaunch(classifyOutcome(0.75, 0), 0.75, 0, createRng(42));
  const runWithTrail = (dt: number) => {
    const trail = createTrailBuffer(config.anim.trail.points);
    const sim = createBallSim();
    sim.launch(plan, trail);
    assert.equal(trail.count, 1, 'launch pushes the tee point first');
    assert.equal(sim.phase, 'flight');
    let guard = 0;
    while ((sim.phase === 'flight' || sim.phase === 'roll') && guard < 20000) {
      sim.step(dt);
      guard += 1;
    }
    return { sim, trail, elapsed: guard * dt };
  };
  const a = runWithTrail(1 / 60);
  const b = runWithTrail(1 / 144);
  const c = runWithTrail(0.05);
  assert.equal(a.sim.phase, 'stopped');

  // The sampled trail is identical regardless of frame pacing (substep clock).
  assert.equal(a.trail.count, b.trail.count);
  assert.equal(a.trail.count, c.trail.count);
  const n = a.trail.count;
  for (let i = 0; i < n * 3; i += 1) {
    assert.equal(a.trail.positions[i], b.trail.positions[i], `trail byte ${i} matches across frame pacing`);
    assert.equal(a.trail.positions[i], c.trail.positions[i]);
  }

  // Last point = exact resting position; first point = tee position.
  assert.equal(a.trail.positions[0], 0);
  close(a.trail.positions[1]!, config.scene.tee.heightM - config.scene.tee.seatDepthM + config.scene.ball.radiusM, 1e-6);
  assert.equal(a.trail.positions[2], 0);
  // (the trail pool stores Float32, so compare at float32 precision)
  close(a.trail.positions[(n - 1) * 3]!, a.sim.x, 1e-6);
  close(a.trail.positions[(n - 1) * 3 + 1]!, a.sim.y, 1e-6);
  close(a.trail.positions[(n - 1) * 3 + 2]!, a.sim.z, 1e-6);

  // Pooled: never more than `anim.trail.points`; the count is ~total time × sampleHz + 1.
  assert.ok(n <= config.anim.trail.points);
  const exp = expectedFlight(plan);
  const totalSeconds = exp.tLand + (plan.rollDecel > 0 ? exp.landSpeed / plan.rollDecel : 0);
  const expectedCount = 1 + Math.min(config.anim.trail.points - 1, Math.floor(totalSeconds * config.anim.trail.sampleHz)) + 1;
  // (tee point + fixed-clock samples + the closing resting point, capped by the pool)
  assert.ok(Math.abs(n - Math.min(config.anim.trail.points, expectedCount)) <= 1, `trail count ${n} ≈ ${expectedCount}`);
  // A slice at 15 Hz over ~6.2 s fits inside the 96-point pool: the tee start is still in it.
  assert.equal(a.trail.positions[0], 0);

  // Downrange travel is monotone along the trail (−Z only gets more negative).
  for (let i = 1; i < n; i += 1) {
    assert.ok(a.trail.positions[i * 3 + 2]! <= a.trail.positions[(i - 1) * 3 + 2]!, 'trail always advances downrange');
  }

  // Longer flight: overflow keeps the newest `points` samples, ending at rest.
  const perfect = solveLaunch(classifyOutcome(0, 0), 0, 0, throwingRng);
  const big = createTrailBuffer(config.anim.trail.points);
  const simP = createBallSim();
  simP.launch(perfect, big);
  let guard = 0;
  while ((simP.phase === 'flight' || simP.phase === 'roll') && guard < 5000) {
    simP.step(1 / 60);
    guard += 1;
  }
  assert.equal(big.count, config.anim.trail.points);
  close(big.positions[(big.count - 1) * 3]!, simP.x, 1e-6);
  assert.ok(big.positions[5]! < 0, 'oldest pooled point is already downrange (−Z), not the tee (overflow trimmed it)');
  assert.ok(big.positions[4]! > big.positions[1]!, 'oldest pooled point is airborne above the tee height');

  // MISS never pushes anything into the trail.
  const missTrail = createTrailBuffer(config.anim.trail.points);
  const missSim = createBallSim();
  missSim.launch(solveLaunch(classifyOutcome(0, 0.96), 0, 0.96, throwingRng), missTrail);
  missSim.step(0.5);
  assert.equal(missTrail.count, 0);
});
