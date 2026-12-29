import { test } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config.ts';
import { createCounters } from '../src/systems/counters.ts';
import { createTrailBuffer } from '../src/systems/trail.ts';

/**
 * M4 UI math: damped whole-metre counters with a latched apex (open item #17)
 * and the pooled trail buffer (PLAN §8).
 */

const LERP = config.anim.counterLerp;

test('counters damp toward the targets with 1 − e^(−k·dt) and show whole metres', () => {
  const c = createCounters(8);
  c.update(10, 10, 0.1);
  const expected = 10 * (1 - Math.exp(-8 * 0.1));
  assert.ok(Math.abs(c.distanceM - expected) < 1e-12, `one damped step (${c.distanceM} vs ${expected})`);
  assert.ok(Math.abs(c.apexM - expected) < 1e-12);
  // 5.51 → whole metres 6; the change flags fire on the transition only.
  assert.equal(c.distanceInt, 6);
  assert.equal(c.apexInt, 6);
  assert.equal(c.distanceChanged, true);
  assert.equal(c.apexChanged, true);
  c.update(10, 10, 0); // no time passes ⇒ displayed integers unchanged
  assert.equal(c.distanceChanged, false);
  assert.equal(c.apexChanged, false);

  // Damped counter is frame-rate independent: 1 s at 60 fps == 1 s at 144 fps.
  const a = createCounters(LERP);
  const b = createCounters(LERP);
  for (let i = 0; i < 60; i += 1) a.update(50, 20, 1 / 60);
  for (let i = 0; i < 144; i += 1) b.update(50, 20, 1 / 144);
  assert.ok(Math.abs(a.distanceM - b.distanceM) < 1e-9);
  assert.ok(Math.abs(a.apexM - b.apexM) < 1e-9);
  assert.equal(a.distanceInt, b.distanceInt);
  assert.equal(a.apexInt, b.apexInt);
});

test('distance counts up monotonically and converges on the final whole metre', () => {
  const c = createCounters(LERP);
  let last = 0;
  // 5 s: 4.8 s flight (carry grows 0 → 160, easing in) + 0.2 s of roll (160 → 182).
  for (let i = 1; i <= 300; i += 1) {
    const t = i / 60;
    let target: number;
    if (t <= 4.8) {
      const u = t / 4.8;
      target = 160 * u * u;
    } else if (t <= 5.8) {
      target = 160 + 22 * (t - 4.8);
    } else {
      target = 182;
    }
    c.update(target, 25 * Math.min(1, t / 2.4), 1 / 60);
    assert.ok(c.distanceInt >= last, 'displayed distance never decreases');
    last = c.distanceInt;
  }
  // Hold 2.2 s at the frozen final numbers: the damped display settles on 182 m.
  for (let i = 0; i < 132; i += 1) {
    c.update(182, 25, 1 / 60);
    assert.ok(c.distanceInt >= last, 'displayed distance never decreases while settling');
    last = c.distanceInt;
  }
  assert.equal(c.distanceInt, 182);
  assert.equal(c.apexInt, 25);
});

test('apex latches at its maximum and never animates back down', () => {
  const c = createCounters(LERP);
  // Fly up: latched apex climbs 0 → 30, distance 0 → 150.
  for (let i = 0; i < 360; i += 1) {
    const t = i / 60;
    const apex = t < 2.5 ? 30 * (1 - (1 - t / 2.5) ** 2) : 30;
    c.update(150 * Math.min(1, t / 5), apex, 1 / 60);
  }
  assert.equal(c.apexInt, 30);
  assert.equal(c.distanceInt, 150);

  // Land + roll: the live apex target is gone (0), the latched apex stays 30,
  // and even a bogus smaller "latched" input can never pull the display down.
  let lastApex = c.apexInt;
  for (let i = 0; i < 180; i += 1) {
    c.update(150, 0, 1 / 60);
    assert.ok(c.apexInt >= lastApex, 'apex display never decreases after the target drops');
    lastApex = c.apexInt;
  }
  assert.equal(c.apexInt, 30);
  // Apex display itself is the damped value approaching the latched max.
  assert.ok(Math.abs(c.apexM - 30) < 1e-6);

  // A bigger apex target still wins; the latch is a running maximum.
  const d = createCounters(LERP);
  for (let i = 0; i < 200; i += 1) d.update(100, 40, 1 / 60);
  assert.equal(d.apexInt, 40);
  for (let i = 0; i < 200; i += 1) d.update(100, 12, 1 / 60);
  assert.equal(d.apexInt, 40, 'smaller latched input ignored');
  assert.ok(d.apexM >= 39.999, 'display stays at the peak');
});

test('reset zeroes everything (READY); sub-metre targets read 0 m', () => {
  const c = createCounters(LERP);
  c.update(0.4, 0.2, 10); // 0.4 → 0 m, 0.2 → 0 m: no change flags after reset
  assert.equal(c.distanceInt, 0);
  assert.equal(c.apexInt, 0);
  assert.equal(c.distanceChanged, false);
  assert.equal(c.apexChanged, false);

  for (let i = 0; i < 120; i += 1) c.update(120, 30, 1 / 60);
  assert.equal(c.distanceInt, 120);
  assert.equal(c.apexInt, 30);

  c.reset();
  assert.equal(c.distanceM, 0);
  assert.equal(c.apexM, 0);
  assert.equal(c.distanceInt, 0);
  assert.equal(c.apexInt, 0);
  // After reset the old targets are forgotten (no ghost latch).
  c.update(5, 2, 10);
  assert.equal(c.distanceInt, 5);
  assert.equal(c.apexInt, 2);
});

test('trail buffer keeps the last N ball positions in order, allocation-free pushes', () => {
  const points = config.anim.trail.points;
  const trail = createTrailBuffer(points);
  assert.equal(trail.capacity, points);
  assert.equal(trail.count, 0);

  // Partial fill.
  for (let i = 1; i <= 5; i += 1) trail.push(i, i * 2, -i);
  assert.equal(trail.count, 5);
  assert.deepEqual(Array.from(trail.positions.subarray(0, 15)), [
    1, 2, -1, 2, 4, -2, 3, 6, -3, 4, 8, -4, 5, 10, -5,
  ]);

  // Reset empties the buffer and restarts packing at the front.
  trail.reset();
  assert.equal(trail.count, 0);
  trail.push(7, 8, 9);
  assert.equal(trail.count, 1);
  assert.deepEqual(Array.from(trail.positions.subarray(0, 3)), [7, 8, 9]);

  // Overflow: only the last `points` positions survive, oldest → newest.
  trail.reset();
  for (let i = 0; i < points + 20; i += 1) trail.push(i, i * 10, -i);
  assert.equal(trail.count, points);
  const count = trail.count;
  for (let i = 0; i < count; i += 1) {
    const expected = points + 20 - count + i; // 20 was dropped
    assert.equal(trail.positions[i * 3], expected, `x of point ${i}`);
    assert.equal(trail.positions[i * 3 + 1], expected * 10);
    assert.equal(trail.positions[i * 3 + 2], -expected);
  }
  // The newest point is the last one pushed (the buffer is a true ring of the last N).
  const last = points + 20 - 1;
  assert.equal(trail.positions[(count - 1) * 3], last);
  // The backing array is reused (no reallocation per push).
  const ref = trail.positions;
  trail.push(1, 2, 3);
  assert.equal(trail.positions, ref);
});
