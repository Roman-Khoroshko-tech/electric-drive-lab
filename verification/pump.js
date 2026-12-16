// Контрольний випадок і виведення формул у PUMP.md.
import assert from 'node:assert/strict';
import {
  gridOmega as W, gridPeak as U, parameters, rated, modelVersion,
  slope, windingCurrents, lineCurrents,
} from '../src/motor/model.js';

const { statorResistance: Rs, rotorResistance: Rr, magnetizingInductance: M, pumpCoefficient: k } = parameters;
const Ls = M + parameters.statorLeakage;
const Lr = M + parameters.rotorLeakage;
const decay = Rr / Lr;
assert.equal(rated.polePairs, 1);

function root(f, lo, hi) {
  assert.ok(f(lo) < 0 && f(hi) > 0);
  for (let j = 0; j < 60; j++) {
    const mid = (lo + hi) / 2;
    if (f(mid) < 0) lo = mid;
    else hi = mid;
  }
  return hi;
}

function steady(w) {
  const d = W - w;
  const b = -d * M * Rr / (Rr ** 2 + (d * Lr) ** 2);
  const a = b * d * Lr / Rr; // Iᵣ / Iₛ = a + jb
  const re = Rs - W * M * b;
  const im = W * (Ls + M * a);
  const ix = U * re / (re ** 2 + im ** 2);
  const iy = -ix * im / re;
  const jx = a * ix - b * iy;
  const jy = a * iy + b * ix;
  const i2 = ix ** 2 + iy ** 2;
  return {
    imbalance: k * w ** 2 + 1.5 * M * b * i2,
    rx: M * ix + Lr * jx, ry: M * iy + Lr * jy,
    lineRms: Math.sqrt(1.5 * i2),
    removedJ: 0.75 * (Ls - M ** 2 / Lr) * i2,
    mutualFlux: M * Math.hypot(ix + jx, iy + jy),
  };
}

const w0 = root(w => steady(w).imbalance, 0.95 * W, W);
const before = steady(w0);
assert.ok(Math.abs(before.imbalance) < 1e-8);
const tau = (parameters.rotorInertia + parameters.loadInertia) / (k * w0);

function coast(t) {
  const w = w0 / (1 + t / tau);
  const angle = Math.atan2(before.ry, before.rx) + w0 * tau * Math.log1p(t / tau);
  const flux = Math.hypot(before.rx, before.ry) * Math.exp(-decay * t);
  const x = flux * Math.cos(angle);
  const y = flux * Math.sin(angle);
  return {
    state: [x * M / Lr, y * M / Lr, x, y, w],
    emfPeak: flux * M / Lr * Math.hypot(w, decay),
    emfAngle: angle + Math.atan2(w, -decay),
  };
}

const error = t => W * t - coast(t).emfAngle - Math.PI;
const time = root(error, 0, 0.2);
assert.ok(Math.abs(error(time)) < 1e-10);
const closing = coast(time);
assert.ok(Math.hypot(...windingCurrents(closing.state).slice(0, 2)) < 1e-9);

function run(initial, steps) {
  const dt = 1 / (rated.frequency * steps);
  let state = initial;
  let peak = 0, peakTime = 0, mutualFlux = 0;
  const sum = [0, 0, 0];
  for (let i = 0; i <= 2 * rated.frequency * steps; i++) {
    const t = i * dt;
    const [x, y, u, v] = windingCurrents(state);
    mutualFlux = Math.max(mutualFlux, M * Math.hypot(x + u, y + v));
    lineCurrents(x, y).forEach((value, phase) => {
      if (Math.abs(value) > peak) {
        peak = Math.abs(value);
        peakTime = t;
      }
      if (i <= steps) sum[phase] += value ** 2 * (i === 0 || i === steps ? 0.5 : 1);
    });
    if (i === 2 * rated.frequency * steps) break;
    const add = (d, h) => state.map((s, j) => s + h * d[j]);
    const phase = W * time;
    const a = slope(state, t, phase);
    const b = slope(add(a, dt / 2), t + dt / 2, phase);
    const c = slope(add(b, dt / 2), t + dt / 2, phase);
    const d = slope(add(c, dt), t + dt, phase);
    state = add(a.map((x, j) => x + 2 * b[j] + 2 * c[j] + d[j]), dt / 6);
  }
  return { dt, peak, peakTime, rms: Math.sqrt(Math.max(...sum) / steps), mutualFlux };
}

console.log({ modelVersion, parameters, rated, w0, before, tau, opening: coast(0), time, closing });
for (const [name, state] of [['DOL', [0, 0, 0, 0, 0]], ['pump', closing.state]]) {
  const coarse = run(state, 400);
  const fine = run(state, 800);
  console.log(name, { coarse, fine });
  for (const key of ['peak', 'rms']) assert.ok(Math.abs(coarse[key] - fine[key]) < 0.01);
  const expected = name === 'DOL' ? [150.12745, 96.11045] : [200.40480, 111.15120];
  assert.ok(Math.abs(fine.peak - expected[0]) < 0.01 && Math.abs(fine.rms - expected[1]) < 0.01);
}
