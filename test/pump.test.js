import assert from 'node:assert/strict';
import test from 'node:test';
import { coastAt, closingVoltage, simulate, slope, windingCurrents } from '../src/motor/model.js';

// Незалежні параметри оберненої Γ-схеми з docs/models/MOTOR_RECLOSE.md.
const W = 100 * Math.PI, U = 400 * Math.SQRT2;
const Rs = 2.2, R = 2.04 * (0.4775 / 0.4877) ** 2, lambda = 2.04 / 0.4877;
const L = 0.4877 - 0.4775 ** 2 / 0.4877, J = 0.01858, k = 17.9867 / 305.7817 ** 2;

function operatingPoint(w) {
  const d = W - w;
  const a = R * lambda / (lambda ** 2 + d ** 2), b = -a * d / lambda;
  const r = Rs - W * b, x = W * (L + a);
  const g = U / (r * r + x * x);
  return { fx: g * (a * r + b * x), fy: g * (b * r - a * x), torque: -1.5 * b * g * U };
}

function pumpState(t) {
  let w = 306;
  for (let i = 0; i < 6; i++) {
    const { torque } = operatingPoint(w);
    const derivative = (operatingPoint(w + 1e-5).torque - torque) / 1e-5;
    w -= (torque - k * w ** 2) / (derivative - 2 * k * w);
  }
  const { fx, fy, torque } = operatingPoint(w);
  assert.ok(Math.abs(torque - k * w ** 2) < 1e-9);
  const ratio = 1 + k * w * t / J;
  const angle = J / k * Math.log(ratio);
  const c = Math.exp(-lambda * t) * Math.cos(angle), s = Math.exp(-lambda * t) * Math.sin(angle);
  return [fx * c - fy * s, fx * s + fy * c, w / ratio];
}

// Ряди для i, F, ω, U. Коефіцієнти вже містять відповідний степінь h.
function advanceTaylor([ix, iy, fx, fy, w, ux, uy], h) {
  const terms = [[ix, iy, fx, fy, w, ux, uy]];
  for (let n = 0; n < 10; n++) {
    const [a, b, x, y, , u, v] = terms[n];
    let dx = R * a - lambda * x, dy = R * b - lambda * y, torque = 0;
    for (let i = 0; i <= n; i++) {
      const [, , X, Y, speed] = terms[i];
      const [A, B, , , other] = terms[n - i];
      dx -= speed * terms[n - i][3];
      dy += speed * terms[n - i][2];
      torque += 1.5 * (X * B - Y * A) - k * speed * other;
    }
    const derivatives = [(u - Rs * a - dx) / L, (v - Rs * b - dy) / L, dx, dy, torque / J, -W * v, W * u];
    terms.push(derivatives.map(d => h * d / (n + 1)));
  }
  return terms[0].map((_, j) => terms.reduceRight((sum, term) => sum + term[j], 0));
}

test('Насосний вибіг і замикання збігаються з оберненою Γ-схемою та рядом Тейлора', t => {
  for (const [closeTime, fromRest] of [[0, false], [0.07660246089890548, false], [0.2, false], [0.2, true],
    [0.0908, false], [0.0908, true]]) {
    const result = simulate({ coastLaw: 'pump', closeTime, fromRest });
    const initial = fromRest ? [0, 0, 0] : pumpState(closeTime);
    let state = [0, 0, ...initial, U * Math.cos(W * closeTime), U * Math.sin(W * closeTime)];
    let currentError = 0, torqueError = 0, rpmError = 0;
    for (let j = 0; j <= 20000; j++) {
      const [a, b, x, y, w] = state;
      assert.ok(w >= 0);
      const winding = [a, (Math.sqrt(3) * b - a) / 2, (-Math.sqrt(3) * b - a) / 2];
      for (let l = 0; l < 3; l++) {
        const line = winding[l] - winding[(l + 2) % 3];
        currentError = Math.max(currentError, Math.abs(line - result.current[l][j]));
      }
      torqueError = Math.max(torqueError, Math.abs(1.5 * (x * b - y * a) - result.torque[j]));
      rpmError = Math.max(rpmError, Math.abs(w * 30 / Math.PI - result.rpm[j]));
      if (j < 20000) state = advanceTaylor(state, 0.0001);
    }
    t.diagnostic(JSON.stringify({ closeTime, fromRest, currentError, torqueError, rpmError }));
    assert.ok(currentError < 0.01 && torqueError < 0.02 && rpmError < 0.1,
      JSON.stringify({ closeTime, currentError, torqueError, rpmError }));
  }
});

test('Різниця напруг задає початкову похідну струму при довільному зсуві', () => {
  for (const coastLaw of ['linear', 'pump']) {
    for (const closeTime of [0, 0.02, 0.07660246089890548, 0.2, 0.9]) {
      const coast = coastAt(closeTime, 0.65, coastLaw);
      const voltage = closingVoltage(coast, closeTime);
      const result = simulate({ closeTime, coastLaw });
      const derivatives = slope(result.initial, 0, W * closeTime);
      const [dx, dy] = windingCurrents(derivatives);
      assert.ok(Math.abs(Math.hypot(dx, dy) - voltage.windingSlope) < 1e-7);
      assert.ok(Math.abs(voltage.residual - coast.peak / Math.SQRT2) < 1e-9);
      if (coastLaw === 'pump') {
        const [x, y, w] = pumpState(closeTime);
        assert.ok(Math.abs(x - result.initial[0]) < 1e-10 && Math.abs(y - result.initial[1]) < 1e-10);
        assert.ok(Math.abs(w - coast.speed) < 1e-10);
        assert.ok(Math.abs(derivatives[4] + k * w ** 2 / J) < 1e-8);
      }
    }
  }
  assert.throws(() => simulate({ coastLaw: 'invalid' }), RangeError);
});
