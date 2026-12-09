import { esc } from '../ui.js';

export const PERIODS = [
  ['month', 'This month'],
  ['last-month', 'Last month'],
  ['30d', 'Last 30 days'],
  ['90d', 'Last 90 days'],
];

export function periodSelect(current, id = 'period') {
  return `<label class="visually-hidden" for="${id}">Reporting period</label>
    <select id="${id}">${PERIODS.map(([value, label]) => `<option value="${value}" ${value === current ? 'selected' : ''}>${label}</option>`).join('')}</select>`;
}

export function pageHead(title, description, actions = '') {
  return `<div class="page-head"><div><h1>${esc(title)}</h1>${description ? `<p>${description}</p>` : ''}</div><div class="toolbar">${actions}</div></div>`;
}

export const REC_ICONS = {
  licenses: 'ph-identification-card',
  models: 'ph-cpu',
  anomalies: 'ph-lightning',
  budgets: 'ph-shield-warning',
  hygiene: 'ph-tag',
};

export function historyNote(period) {
  return period?.limited ? `<p class="notice info"><i class="ph ph-info" aria-hidden="true"></i><span>Your plan includes limited history, so this view starts on ${esc(period.from)}. <a href="#/settings/billing">Upgrade for longer history.</a></span></p>` : '';
}
