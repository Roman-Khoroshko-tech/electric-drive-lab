export const modelVersion = 'lafert-motor-reclose/3';
export const rated = Object.freeze({ power: 5500, voltage: 400, frequency: 50, current: 10.1, rpm: 2920, polePairs: 1 });
export const parameters = Object.freeze({
  statorResistance: 2.2,
  rotorResistance: 2.04,
  magnetizingInductance: 0.4775,
  statorLeakage: 0.0102,
  rotorLeakage: 0.0102,
  rotorInertia: 0.00858,
  loadInertia: 0.01,
  pumpCoefficient: 17.9867 / 305.7817 ** 2,
  residualFraction: 0.86,
});

const { statorResistance, rotorResistance, magnetizingInductance,
  statorLeakage, rotorLeakage, rotorInertia, loadInertia, pumpCoefficient } = parameters;
const { polePairs } = rated;
const rpmPerRad = 60 / (2 * Math.PI);
const nominalSpeed = rated.rpm / rpmPerRad;
const statorInductance = magnetizingInductance + statorLeakage;
const rotorInductance = magnetizingInductance + rotorLeakage;
const determinant = statorInductance * rotorInductance - magnetizingInductance ** 2;
const decay = rotorResistance / rotorInductance;
const initialPhase = -Math.atan2(polePairs * nominalSpeed, -decay);
export const gridPeak = rated.voltage * Math.SQRT2;
export const gridOmega = 2 * Math.PI * rated.frequency;
export const nominalTorque = rated.power / nominalSpeed;
export const synchronousRpm = 60 * rated.frequency / polePairs;
export const duration = 2;
const initialFlux = gridPeak * parameters.residualFraction / Math.hypot(polePairs * nominalSpeed, decay);
export const phaseOffsets = [0, -2 * Math.PI / 3, 2 * Math.PI / 3];
export const wrapAngle = angle => ((angle + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;

export function coastAt(time, coastTime) {
  const movingTime = Math.min(time, coastTime);
  const speed = nominalSpeed * Math.max(0, 1 - time / coastTime);
  const fieldSpeed = polePairs * speed;
  const theta = initialPhase + polePairs * nominalSpeed * (movingTime - movingTime ** 2 / (2 * coastTime));
  const flux = initialFlux * Math.exp(-decay * time);
  const peak = flux * Math.hypot(fieldSpeed, decay);
  const voltageAngle = theta + Math.atan2(fieldSpeed, -decay);
  return { speed, rpm: speed * rpmPerRad, fieldHz: fieldSpeed / (2 * Math.PI), theta, flux, peak, voltageAngle };
}

export function initialState(closeTime, coastTime, fromRest) {
  if (fromRest) return [0, 0, 0, 0, 0];
  const { flux, theta, speed } = coastAt(closeTime, coastTime);
  const x = flux * Math.cos(theta);
  const y = flux * Math.sin(theta);
  const ratio = rotorInductance / magnetizingInductance;
  return [x, y, ratio * x, ratio * y, speed];
}

export function windingCurrents([sx, sy, rx, ry]) {
  return [
    (rotorInductance * sx - magnetizingInductance * rx) / determinant,
    (rotorInductance * sy - magnetizingInductance * ry) / determinant,
    (statorInductance * rx - magnetizingInductance * sx) / determinant,
    (statorInductance * ry - magnetizingInductance * sy) / determinant,
  ];
}

export function lineCurrents(a, b) {
  const q = Math.sqrt(3) * b / 2;
  return [1.5 * a + q, -1.5 * a + q, -2 * q];
}

const motorTorque = (sx, sy, ix, iy) => 1.5 * polePairs * (sx * iy - sy * ix);
const pumpTorque = speed => pumpCoefficient * speed * Math.abs(speed);

export function slope([sx, sy, rx, ry, speed], time, gridPhase) {
  const [ix, iy, jx, jy] = windingCurrents([sx, sy, rx, ry]);
  const angle = gridPhase + gridOmega * time;
  return [
    gridPeak * Math.cos(angle) - statorResistance * ix,
    gridPeak * Math.sin(angle) - statorResistance * iy,
    -rotorResistance * jx - polePairs * speed * ry,
    -rotorResistance * jy + polePairs * speed * rx,
    (motorTorque(sx, sy, ix, iy) - pumpTorque(speed)) / (rotorInertia + loadInertia),
  ];
}

function advance(state, t, h, phase) {
  const increment = (derivative, dt) => state.map((value, i) => value + derivative[i] * dt);
  const k1 = slope(state, t, phase);
  const k2 = slope(increment(k1, h / 2), t + h / 2, phase);
  const k3 = slope(increment(k2, h / 2), t + h / 2, phase);
  const k4 = slope(increment(k3, h), t + h, phase);
  return state.map((value, i) => value + h * (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i]) / 6);
}

export function simulate({ closeTime = 0, coastTime = 0.65, fromRest = false, demagnetized = false, stepsPerCycle = 200 } = {}) {
  if (!Number.isFinite(closeTime) || closeTime < 0 || !Number.isFinite(coastTime) || coastTime <= 0 ||
      typeof demagnetized !== 'boolean' ||
      !Number.isInteger(stepsPerCycle) || stepsPerCycle <= 0) {
    throw new RangeError('Некоректні параметри перехідного процесу.');
  }

  const step = 1 / (rated.frequency * stepsPerCycle);
  const count = duration * rated.frequency * stepsPerCycle + 1;
  const gridPhase = gridOmega * closeTime;
  const current = Array.from({ length: 3 }, () => new Float64Array(count));
  const torque = new Float64Array(count);
  const load = new Float64Array(count);
  const rpm = new Float64Array(count);
  const squared = Array.from({ length: 3 }, () => [0, 0, 0]);
  const peaks = { current: 0, currentTime: 0, minTorque: 0, maxTorque: 0, minTorqueTime: 0, maxTorqueTime: 0 };
  const initial = initialState(closeTime, coastTime, fromRest);
  if (demagnetized) initial.fill(0, 0, 4);
  let state = initial;

  for (let i = 0; i < count; i++) {
    const t = i * step;
    const [ix, iy] = windingCurrents(state);
    const currents = lineCurrents(ix, iy);
    const electromagnetic = motorTorque(state[0], state[1], ix, iy);
    const mechanical = pumpTorque(state[4]);
    const speed = state[4] * rpmPerRad;
    if (![...currents, electromagnetic, mechanical, speed].every(Number.isFinite)) {
      throw new Error('Розрахунок перехідного процесу втратив чисельну стійкість.');
    }
    torque[i] = electromagnetic;
    load[i] = mechanical;
    rpm[i] = speed;
    if (electromagnetic > peaks.maxTorque) {
      peaks.maxTorque = electromagnetic;
      peaks.maxTorqueTime = t;
    }
    if (electromagnetic < peaks.minTorque) {
      peaks.minTorque = electromagnetic;
      peaks.minTorqueTime = t;
    }
    const cycle = Math.floor((i - 1) / stepsPerCycle);
    currents.forEach((value, line) => {
      const series = current[line];
      series[i] = value;
      if (Math.abs(value) > peaks.current) {
        peaks.current = Math.abs(value);
        peaks.currentTime = t;
      }
      if (cycle >= 0 && cycle < squared.length) {
        squared[cycle][line] += (series[i - 1] ** 2 + value ** 2) / 2;
      }
    });
    if (i + 1 < count) state = advance(state, t, step, gridPhase);
  }
  const rmsByLine = squared.map(cycle => cycle.map(sum => Math.sqrt(sum / stepsPerCycle)));
  return {
    configuration: { modelVersion, solver: 'RK4/1', closeTime, coastTime, fromRest, demagnetized, gridPhase, stepsPerCycle, step, duration },
    initial, step, current, torque, load, rpm, peaks, rmsByLine,
    rms: rmsByLine.map(cycle => Math.max(...cycle)),
  };
}

