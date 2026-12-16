import { simulate, gridOmega, coastAt, gridPeak } from '../src/motor/model.js';

function measure(options) {
  const { peaks, rms } = simulate(options);
  return { peak: peaks.current, time: peaks.currentTime, rms: rms[0] };
}

const baseline = Array.from({ length: 20 }, (_, i) => measure({ fromRest: true, closeTime: i / 1000 }));
for (const [coastTime, last] of [[0.1, 400], [0.65, 900], [3, 3800]]) {
  const counts = { peak: [0, 0], rms: [0, 0] };
  let best = { peak: 0 };
  for (let i = 0; i <= last; i++) {
    const closeTime = i / 1000;
    const current = measure({ coastTime, closeTime });
    for (const key of Object.keys(counts)) {
      counts[key][0] += Number(current[key] > baseline[0][key]);
      counts[key][1] += Number(current[key] > baseline[i % 20][key]);
    }
    if (current.peak > best.peak) best = { closeTime, ...current };
  }
  console.log({ coastTime, counts, best });
  // Refine the delay locally on the slider grid, then at 10 µs.
  for (const spacing of [0.0001, 0.00001]) {
    const center = best.closeTime;
    for (let k = -10; k <= 10; k++) {
      const closeTime = center + k * spacing;
      if (closeTime < 0 || closeTime > last / 1000) continue;
      const current = measure({ coastTime, closeTime, stepsPerCycle: 800 });
      if (current.peak > best.peak) best = { closeTime, ...current };
    }
    console.log({ spacing, best });
  }

  // Search only where residual voltage is visible. Angle increases on this interval.
  const phase = t => gridOmega * t - coastAt(t, coastTime).voltageAngle;
  let end = coastTime;
  while (coastAt(end, coastTime).peak < gridPeak * 0.02) end -= 0.00001;
  const events = [];
  for (let target = Math.PI; target <= phase(end); target += 2 * Math.PI) {
    let a = 0, b = end;
    for (let n = 0; n < 50; n++) {
      const t = (a + b) / 2;
      if (phase(t) < target) a = t;
      else b = t;
    }
    const moving = measure({ coastTime, closeTime: b });
    const direct = measure({ fromRest: true, closeTime: b });
    const { rpm, peak } = coastAt(b, coastTime);
    events.push({ ms: b * 1000, rpm, volts: peak, peak: moving.peak, dol: direct.peak,
      rms: moving.rms, dolRms: direct.rms });
  }
  console.table(events);
}

if (process.argv.includes('--dense')) {
  let best = { peak: 0 };
  for (let i = 0; i <= 9000; i++) {
    const closeTime = i / 10000;
    const current = measure({ coastTime: 0.65, closeTime });
    if (current.peak > best.peak) best = { closeTime, ...current };
  }
  console.log({ sliderMaximum: best });
  const center = best.closeTime;
  for (let i = -10; i <= 10; i++) {
    const closeTime = center + i / 100000;
    const current = measure({ coastTime: 0.65, closeTime, stepsPerCycle: 800 });
    if (current.peak > best.peak) best = { closeTime, ...current };
  }
  const { closeTime } = best;
  console.log({ closeTime, refined: measure({ coastTime: 0.65, closeTime, stepsPerCycle: 3200 }) });
}
