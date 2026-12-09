import { escapeHtml } from '../api.js';

export const esc = escapeHtml;

const money0 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const money2 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const compact = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 1 });
const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

export const fmt = {
  money: value => money0.format(value ?? 0),
  money2: value => money2.format(value ?? 0),
  compact: value => compact.format(value ?? 0),
  number: value => number.format(value ?? 0),
  pct: value => Math.round(value) + '%',
  date: iso => new Date(iso.length === 10 ? iso + 'T00:00:00Z' : iso.replace(' ', 'T') + 'Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: iso.length === 10 ? 'UTC' : undefined }),
  shortDate: iso => new Date(iso + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }),
};

export const CATEGORY = {
  model: { label: 'Models', color: 'var(--series-1)', icon: 'ph-cpu' },
  license: { label: 'Licenses', color: 'var(--series-2)', icon: 'ph-identification-card' },
  agent: { label: 'Agents', color: 'var(--series-3)', icon: 'ph-robot' },
};
export const CATEGORY_ORDER = ['model', 'license', 'agent'];

export const STATUS = {
  ok: { label: 'On track', icon: 'ph-check-circle' },
  threshold: { label: 'Near limit', icon: 'ph-warning' },
  forecast: { label: 'Forecast over', icon: 'ph-trend-up' },
  over: { label: 'Over budget', icon: 'ph-warning-octagon' },
  none: { label: 'No budget', icon: 'ph-minus-circle' },
};

export function statusChip(status) {
  const s = STATUS[status] ?? STATUS.none;
  return `<span class="chip status-${status}"><i class="ph ${s.icon}" aria-hidden="true"></i>${s.label}</span>`;
}

export function deltaText(current, previous) {
  if (!previous) return '<span class="muted">No prior period data</span>';
  const change = (current - previous) / previous * 100;
  const dir = change > 0.5 ? 'up' : change < -0.5 ? 'down' : '';
  const arrow = dir === 'up' ? '▲' : dir === 'down' ? '▼' : '';
  return `<span class="delta ${dir}">${arrow} ${Math.abs(change).toFixed(1)}%</span> vs previous period`;
}

// ---------- toast ----------
let toastTimer;
export function toast(message, kind = 'info') {
  const el = document.querySelector('#toast');
  el.textContent = message;
  el.className = 'toast show' + (kind === 'error' ? ' error' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = 'toast'; }, 3800);
}

// ---------- modal ----------
// Opens a form dialog. `onSubmit(values)` may throw to keep it open and show the error.
export function openModal({ title, body, submitLabel = 'Save', danger = false, onSubmit, wide = false }) {
  const dialog = document.querySelector('#modal');
  dialog.style.width = wide ? 'min(94vw, 680px)' : '';
  dialog.innerHTML = `
    <button class="icon-btn modal-close" type="button" aria-label="Close"><i class="ph ph-x" aria-hidden="true"></i></button>
    <h2 id="modal-title">${esc(title)}</h2>
    <form novalidate>
      <p class="notice error" role="alert"></p>
      ${body}
      <div class="modal-actions">
        <button class="btn secondary" type="button" data-cancel>Cancel</button>
        ${onSubmit ? `<button class="btn ${danger ? 'danger' : ''}" type="submit">${esc(submitLabel)}</button>` : ''}
      </div>
    </form>`;
  const form = dialog.querySelector('form');
  const error = form.querySelector('.notice.error');
  const close = () => dialog.close();
  dialog.querySelector('.modal-close').onclick = close;
  form.querySelector('[data-cancel]').onclick = close;
  form.onsubmit = async event => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    const submit = form.querySelector('[type=submit]');
    submit.disabled = true;
    error.textContent = '';
    try {
      const keepOpen = await onSubmit(Object.fromEntries(new FormData(form)), form);
      if (!keepOpen) close();
    } catch (err) {
      error.textContent = err.message;
    } finally {
      submit.disabled = false;
    }
  };
  dialog.showModal();
  form.querySelector('input:not([type=hidden]), select, textarea')?.focus();
  return dialog;
}

export function confirmAction({ title, message, confirmLabel = 'Confirm', onConfirm }) {
  openModal({ title, body: `<p>${message}</p>`, submitLabel: confirmLabel, danger: true, onSubmit: onConfirm });
}

// ---------- charts ----------
function niceStep(max, ticks = 4) {
  const raw = max / ticks;
  const power = 10 ** Math.floor(Math.log10(raw || 1));
  const n = raw / power;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * power;
}

// Single-series daily bar chart with a per-bar hover tooltip.
export function barChart(container, points, { label = 'Spend' } = {}) {
  const width = 760;
  const height = 230;
  const pad = { top: 12, right: 8, bottom: 26, left: 56 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const max = Math.max(...points.map(p => p.cost), 1);
  const step = niceStep(max);
  const top = Math.ceil(max / step) * step;
  const slot = plotW / points.length;
  const barW = Math.max(2, Math.min(28, slot - 2));
  const y = v => pad.top + plotH - v / top * plotH;
  const labelEvery = Math.ceil(points.length / 8);

  let svg = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(label)} by day">`;
  for (let v = 0; v <= top + 1e-9; v += step) {
    svg += `<line class="grid-line" x1="${pad.left}" x2="${width - pad.right}" y1="${y(v)}" y2="${y(v)}"/>`;
    svg += `<text class="axis-label" x="${pad.left - 8}" y="${y(v) + 4}" text-anchor="end">${fmt.compact(v)}</text>`;
  }
  points.forEach((p, i) => {
    const x = pad.left + i * slot + (slot - barW) / 2;
    const h = Math.max(0, plotH - (y(p.cost) - pad.top));
    const r = Math.min(4, barW / 2, h);
    const by = pad.top + plotH;
    // Rounded at the data end, square at the baseline.
    const path = h > 0
      ? `M${x},${by} V${by - h + r} Q${x},${by - h} ${x + r},${by - h} H${x + barW - r} Q${x + barW},${by - h} ${x + barW},${by - h + r} V${by} Z`
      : '';
    svg += `<rect class="bar-hit" data-i="${i}" x="${pad.left + i * slot}" y="${pad.top}" width="${slot}" height="${plotH}"/>`;
    svg += `<path class="bar" d="${path}"/>`;
    if (i % labelEvery === 0) svg += `<text class="axis-label" x="${x + barW / 2}" y="${height - 6}" text-anchor="middle">${fmt.shortDate(p.date)}</text>`;
  });
  svg += '</svg><div class="tooltip" hidden></div>';
  container.classList.add('chart');
  container.innerHTML = svg;

  const tip = container.querySelector('.tooltip');
  const bars = container.querySelectorAll('.bar');
  container.querySelectorAll('.bar-hit').forEach(hit => {
    hit.addEventListener('mouseenter', () => {
      const i = Number(hit.dataset.i);
      const p = points[i];
      bars.forEach((b, j) => b.classList.toggle('active', j === i));
      const box = container.getBoundingClientRect();
      const scale = box.width / width;
      tip.innerHTML = `<strong>${fmt.money(p.cost)}</strong>${fmt.date(p.date)}`;
      tip.style.left = (pad.left + (i + 0.5) * slot) * scale + 'px';
      tip.style.top = Math.max(10, y(p.cost) * scale) + 'px';
      tip.hidden = false;
    });
  });
  container.querySelector('svg').addEventListener('mouseleave', () => {
    tip.hidden = true;
    bars.forEach(b => b.classList.remove('active'));
  });
}

// Segmented bar for a few categories; widths are shares of the total.
export function stackBar(parts, { tall = false } = {}) {
  const total = parts.reduce((sum, p) => sum + Math.max(0, p.value), 0);
  if (!total) return `<div class="stack${tall ? ' tall' : ''}"></div>`;
  return `<div class="stack${tall ? ' tall' : ''}" role="img" aria-label="${esc(parts.map(p => `${p.label} ${fmt.money(p.value)}`).join(', '))}">` +
    parts.filter(p => p.value > 0).map(p => `<span style="width:${p.value / total * 100}%;background:${p.color}" title="${esc(p.label)}: ${fmt.money(p.value)}"></span>`).join('') +
    '</div>';
}

export function categoryLegend() {
  return '<div class="legend">' + CATEGORY_ORDER.map(key => `<span><i class="cat-dot" style="background:${CATEGORY[key].color}"></i>${CATEGORY[key].label}</span>`).join('') + '</div>';
}

// Ranked horizontal bars in a single hue, each directly labelled with its value.
export function hbars(rows, { max } = {}) {
  if (!rows.length) return '<p class="muted small">No spend in this period.</p>';
  const top = max ?? Math.max(...rows.map(r => r.value), 1);
  return '<div class="hbars">' + rows.map(r => `
    <div class="hbar">
      <span class="name" title="${esc(r.label)}">${esc(r.label)}</span>
      <span class="track"><span class="fill" style="width:${Math.max(0, r.value) / top * 100}%"></span></span>
      <span class="val">${fmt.money(r.value)}</span>
    </div>`).join('') + '</div>';
}

export function download(url) {
  const a = document.createElement('a');
  a.href = url;
  a.download = '';
  document.body.append(a);
  a.click();
  a.remove();
}
