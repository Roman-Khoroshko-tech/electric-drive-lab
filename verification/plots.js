import { writeFileSync } from 'node:fs';
import { simulate } from '../src/motor/model.js';

const columns = [
  ['Синфаза', 0.65, 0.14664968111241009],
  ['Протифаза', 0.65, 0.09916940680973609],
  ['Мала ЕРС', 5, 4.503],
  ['Після зупинки', 0.1, 0.2],
];
const rows = [
  ['max |iₗ|, А', 60, [0, 55, 110, 165, 220], (r, i) => Math.max(...r.current.map(line => Math.abs(line[i])))],
  ['Tₑ, Н·м', 60, [-220, -110, 0, 110, 220], (r, i) => r.torque[i]],
  ['n, об/хв', 400, [-500, 500, 1500, 2500, 3500], (r, i) => r.rpm[i]],
];
const ink = '#172943', green = '#00766e', red = '#be4b24';
let svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1440 940" width="1440" height="940" font-family="Segoe UI, sans-serif" fill="' + ink + '">';
function label(x, y, text, size = 16, align = 'start', weight = 400, color = ink) {
  svg += `<text x="${x}" y="${y}" text-anchor="${align}" font-weight="${weight}" font-size="${size}" fill="${color}">${text}</text>\n`;
}
const fmt = n => n.toLocaleString('uk-UA', { maximumFractionDigits: 2 });
svg += '<rect width="1440" height="940" fill="#f7f9fb"/>';
label(35, 48, 'Повторне включення та прямий пуск', 32, 'start', 700);
label(35, 81, 'Lafert AMHE 112M BA2   /   400 В · 50 Гц · Δ   /   однакова фаза мережі в кожній парі', 18);
for (const [x, color, title] of [[925, green, 'Повторне'], [1150, red, 'Прямий пуск']]) {
  svg += `<path d="M${x} 48h48" stroke="${color}" stroke-width="4" stroke-dasharray="${color === red ? '8 5' : 'none'}"/>`;
  label(x + 60, 54, title, 19, 'start', 600, color);
}
for (const [c, [title, coastTime, closeTime]] of columns.entries()) {
  const pair = [simulate({ coastTime, closeTime }), simulate({ fromRest: true, closeTime })];
  const x = 110 + 330 * c, w = 290, h = 161, mid = x + w / 2;
  label(mid, 131, title, 23, 'middle', 700);
  label(mid, 159, 'Пауза ' + fmt(closeTime * 1000) + ' мс', 17, 'middle');
  label(mid, 186, 'Піки ' + pair.map(r => fmt(r.peaks.current)).join(' / ') + ' А', 17, 'middle', 600);
  for (const [j, [name, ms, ticks, value]] of rows.entries()) {
    const y = 225 + 221 * j;
    const ordinate = v => y + h * (ticks.at(-1) - v) / (ticks.at(-1) - ticks[0]);
    if (!c) label(24, y - 14, name, 18, 'start', 700);
    svg += `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="white"/>`;
    for (const v of ticks) {
      svg += `<path d="M${x} ${ordinate(v)}h${w}" stroke="${v ? '#dbe2ea' : '#9baabd'}"/>`;
      if (!c) label(x - 10, ordinate(v) + 5, v, 15, 'end');
    }
    for (const fraction of [0, .25, .5, .75, 1]) {
      label(x + fraction * w, y + h + 22, fraction * ms, 15, 'middle');
    }
    pair.forEach((r, k) => {
      const count = Math.round(ms / 1000 / r.step);
      const points = [];
      for (let i = 0; i <= count; i += j === 2 ? 5 : 1) {
        const v = value(r, i);
        if (!(v >= ticks[0] && v <= ticks.at(-1))) throw Error(name + ' out of bounds');
        points.push((x + w * i / count).toFixed(2) + ',' + ordinate(v).toFixed(2));
      }
      svg += `<polyline fill="none" stroke="${k ? red : green}" stroke-width="2.2" stroke-linejoin="round" stroke-dasharray="${k ? '6 4' : 'none'}" points="${points.join(' ')}"/>\n`;
    });
  }
}
label(720, 894, 'Час після замикання, мс', 19, 'middle', 600);
label(720, 923, 'Струм показано як найбільший модуль серед трьох ліній у кожну мить. Піки обчислено за 2 с.', 16, 'middle');
writeFileSync(new URL('../docs/verification/reclose.svg', import.meta.url), svg + '</svg>\n');
