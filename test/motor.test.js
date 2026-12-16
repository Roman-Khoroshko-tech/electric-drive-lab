import assert from 'node:assert/strict';
import test from 'node:test';
import {
  coastAt, duration, gridOmega, gridPeak, initialState, lineCurrents, parameters,
  rated, simulate, slope, windingCurrents, wrapAngle,
} from '../src/motor/model.js';

function near(actual, expected, tolerance) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected} ± ${tolerance}`);
}

const phaseDifference = (t, coastTime) => gridOmega * t - coastAt(t, coastTime).voltageAngle;

function opposedTime() {
  let lower = 0.075;
  let upper = 0.1;
  for (let i = 0; i < 45; i++) {
    const mid = (lower + upper) / 2;
    if (phaseDifference(mid, 0.65) < Math.PI) lower = mid;
    else upper = mid;
  }
  return (lower + upper) / 2;
}

test('Вибіг лінійний, а потокозчеплення згасає експоненційно', () => {
  const half = coastAt(0.325, 0.65);
  const initial = coastAt(0, 0.65);
  near(half.rpm, 1460, 1e-10);
  near(half.flux / initial.flux, Math.exp(-2.04 * 0.325 / 0.4877), 1e-12);
  near(initial.peak / gridPeak, 0.86, 1e-12);
  near(initial.voltageAngle, 0, 1e-12);
  near(Math.abs(wrapAngle(phaseDifference(opposedTime(), 0.65))), Math.PI, 1e-10);
  assert.equal(coastAt(0.65, 0.65).rpm, 0);
  assert.equal(coastAt(0.9, 0.65).rpm, 0);
});

test('ЕРС є похідною потокозчеплення до, у момент і після зупинки', () => {
  const components = time => {
    const { flux, theta } = coastAt(time, 0.65);
    return [flux * Math.cos(theta), flux * Math.sin(theta)];
  };
  for (const time of [0.03, 0.2, 0.65, 0.9]) {
    const dt = 1e-7;
    const plus = components(time + dt);
    const minus = components(time - dt);
    const state = coastAt(time, 0.65);
    near((plus[0] - minus[0]) / (2 * dt), state.peak * Math.cos(state.voltageAngle), 1e-5);
    near((plus[1] - minus[1]) / (2 * dt), state.peak * Math.sin(state.voltageAngle), 1e-5);
  }
});

test('Перенесено потоки й швидкість за нульового струму статора перед замиканням', () => {
  for (const t of [0, 0.2, 0.65, 0.8]) {
    const state = initialState(t, 0.65, false);
    const [a, b] = windingCurrents(state);
    near(a, 0, 1e-12);
    near(b, 0, 1e-12);
    assert.equal(state[4], coastAt(t, 0.65).speed);
  }
  assert.deepEqual(initialState(0, 0.65, true), [0, 0, 0, 0, 0]);
});

test('Перетворення струмів Δ зберігає напрямки та нульову суму', () => {
  assert.deepEqual(lineCurrents(2, 0).map(x => x + 0), [3, -3, 0]);
  const [i1, i2, i3] = lineCurrents(0, 2 / Math.sqrt(3));
  near(i1, 1, 1e-12);
  near(i2, 1, 1e-12);
  near(i3, -2, 1e-12);
});

test('Розмагнічений стан зберігає швидкість ротора та фазу джерела', () => {
  const inputs = { coastTime: 5, closeTime: 4.503 };
  const moving = simulate({ ...inputs, demagnetized: true });
  const natural = simulate(inputs);
  assert.deepEqual(moving.initial.slice(0, 4), [0, 0, 0, 0]);
  assert.notEqual(natural.initial[0], 0);
  near(moving.rpm[0], coastAt(inputs.closeTime, inputs.coastTime).rpm, 1e-10);
  assert.ok(moving.rpm[0] > 0);
  near(moving.configuration.gridPhase, gridOmega * inputs.closeTime, 1e-12);
  assert.deepEqual(moving.current.map(values => values[0] + 0), [0, 0, 0]);
  assert.equal(moving.torque[0], 0);
});

test('Миттєва потужність мережі дорівнює зміні енергії, втратам і потужності насоса', () => {
  const state = [0.8, 1.2, 1.05, 1.1, 200];
  const time = 0.003;
  const phase = 0.2;
  const [a, b, c, d] = windingCurrents(state);
  const [da, db, dc, dd, dw] = slope(state, time, phase);
  const w = state[4];
  const angle = phase + gridOmega * time;
  const source = 1.5 * gridPeak * (Math.cos(angle) * a + Math.sin(angle) * b);
  const { statorResistance, rotorResistance, rotorInertia, loadInertia, pumpCoefficient } = parameters;
  const copper = 1.5 * (statorResistance * (a ** 2 + b ** 2) + rotorResistance * (c ** 2 + d ** 2));
  const magnetic = 1.5 * (a * da + b * db + c * dc + d * dd);
  const kinetic = (rotorInertia + loadInertia) * w * dw;
  near(source, copper + magnetic + kinetic + pumpCoefficient * Math.abs(w) ** 3, 1e-8);
});

test('Прямий пуск за цілої кількості періодів має ту саму фазу, нульові початкові умови й метрики з відліків', () => {
  const direct = simulate({ fromRest: true });
  const reference = simulate({ fromRest: true, coastTime: 3, closeTime: 1.7 });
  direct.rms.forEach((value, i) => near(value, reference.rms[i], 1e-9));
  assert.deepEqual(direct.initial, [0, 0, 0, 0, 0]);
  const steps = direct.configuration.stepsPerCycle;
  for (const [cycle, rms] of direct.rms.entries()) {
    const byLine = direct.current.map(samples => {
      const segment = samples.slice(steps * cycle, steps * (cycle + 1) + 1);
      const integral = segment.reduce((sum, value, i) => sum + value ** 2 *
        (i === 0 || i === segment.length - 1 ? 0.5 : 1), 0);
      return Math.sqrt(integral / steps);
    });
    near(rms, Math.max(...byLine), 1e-10);
  }
  near(direct.rpm.at(-1), 2920.1061, 0.01);
  assert.equal(direct.peaks.maxTorque, direct.torque[Math.round(direct.peaks.maxTorqueTime / direct.step)]);
  assert.equal(direct.peaks.minTorque, direct.torque[Math.round(direct.peaks.minTorqueTime / direct.step)]);
});

test('RK4 сходиться на типових і граничних сценаріях, без стрибка швидкості й небалансу ліній', () => {
  const scenarios = [
    { fromRest: true },
    { coastTime: 0.03, closeTime: 0.02 },
    { coastTime: 0.1, closeTime: 0.05 },
    { coastTime: 0.1, closeTime: 0.2 },
    { coastTime: 0.65, closeTime: 0 },
    { coastTime: 0.65, closeTime: 0.0876 },
    { coastTime: 0.65, closeTime: opposedTime() },
    { coastTime: 0.65, closeTime: 0.2 },
    { coastTime: 3, closeTime: 0.2 },
    { coastTime: 3, closeTime: 3.7 },
    { coastTime: 5, closeTime: 6.3 },
  ];
  for (const inputs of scenarios) {
    const result = simulate(inputs);
    const refined = simulate({ ...inputs, stepsPerCycle: 400 });
    const firstRpm = inputs.fromRest ? 0 : coastAt(inputs.closeTime, inputs.coastTime).rpm;
    near(result.rpm[0], firstRpm, 1e-10);
    near((result.rpm.length - 1) * result.step, duration, 1e-10);
    near(result.rpm.at(-1), result.rpm.at(-201), 0.1);
    for (const [name, coarse] of Object.entries(result.peaks)) {
      const tolerance = name.endsWith('Time') ? 0.0002 : Math.max(1, Math.abs(coarse)) * 0.005;
      near(refined.peaks[name], coarse, tolerance);
    }
    result.rms.forEach((rms, i) => near(refined.rms[i], rms, rms * 0.005));
    near(result.rpm.at(-1), refined.rpm.at(-1), rated.rpm * 0.005);
    const [i1, i2, i3] = result.current;
    for (const [i, value] of i1.entries()) near(value + i2[i] + i3[i], 0, 1e-10);
    for (const values of [...result.current, result.torque, result.load, result.rpm]) {
      assert.ok(values.every(Number.isFinite), JSON.stringify(inputs));
    }
  }
});

test('Розрахунок відхиляє некоректну конфігурацію', () => {
  for (const options of [{ closeTime: -1 }, { coastTime: 0 }, { closeTime: NaN }, { stepsPerCycle: 0 }]) {
    assert.throws(() => simulate(options), RangeError);
  }
});

test('Прямий пуск має ту саму фазу, що й повторне включення, незалежно від залишкового поля', () => {
  const closeTime = 0.495;
  const moving = simulate({ closeTime });
  const direct = simulate({ fromRest: true, closeTime });
  const stopped = simulate({ coastTime: 0.1, closeTime, demagnetized: true });
  assert.equal(direct.configuration.gridPhase, moving.configuration.gridPhase);
  assert.deepEqual(stopped.current, direct.current);
  near(direct.peaks.current, 145.58881, 0.001);
  assert.ok(moving.peaks.current > direct.peaks.current);
  assert.ok(moving.peaks.current < simulate({ fromRest: true }).peaks.current);
});

test('У протифазі пік може перевищити прямий пуск навіть за меншого RMS першого періоду', () => {
  for (const [closeTime, largerRms] of [[opposedTime(), true], [0.1832103, false]]) {
    near(Math.abs(wrapAngle(phaseDifference(closeTime, 0.65))), Math.PI, 1e-6);
    const moving = simulate({ closeTime });
    const direct = simulate({ fromRest: true, closeTime });
    assert.ok(moving.peaks.current > direct.peaks.current);
    assert.equal(moving.rms[0] > direct.rms[0], largerRms);
    if (largerRms) {
      near(moving.peaks.current, 205.00221, 0.001);
      near(direct.peaks.current, 148.76458, 0.001);
    }
  }
});

test('Між відліками 100 мкс є локальний пік, який відтворюється на 50 та 25 мкс', () => {
  const [coarse, medium, fine] = [200, 400, 800].map(stepsPerCycle => simulate({ closeTime: 0.091, stepsPerCycle }));
  near(fine.peaks.currentTime, 0.00705, 1e-12);
  near(fine.peaks.current, Math.abs(fine.current[2][282]), 1e-9);
  near(medium.peaks.current, fine.peaks.current, 1e-6);
  near(fine.peaks.current - coarse.peaks.current, 0.01325, 0.0001);
});

test('Усталений струм при нерухомому роторі відповідає комплексному опору обмотки Δ', () => {
  const { rotorResistance: rr, statorResistance: rs, magnetizingInductance: m } = parameters;
  const xr = gridOmega * (m + parameters.rotorLeakage);
  const xs = gridOmega * (m + parameters.statorLeakage);
  const factor = (gridOmega * m) ** 2 / (rr ** 2 + xr ** 2);
  const r = rs + factor * rr, x = xs - factor * xr;
  const ix = gridPeak * r / (r ** 2 + x ** 2), iy = -ix * x / r;
  const scale = m * rr / (rr ** 2 + xr ** 2);
  const state = [-rs * iy / gridOmega, (rs * ix - gridPeak) / gridOmega,
    scale * (rr * ix + xr * iy), scale * (rr * iy - xr * ix), 0];
  const derivative = slope(state, 0, 0);
  for (const j of [0, 2]) {
    near(derivative[j], -gridOmega * state[j + 1], 1e-9);
    near(derivative[j + 1], gridOmega * state[j], 1e-9);
  }
  const [a, b] = windingCurrents(state);
  const rms = Math.hypot(...lineCurrents(a, b)) / Math.sqrt(3);
  near(rms, Math.sqrt(3) * rated.voltage / Math.hypot(r, x), 1e-9);
  near(rms, 91.116814, 1e-6);
});
