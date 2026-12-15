const inset = { left: 53, right: 18, top: 21, bottom: 48 };
const axisFormat = new Intl.NumberFormat('uk-UA', { maximumFractionDigits: 2 });
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export function palette() {
  const style = getComputedStyle(document.documentElement);
  return name => style.getPropertyValue('--' + name).trim();
}

function prepare(canvas) {
  const { width, height } = canvas.getBoundingClientRect();
  if (width < 1 || height < 1) return null;
  const pixel = window.devicePixelRatio || 1;
  const backingWidth = Math.round(width * pixel);
  const backingHeight = Math.round(height * pixel);
  if (canvas.width !== backingWidth) canvas.width = backingWidth;
  if (canvas.height !== backingHeight) canvas.height = backingHeight;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(backingWidth / width, 0, 0, backingHeight / height, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.font = '12px "Segoe UI", system-ui, sans-serif';
  return { ctx, width, height };
}

function line(ctx, x1, y1, x2, y2) {
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

function niceStep(span, count) {
  const raw = span / count;
  const power = 10 ** Math.floor(Math.log10(raw));
  return power * [1, 2, 2.5, 5, 10].find(value => value * power >= raw);
}

export function axisBounds(series, { symmetric = false, references = [0] } = {}) {
  let min = Math.min(...references);
  let max = Math.max(...references);
  for (const values of series) {
    for (const value of values) {
      min = Math.min(min, value);
      max = Math.max(max, value);
    }
  }
  if (symmetric) {
    max = Math.max(-min, max);
    min = -max;
  }
  const padding = (max - min || 1) * 0.055;
  const step = niceStep(max - min || 1, 6);
  return [min === 0 && !symmetric ? 0 : Math.floor((min - padding) / step) * step, Math.ceil((max + padding) / step) * step];
}

export function seriesFrom(values, step, color, dash = []) {
  return { values, step, color, dash,
    at: t => values[clamp(Math.round(t / step), 0, values.length - 1)] };
}

function trace(ctx, series, start, end, x, y, width) {
  ctx.strokeStyle = series.color;
  ctx.setLineDash(series.dash ?? []);
  ctx.lineWidth = 1.65;
  ctx.beginPath();
  if (series.values) {
    const { values, step } = series;
    const first = Math.max(0, Math.ceil(start / step - 1e-9));
    const last = Math.min(values.length - 1, Math.floor(end / step + 1e-9));
    // Draw every saved step. This preserves narrow transients even in the full view.
    if (first <= last) {
      ctx.moveTo(x(first * step), y(values[first]));
      for (let i = first + 1; i <= last; i++) ctx.lineTo(x(i * step), y(values[i]));
    }
  } else {
    const from = Math.max(start, series.from ?? start);
    const to = Math.min(end, series.to ?? end);
    if (from <= to) {
      const steps = series.steps ?? Math.max(1, Math.ceil(width));
      ctx.moveTo(x(from), y(series.at(from)));
      for (let i = 1; i <= steps; i++) {
        const t = from + (to - from) * i / steps;
        ctx.lineTo(x(t), y(series.at(t)));
      }
    }
  }
  ctx.stroke();
  ctx.setLineDash([]);
}

export function drawPlot(canvas, { xRange, yRange, unit, xLabel, formatX, series, cursor, eventTime, color }) {
  const surface = prepare(canvas);
  if (!surface) return;
  const { ctx, width, height } = surface;
  const [start, end] = xRange;
  const [min, max] = yRange;
  const plotWidth = width - inset.left - inset.right;
  const plotHeight = height - inset.top - inset.bottom;
  const right = width - inset.right;
  const bottom = height - inset.bottom;
  const x = value => inset.left + (value - start) / (end - start) * plotWidth;
  const y = value => inset.top + (max - value) / (max - min) * plotHeight;

  ctx.fillStyle = color('muted');
  ctx.strokeStyle = color('grid');
  ctx.lineWidth = 1;
  ctx.textAlign = 'right';
  const dy = niceStep(max - min, 5);
  for (let tick = Math.ceil(min / dy); tick <= Math.floor(max / dy); tick++) {
    const value = tick * dy;
    const row = y(value);
    line(ctx, inset.left, row, right, row);
    ctx.fillText(axisFormat.format(value), inset.left - 7, row + 4);
  }

  ctx.textAlign = 'left';
  ctx.fillText(unit, inset.left, 13);
  ctx.textAlign = 'center';
  const dx = niceStep(end - start, Math.max(2, Math.floor(plotWidth / 71)));
  for (let tick = Math.ceil(start / dx - 1e-9); tick <= Math.floor(end / dx + 1e-9); tick++) {
    const value = tick * dx;
    line(ctx, x(value), inset.top, x(value), bottom);
    const label = formatX(value);
    const half = ctx.measureText(label).width / 2 + 1;
    ctx.fillText(label, clamp(x(value), half, width - half), bottom + 17);
  }

  ctx.fillText(xLabel, inset.left + plotWidth / 2, height - 9);
  ctx.save();
  ctx.beginPath();
  ctx.rect(inset.left - .8, inset.top - 1, plotWidth + 1.6, plotHeight + 2);
  ctx.clip();
  if (eventTime !== undefined) {
    ctx.strokeStyle = color('reference');
    line(ctx, x(eventTime), inset.top, x(eventTime), bottom);
  }
  for (const item of series) trace(ctx, item, start, end, x, y, plotWidth);
  if (cursor >= start && cursor <= end) {
    ctx.strokeStyle = color('muted');
    ctx.lineWidth = 1;
    line(ctx, x(cursor), inset.top, x(cursor), bottom);
    for (const item of series) {
      if (item.marker === false || cursor < (item.from ?? start) || cursor > (item.to ?? end)) continue;
      ctx.fillStyle = item.color;
      ctx.beginPath();
      ctx.arc(x(cursor), y(item.at(cursor)), 3.2, 0, 2 * Math.PI);
      ctx.fill();
    }
  }
  ctx.restore();
}

export function bindCursor(canvas, { range, value, step, select, follow = false, drag = false }) {
  function point(event) {
    const rectangle = canvas.getBoundingClientRect();
    const fraction = (event.clientX - rectangle.left - inset.left) / (rectangle.width - inset.left - inset.right);
    const [min, max] = range();
    select(min + clamp(fraction, 0, 1) * (max - min));
  }

  canvas.addEventListener('click', point);
  if (drag) {
    let dragging = false;
    canvas.addEventListener('mousedown', event => {
      if (event.button !== 0) return;
      dragging = true;
      point(event);
    });
    window.addEventListener('mousemove', event => {
      if (!dragging) return;
      dragging = Boolean(event.buttons & 1);
      if (dragging) point(event);
    });
    window.addEventListener('mouseup', event => {
      if (event.button === 0) dragging = false;
    });
    window.addEventListener('blur', () => { dragging = false; });
  }
  if (follow) canvas.addEventListener('pointermove', event => {
    if (event.pointerType === 'mouse') point(event);
  });
  canvas.addEventListener('keydown', event => {
    const [min, max] = range();
    const dt = step() * (event.shiftKey ? 10 : 1);
    const current = clamp(value(), min, max);
    const target = {
      ArrowLeft: current - dt,
      ArrowRight: current + dt,
      Home: min,
      End: max,
    }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    select(clamp(target, min, max));
  });
}

export function drawVectors(canvas, groups, labels, color) {
  const surface = prepare(canvas);
  if (!surface) return;
  const { ctx, width, height } = surface;
  const cx = width / 2;
  const cy = height / 2;
  const radius = Math.min(width / 2 - 45, height / 2 - 26);
  ctx.strokeStyle = color('grid');
  for (const ratio of [.5, 1]) {
    ctx.beginPath();
    ctx.arc(cx, cy, radius * ratio, 0, 2 * Math.PI);
    ctx.stroke();
  }
  line(ctx, cx - radius, cy, cx + radius, cy);
  line(ctx, cx, cy - radius, cx, cy + radius);
  for (const { angle, scale, dash } of groups) {
    for (const label of labels) {
      const theta = -(angle + label.offset);
      const x = cx + radius * scale * Math.cos(theta);
      const y = cy + radius * scale * Math.sin(theta);
      ctx.strokeStyle = label.color;
      ctx.lineWidth = 1.8;
      ctx.setLineDash(dash);
      line(ctx, cx, cy, x, y);
      ctx.setLineDash([]);
      if (radius * scale >= 6) {
        for (const direction of [-.5, .5]) {
          line(ctx, x, y, x - 6 * Math.cos(theta + direction), y - 6 * Math.sin(theta + direction));
        }
      }
      if (!dash.length) {
        ctx.fillStyle = label.color;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label.name, cx + (radius + 19) * Math.cos(theta), cy + (radius + 13) * Math.sin(theta));
      }
    }
  }
}

