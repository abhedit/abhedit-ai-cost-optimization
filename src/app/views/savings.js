import { api } from '../../api.js';
import { state, handleError, refreshSavingsCount } from '../main.js';
import { esc, fmt, toast } from '../ui.js';
import { pageHead, REC_ICONS } from './common.js';

const TYPE_LABELS = { licenses: 'Licenses', models: 'Model usage', anomalies: 'Anomaly', budgets: 'Budget', hygiene: 'Data quality' };

export async function renderSavings(view, params, current) {
  const { recommendations } = await api('/api/recommendations');
  if (!current()) return;
  let showDismissed = view.dataset.showDismissed === '1';
  const open = recommendations.filter(r => !r.dismissed);
  const savings = open.reduce((sum, r) => sum + (r.monthlySavings ?? 0), 0);
  const rerender = () => renderSavings(view, params, current);

  const list = recommendations.filter(r => showDismissed || !r.dismissed);
  view.innerHTML = `
    ${pageHead('Savings', 'Recommendations ABHEDIT finds in your spend, licenses and budgets. Savings are monthly estimates to validate with each team.',
      `<label class="small" style="display:flex;gap:6px;align-items:center"><input type="checkbox" id="show-dismissed" ${showDismissed ? 'checked' : ''}>Show dismissed</label>`)}
    <div class="grid cols-4">
      <div class="card kpi"><span class="label"><i class="ph ph-piggy-bank" aria-hidden="true"></i>Estimated savings</span><span class="value">${fmt.money(savings)}</span><span class="sub">per month · ${fmt.money(savings * 12)} a year</span></div>
      <div class="card kpi"><span class="label">Open recommendations</span><span class="value">${open.length}</span><span class="sub">${open.filter(r => r.severity === 'high').length} high priority</span></div>
      <div class="card kpi"><span class="label">Idle license seats</span><span class="value">${fmt.money(open.filter(r => r.type === 'licenses').reduce((s, r) => s + r.monthlySavings, 0))}</span><span class="sub">per month</span></div>
      <div class="card kpi"><span class="label">Model routing</span><span class="value">${fmt.money(open.filter(r => r.type === 'models').reduce((s, r) => s + r.monthlySavings, 0))}</span><span class="sub">per month</span></div>
    </div>
    <div class="recs" style="margin-top:16px">
      ${list.map((r, i) => `
        <article class="card rec ${r.dismissed ? 'dismissed' : ''}">
          <span class="rec-icon"><i class="ph ${REC_ICONS[r.type] ?? 'ph-lightbulb'}" aria-hidden="true"></i></span>
          <div>
            <h3>${esc(r.title)}</h3>
            <p>${esc(r.detail)}</p>
            <div class="rec-meta">
              <span class="chip sev-${r.severity}"><i class="ph ${r.severity === 'high' ? 'ph-warning' : 'ph-info'}" aria-hidden="true"></i>${r.severity === 'high' ? 'High priority' : 'Medium priority'}</span>
              <span class="chip">${TYPE_LABELS[r.type] ?? r.type}</span>
              ${r.team ? `<span class="chip"><i class="ph ph-users" aria-hidden="true"></i>${esc(r.team)}</span>` : ''}
            </div>
          </div>
          <div class="rec-side">
            ${r.monthlySavings ? `<span class="save">${fmt.money(r.monthlySavings)}<small>per month</small></span>` : ''}
            ${state.canManage ? `<button class="btn secondary small" type="button" data-i="${i}">${r.dismissed ? 'Restore' : 'Dismiss'}</button>` : ''}
          </div>
        </article>`).join('') || `<div class="card"><h2>No recommendations right now</h2><p class="muted">ABHEDIT checks for idle seats, expensive model usage, spend spikes, budget overruns and untagged spend whenever your data changes.</p></div>`}
    </div>
    <div class="card" style="margin-top:16px;display:flex;gap:16px;align-items:center;justify-content:space-between;flex-wrap:wrap">
      <div><h2>Want ABHEDIT to run the review with you?</h2><p class="muted small">Our advisors validate these findings with your teams, negotiate renewals and set up policies.</p></div>
      <a class="btn" href="#/settings/billing">Talk to an advisor</a>
    </div>`;

  view.querySelector('#show-dismissed').addEventListener('change', event => {
    view.dataset.showDismissed = event.target.checked ? '1' : '0';
    rerender();
  });
  view.querySelectorAll('[data-i]').forEach(button => button.addEventListener('click', async () => {
    const rec = list[Number(button.dataset.i)];
    button.disabled = true;
    try {
      await api('/api/recommendations/dismiss', { method: 'POST', body: { key: rec.key, dismissed: !rec.dismissed } });
      toast(rec.dismissed ? 'Recommendation restored' : 'Recommendation dismissed');
      refreshSavingsCount();
      rerender();
    } catch (error) {
      handleError(error);
      button.disabled = false;
    }
  }));
}
