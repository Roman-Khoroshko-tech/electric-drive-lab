import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { coastAt, gridOmega, gridPeak, simulate, wrapAngle } from '../../src/motor/model.js';

function phaseAt(time) {
  return gridOmega * time - coastAt(time, 0.65).voltageAngle;
}

function atPhase(target, low, high) {
  assert.ok(phaseAt(low) < target && target < phaseAt(high));
  for (let i = 0; i < 45; i++) {
    const middle = (low + high) / 2;
    if (phaseAt(middle) < target) low = middle;
    else high = middle;
  }
  return (low + high) / 2;
}

const scenarios = {
  direct: { fromRest: true },
  in_phase: { coastTime: 0.65, closeTime: atPhase(2 * Math.PI, 0.125, 0.15) },
  opposite_phase: { coastTime: 0.65, closeTime: atPhase(Math.PI, 0.075, 0.1) },
  extinct_moving: { coastTime: 5, closeTime: 4.503, demagnetized: true },
  low_residual_moving: { coastTime: 5, closeTime: 4.503 },
  after_stop: { coastTime: 0.1, closeTime: 0.2 },
};
const signals = ['line1', 'line2', 'line3', 'torque', 'rpm'];
const initialSignals = ['statorFluxAlpha', 'statorFluxBeta', 'rotorFluxAlpha', 'rotorFluxBeta', 'voltage12'];
const omc = process.env.LAB_OMC ?? 'omc';

function maximumDifference(first, second) {
  const ratio = Math.round((second[0].length - 1) / (first[0].length - 1));
  return first.map((series, channel) => {
    let maximum = 0;
    for (let i = 0; i < series.length; i++) {
      maximum = Math.max(maximum, Math.abs(series[i] - second[channel][i * ratio]));
    }
    return maximum;
  });
}

function asSignals(result) {
  return [...result.current, result.torque, result.rpm];
}

function metrics(channels, stepsPerCycle) {
  const current = channels.slice(0, 3);
  let peakCurrent = 0;
  let minTorque = Infinity;
  let maxTorque = -Infinity;
  for (let i = 0; i < channels[3].length; i++) {
    peakCurrent = Math.max(peakCurrent, ...current.map(line => Math.abs(line[i])));
    minTorque = Math.min(minTorque, channels[3][i]);
    maxTorque = Math.max(maxTorque, channels[3][i]);
  }
  const rms = Array.from({ length: 3 }, (_, cycle) => current.map(line => {
    const start = cycle * stepsPerCycle;
    const end = start + stepsPerCycle;
    let integral = (line[start] ** 2 + line[end] ** 2) / 2;
    for (let i = start + 1; i < end; i++) integral += line[i] ** 2;
    return Math.sqrt(integral / stepsPerCycle);
  }));
  return { peakCurrent, minTorque, maxTorque, rpmAtEnd: channels[4].at(-1), rms };
}

function parseReference(csv, { step, rpm }) {
  const [header, ...rows] = csv.trim().split(/\r?\n/);
  const columns = header.split(',').map(name => name.replaceAll('"', ''));
  const indexes = Object.fromEntries(['time', ...signals, ...initialSignals].map(name => {
    const index = columns.indexOf(name);
    assert.notEqual(index, -1, 'Відсутня колонка ' + name);
    return [name, index];
  }));
  const channels = signals.map(() => new Float64Array(rpm.length).fill(NaN));
  let initial;
  for (const row of rows) {
    const values = row.split(',').map(Number);
    const time = values[indexes.time];
    const i = Math.round(time / step);
    if (Math.abs(time - i * step) > 1e-10 || i < 0 || i >= rpm.length) continue;
    for (const [j, name] of signals.entries()) channels[j][i] = values[indexes[name]];
    if (i === 0) initial = initialSignals.map(name => values[indexes[name]]);
  }
  assert.ok(initial?.every(Number.isFinite));
  for (const values of channels) assert.ok(values.every(Number.isFinite), 'У CSV є пропущені відліки.');
  return { channels, initial };
}

const tempRoot = await realpath(tmpdir());
const work = await mkdtemp(path.join(tempRoot, 'electric-drive-om-'));
try {
  const results = Object.fromEntries(Object.entries(scenarios).map(([id, config]) => [id, simulate(config)]));
  await copyFile(new URL('./LafertReclose.mo', import.meta.url), path.join(work, 'LafertReclose.mo'));
  const variables = [...signals, ...initialSignals].join('|');
  const simulations = Object.entries(results).map(([id, result]) => {
    const [fluxAlpha0, fluxBeta0, , , speed0] = result.initial;
    const gridPhase = wrapAngle(result.configuration.gridPhase);
    const override = Object.entries({ fluxAlpha0, fluxBeta0, speed0, gridPhase })
      .map(([key, value]) => key + '=' + value).join(',');
    return 'simulate(LafertReclose, stopTime=2, numberOfIntervals=20000, tolerance=1e-11, ' +
      'method="dassl", outputFormat="csv", variableFilter="' + variables +
      '", fileNamePrefix="' + id + '", simflags="-override=' + override + '");\ngetErrorString();';
  });
  const commands = [
    ...(process.env.LAB_MSL ? ['setModelicaPath(getEnvironmentVar("LAB_MSL"));'] : []),
    'loadModel(Modelica, {"4.1.0"}, requireExactVersion=true);', 'getErrorString();',
    'loadFile("LafertReclose.mo");', 'getErrorString();', ...simulations,
  ];
  await writeFile(path.join(work, 'run.mos'), commands.join('\n') + '\n');
  const run = options => execFileSync(omc, options, {
    cwd: work, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024, windowsHide: true,
  });
  const version = run(['--version']).trim();
  const log = run(['run.mos']);
  if ((log.match(/The simulation finished successfully/g) ?? []).length !== simulations.length) {
    throw new Error(log);
  }

  const report = {};
  for (const [id, config] of Object.entries(scenarios)) {
    const result = results[id];
    const { channels, initial } = parseReference(await readFile(path.join(work, id + '_res.csv'), 'utf8'), result);
    assert.ok(initial.slice(0, 4).every((value, i) => Math.abs(value - result.initial[i]) <= 1e-10), id + ' initial flux');
    assert.ok(Math.abs(initial[4] - gridPeak * Math.cos(result.configuration.gridPhase)) <= 1e-9, id + ' initial voltage');
    assert.ok(Math.abs(channels[4][0] - result.rpm[0]) <= 1e-9, id + ' initial rpm');
    assert.ok(channels.slice(0, 3).every(line => Math.abs(line[0]) <= 1e-10), id + ' initial current');

    const js = asSignals(result);
    const absolute = maximumDifference(js, channels);
    const limits = [0.01, 0.01, 0.01, 0.02, 0.1];
    assert.ok(absolute.every((error, i) => error <= limits[i]), id + ' signal errors ' + absolute);
    const jsMetrics = metrics(js, 200);
    const omMetrics = metrics(channels, 200);
    const rmsError = Math.max(...jsMetrics.rms.flat().map((value, i) => Math.abs(value - omMetrics.rms.flat()[i])));
    assert.ok(rmsError <= 0.01 && Math.abs(jsMetrics.peakCurrent - omMetrics.peakCurrent) <= 0.01, id + ' current metrics');
    assert.ok(Math.abs(jsMetrics.minTorque - omMetrics.minTorque) <= 0.02 &&
      Math.abs(jsMetrics.maxTorque - omMetrics.maxTorque) <= 0.02, id + ' torque metrics');

    const half = asSignals(simulate({ ...config, stepsPerCycle: 400 }));
    const quarter = asSignals(simulate({ ...config, stepsPerCycle: 800 }));
    const coarseDifference = maximumDifference(js, half);
    const fineDifference = maximumDifference(half, quarter);
    const convergence = coarseDifference.map((value, i) => value / fineDifference[i]);
    assert.ok(convergence.every(ratio => ratio >= 12 && ratio <= 20), id + ' RK4 order ' + convergence);
    const coast = coastAt(result.configuration.closeTime, result.configuration.coastTime);
    const residualPeak = config.fromRest || config.demagnetized ? 0 : coast.peak;
    report[id] = {
      configuration: result.configuration, initial: result.initial,
      rpmAtClosure: result.rpm[0], residualPeak,
      phaseDifferenceDegrees: residualPeak ? wrapAngle(result.configuration.gridPhase - coast.voltageAngle) * 180 / Math.PI : null,
      jsMetrics, omMetrics, rmsError, absolute, coarseDifference, fineDifference, convergence,
    };
  }
  console.log(JSON.stringify({ version, msl: '4.1.0', signals, cases: report }, null, 2));
} finally {
  const resolved = await realpath(work);
  assert.equal(path.dirname(resolved), tempRoot);
  assert.ok(path.basename(resolved).startsWith('electric-drive-om-'));
  await rm(resolved, { recursive: true, force: true });
}
