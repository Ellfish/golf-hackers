import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config.ts';
import { classifyOutcome, resolveZoneFixture, zoneFixtures } from '../src/systems/impact-model.ts';

/**
 * M3 classification half of the impact model (PLAN §6.1 + §6.2), pinned in the
 * repo from M4 onward: zone fixtures, ring/band boundaries (open item #9),
 * precedence (MISS > SHANK > TOP > CHUNK > HOOK > SLICE > GOOD > PERFECT),
 * dominant-flaw fallback, severity domains (incl. the top→miss and slice→shank
 * cutoffs) and table interpolation.
 */

const club = config.clubs.find((c) => c.id === config.activeClubId) ?? config.clubs[0]!;
const APPROX = 4; // digits for boundary-endpoint checks

function close(actual: number, expected: number, digits = APPROX, msg?: string): void {
  assert.ok(
    Math.abs(actual - expected) < 0.5 * 10 ** -digits,
    msg ?? `expected ${actual} ≈ ${expected} (±${0.5 * 10 ** -digits})`,
  );
}

test('every ?zone= fixture classifies to its declared region and label', () => {
  assert.equal(zoneFixtures.length, 12);
  for (const fixture of zoneFixtures) {
    const outcome = classifyOutcome(fixture.x, fixture.y);
    assert.equal(outcome.region, fixture.region, `${fixture.name}: region`);
    assert.equal(outcome.label, fixture.label, `${fixture.name}: label`);
    const resolved = resolveZoneFixture(fixture.name);
    assert.equal(resolved?.name, fixture.name, `${fixture.name}: resolves by region name`);
  }
  // Label aliases map to a fixture that produces that label.
  for (const label of ['perfect', 'good', 'top', 'chunk', 'slice', 'hook', 'shank', 'miss'] as const) {
    const fixture = resolveZoneFixture(label);
    assert.ok(fixture !== null, `label alias ${label} resolves`);
    assert.equal(classifyOutcome(fixture.x, fixture.y).label, fixture.label);
  }
  assert.equal(resolveZoneFixture('high-face')?.name, 'highface');
  assert.equal(resolveZoneFixture('nope'), null);
});

test('rings use ≤ and bands use strict > / < (open item #9)', () => {
  // Perfect ring: r = 8.0% exactly is PERFECT; just outside is GOOD.
  assert.equal(classifyOutcome(0.08, 0).region, 'perfect');
  assert.equal(classifyOutcome(0, 0.08).region, 'perfect');
  assert.equal(classifyOutcome(0.0801, 0).region, 'good');
  assert.equal(classifyOutcome(-0.08, 0).region, 'perfect'); // rings are radial

  // Good ring: r = 36.4% exactly is GOOD; just outside is the dominant flaw.
  assert.equal(classifyOutcome(0.364, 0).region, 'good');
  assert.equal(classifyOutcome(0.36399, 0).region, 'good');
  assert.equal(classifyOutcome(0.3641, 0).region, 'heel');
  assert.equal(classifyOutcome(0, 0.3641).region, 'thin');
  assert.equal(classifyOutcome(0, -0.3641).region, 'highFace');
  assert.equal(classifyOutcome(-0.3641, 0).region, 'toe');

  // Top band: y = 70.0% exactly is NOT in the band (falls through to thin).
  assert.equal(classifyOutcome(0, 0.7).region, 'thin');
  assert.equal(classifyOutcome(0, 0.7001).region, 'top');
  // Miss band: y = 92.0% exactly is still TOP; beyond is MISS.
  assert.equal(classifyOutcome(0, 0.92).region, 'top');
  assert.equal(classifyOutcome(0, 0.9201).region, 'miss');

  // Chunk band: y < −85%.
  assert.equal(classifyOutcome(0, -0.85).region, 'highFace');
  assert.equal(classifyOutcome(0, -0.8501).region, 'chunk');

  // Slice band: x > 62%; shank band: x > 88% (88.0 exactly is still SLICE).
  assert.equal(classifyOutcome(0.62, 0).region, 'heel');
  assert.equal(classifyOutcome(0.6201, 0).region, 'slice');
  assert.equal(classifyOutcome(0.88, 0).region, 'slice');
  assert.equal(classifyOutcome(0.8801, 0).region, 'shank');

  // Hook band: x < −62%.
  assert.equal(classifyOutcome(-0.62, 0).region, 'toe');
  assert.equal(classifyOutcome(-0.6201, 0).region, 'hook');
});

test('band precedence: MISS > SHANK > TOP > CHUNK > HOOK > SLICE', () => {
  // Inside the unit circle the bands are geometrically disjoint with the default
  // zones, so the precedence is exercised with points outside it (safety net).
  assert.equal(classifyOutcome(0.95, 0.95).region, 'miss'); // MISS beats SHANK + TOP
  assert.equal(classifyOutcome(0.9, 0.8).region, 'shank'); // SHANK beats TOP + SLICE
  assert.equal(classifyOutcome(0.7, 0.72).region, 'top'); // TOP beats SLICE (+ HOOK)
  assert.equal(classifyOutcome(0.7, -0.9).region, 'chunk'); // CHUNK beats SLICE + HOOK
  assert.equal(classifyOutcome(-0.7, 0.75).region, 'top'); // TOP beats HOOK
  assert.equal(classifyOutcome(-0.7, -0.9).region, 'chunk'); // CHUNK beats HOOK
  assert.equal(classifyOutcome(0.3, 0.3).region, 'heel'); // no band; |y| = |x| is not > ⇒ horizontal flaw
});

test('dominant-flaw fallback outside the good ring', () => {
  assert.equal(classifyOutcome(0.2, 0.35).label, 'TOP'); // thin
  assert.equal(classifyOutcome(0.2, -0.35).label, 'CHUNK'); // highFace
  assert.equal(classifyOutcome(0.4, -0.1).label, 'SLICE'); // heel
  assert.equal(classifyOutcome(-0.4, 0.1).label, 'HOOK'); // toe
  assert.equal(classifyOutcome(-0.35, -0.35).region, 'toe'); // tie ⇒ horizontal, x < 0 ⇒ toe
  assert.equal(classifyOutcome(0.35, 0.35).region, 'heel');
});

test('region table endpoints: entry (severity 0) and worst (severity 1) values are reachable', () => {
  const eps = 0.0001;

  // PERFECT / MISS are flat.
  let o = classifyOutcome(0, 0);
  assert.deepEqual([o.region, o.severity, o.carryPct, o.apexPct], ['perfect', 0, 100, 100]);
  close(o.carryM, club.maxCarryM);
  close(o.apexM, club.maxApexM);
  o = classifyOutcome(0, 0.96);
  assert.deepEqual([o.region, o.severity, o.carryPct, o.apexPct], ['miss', 0, 0, 0]);

  // GOOD: sweet-spot edge (100/100) → good-ring edge (84/88).
  o = classifyOutcome(0.08 + eps, 0);
  assert.equal(o.region, 'good');
  close(o.carryPct, 100, 3);
  close(o.apexPct, 100, 3);
  o = classifyOutcome(0.364 - eps, 0);
  close(o.carryPct, 84, 3);
  close(o.apexPct, 88, 3);

  // THIN: 85/75 at the good ring → 55/45 at the top-band entry.
  o = classifyOutcome(0, 0.364 + eps);
  assert.equal(o.region, 'thin');
  close(o.carryPct, 85, 3);
  close(o.apexPct, 75, 3);
  o = classifyOutcome(0, 0.7 - eps);
  close(o.carryPct, 55, 3);
  close(o.apexPct, 45, 3);

  // TOP: 35/8 at band entry → 12/2 at the MISS threshold (M3 review ruling).
  o = classifyOutcome(0, 0.7 + eps);
  assert.equal(o.region, 'top');
  close(o.carryPct, 35, 3);
  close(o.apexPct, 8, 3);
  o = classifyOutcome(0, 0.92 - eps);
  close(o.carryPct, 12, 3);
  close(o.apexPct, 2, 3);
  assert.ok(o.severity > 0.99, `top severity reaches ~1 at the miss cutoff (got ${o.severity})`);

  // HIGH-FACE: 85/100 at the good ring → 55/115 at the chunk-band entry.
  o = classifyOutcome(0, -(0.364 + eps));
  assert.equal(o.region, 'highFace');
  close(o.carryPct, 85, 3);
  close(o.apexPct, 100, 3);
  o = classifyOutcome(0, -(0.85 - eps));
  close(o.carryPct, 55, 3);
  close(o.apexPct, 115, 3);

  // CHUNK: 18/35 at band entry → 5/2 at the geometric rim.
  o = classifyOutcome(0, -(0.85 + eps));
  assert.equal(o.region, 'chunk');
  close(o.carryPct, 18, 3);
  close(o.apexPct, 35, 3);
  o = classifyOutcome(0, -1);
  close(o.carryPct, 5);
  close(o.apexPct, 2);
  assert.equal(o.severity, 1);

  // HEEL: 85/95 at the good ring → 65/85 at the slice-band entry.
  o = classifyOutcome(0.364 + eps, 0);
  assert.equal(o.region, 'heel');
  close(o.carryPct, 85, 3);
  close(o.apexPct, 95, 3);
  o = classifyOutcome(0.62 - eps, 0);
  close(o.carryPct, 65, 3);
  close(o.apexPct, 85, 3);

  // SLICE: 65/90 at band entry → 45/75 at the SHANK threshold (M3 review ruling).
  o = classifyOutcome(0.62 + eps, 0);
  assert.equal(o.region, 'slice');
  close(o.carryPct, 65, 3);
  close(o.apexPct, 90, 3);
  o = classifyOutcome(0.88 - eps, 0);
  close(o.carryPct, 45, 3);
  close(o.apexPct, 75, 3);
  assert.ok(o.severity > 0.99, `slice severity reaches ~1 at the shank cutoff (got ${o.severity})`);

  // SHANK: 20/15 at band entry → 8/5 at the rim.
  o = classifyOutcome(0.88 + eps, 0);
  assert.equal(o.region, 'shank');
  close(o.carryPct, 20, 3);
  close(o.apexPct, 15, 3);
  o = classifyOutcome(1, 0);
  close(o.carryPct, 8);
  close(o.apexPct, 5);
  assert.equal(o.severity, 1);

  // TOE: 88/100 at the good ring → 70/90 at the hook-band entry.
  o = classifyOutcome(-(0.364 + eps), 0);
  assert.equal(o.region, 'toe');
  close(o.carryPct, 88, 3);
  close(o.apexPct, 100, 3);
  o = classifyOutcome(-(0.62 - eps), 0);
  close(o.carryPct, 70, 3);
  close(o.apexPct, 90, 3);

  // HOOK: 70/95 at band entry → 50/80 at the rim.
  o = classifyOutcome(-(0.62 + eps), 0);
  assert.equal(o.region, 'hook');
  close(o.carryPct, 70, 3);
  close(o.apexPct, 95, 3);
  o = classifyOutcome(-1, 0);
  close(o.carryPct, 50);
  close(o.apexPct, 80);
  assert.equal(o.severity, 1);
});

test('severity interpolates through smoothstep and metres follow the active club', () => {
  // HEEL domain 0.364 → 0.62; midpoint 0.492 ⇒ raw progress 0.5 ⇒ smoothstep 0.5.
  const o = classifyOutcome(0.492, 0);
  assert.equal(o.region, 'heel');
  close(o.severity, 0.5, 6);
  close(o.carryPct, 75, 6); // 85 → 65
  close(o.apexPct, 90, 6); // 95 → 85
  close(o.carryM, (club.maxCarryM * 75) / 100, 6);
  close(o.apexM, (club.maxApexM * 90) / 100, 6);

  // Quarter point of the TOP domain (0.70 → 0.92): raw 0.25 ⇒ smoothstep 0.15625.
  const t = classifyOutcome(0, 0.7 + 0.22 * 0.25);
  close(t.severity, 0.15625, 6);
  close(t.carryPct, 35 + (12 - 35) * 0.15625, 6);
  close(t.apexPct, 8 + (2 - 8) * 0.15625, 6);

  // Monotone: carry and apex fall as severity grows inside each graded region.
  const ys = [0.365, 0.45, 0.55, 0.65, 0.69];
  let prev = Infinity;
  for (const y of ys) {
    const v = classifyOutcome(0, y).carryPct;
    assert.ok(v <= prev, 'thin carry falls with severity');
    prev = v;
  }
  const xs = [0.365, 0.45, 0.55, 0.61];
  prev = Infinity;
  for (const x of xs) {
    const v = classifyOutcome(x, 0).apexPct;
    assert.ok(v <= prev, 'heel apex falls with severity');
    prev = v;
  }
});
