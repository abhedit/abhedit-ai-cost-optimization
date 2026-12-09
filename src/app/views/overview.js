import { api } from '../../api.js';
import { state, handleError, refreshMe, refreshSavingsCount } from '../main.js';
import { esc, fmt, CATEGORY, CATEGORY_ORDER, barChart, stackBar, categoryLegend, hbars, deltaText, statusChip, toast } from '../ui.js';
import { pageHead, periodSelect, REC_ICONS, historyNote } from './common.js';

function onboarding() {
  const manage = state.canManage;
  return `
    <div class="hero-empty">
      <h2>Welcome to ABHEDIT, ${esc(state.me.user.name.split(' ')[0])}.</h2>
      <p>Bring in your AI usage and spend data to see where money goes, find savings and set team budgets. Most teams start with last month's invoices and license counts.</p>
    </div>
    <div class="onboard">
      <div class="card">
        <i class="ph ph-sparkle big" aria-hidden="true"></i>
        <h2>Explore with sample data</h2>
        <p class="muted small">Load four months of realistic spend for five teams to see every feature working. You can remove it any time.</p>
        ${manage ? '<button class="btn" type="button" id="load-sample">Load sample data</button>' : '<p class="small muted">Ask a workspace admin to load data.</p>'}
      </div>
      <div class="card">
        <i class="ph ph-file-csv big" aria-hidden="true"></i>
        <h2>Import a CSV</h2>
        <p class="muted small">Upload invoices or usage exports from OpenAI, Anthropic, Azure, AWS, Google, GitHub, Microsoft and others using our template.</p>
        <a class="btn secondary" href="#/data">Import spend data</a>
      </div>
      <div class="card">
        <i class="ph ph-plugs-connected big" aria-hidden="true"></i>
        <h2>Send usage by API</h2>
        <p class="muted small">Create an API key and push usage records from your billing exports, gateways or FinOps pipeline every day.</p>
        <a class="btn secondary" href="#/data">Set up the API</a>
      </div>
    </div>`;
}

function bindOnboarding(view) {
  view.querySelector('#load-sample')?.addEventListener('click', async event => {
    event.currentTarget.disabled = true;
    event.currentTarget.textContent = 'Loading…';
    try {
      await api('/api/sample', { method: 'POST' });
      await refreshMe();
      refreshSavingsCount();
      toast('Sample data loaded');
      location.hash = '#/';
      renderOverview(view, [], () => true);
    } catch (error) {
      handleError(error);
      event.currentTarget.disabled = false;
    }
  });
}

export async function renderWelcome(view, params, current) {
  if (state.me.workspace.hasData) return renderOverview(view, params, current);
  view.innerHTML = pageHead('Overview', '') + onboarding();
  bindOnboarding(view);
}

export async function renderOverview(view, params, current) {
  if (!state.me.workspace.hasData) return renderWelcome(view, params, current);
  const [summary, budgets, recs] = await Promise.all([
    api('/api/summary?period=' + state.period),
    api('/api/budgets'),
    api('/api/recommendations'),
  ]);
  if (!current()) return;

  const open = recs.recommendations.filter(r => !r.dismissed);
  const savings = open.reduce((sum, r) => sum + (r.monthlySavings ?? 0), 0);
  const monthSpent = budgets.teams.reduce((sum, t) => sum + t.spent, 0);
  const monthForecast = budgets.teams.reduce((sum, t) => sum + t.forecast, 0);
  const atRisk = budgets.teams.filter(t => ['over', 'forecast', 'threshold'].includes(t.status));
  const categories = CATEGORY_ORDER.map(key => ({ key, ...CATEGORY[key], value: summary.byCategory.find(c => c.name === key)?.cost ?? 0 }));
  const providers = summary.byProvider.slice(0, 7);
  const otherProviders = summary.byProvider.slice(7).reduce((sum, p) => sum + p.cost, 0);

  view.innerHTML = `
    ${pageHead('Overview', `${esc(state.me.workspace.name)} · ${fmt.date(summary.from)} – ${fmt.date(summary.to)}`, periodSelect(state.period))}
    ${historyNote(summary.period)}
    <div class="grid cols-4">
      <div class="card kpi">
        <span class="label"><i class="ph ph-wallet" aria-hidden="true"></i>AI spend</span>
        <span class="value">${fmt.money(summary.total)}</span>
        <span class="sub">${deltaText(summary.total, summary.previous.total)}</span>
      </div>
      <div class="card kpi">
        <span class="label"><i class="ph ph-trend-up" aria-hidden="true"></i>Month-end forecast</span>
        <span class="value">${fmt.money(monthForecast)}</span>
        <span class="sub">${fmt.money(monthSpent)} spent by teams so far this month</span>
      </div>
      <div class="card kpi">
        <span class="label"><i class="ph ph-lightbulb" aria-hidden="true"></i>Potential savings</span>
        <span class="value">${fmt.money(savings)}<span class="small muted" style="font-weight:500;letter-spacing:0"> / month</span></span>
        <span class="sub"><a href="#/savings">${open.length} open recommendation${open.length === 1 ? '' : 's'}</a></span>
      </div>
      <div class="card kpi">
        <span class="label"><i class="ph ph-shield-check" aria-hidden="true"></i>Budgets at risk</span>
        <span class="value">${atRisk.length}<span class="small muted" style="font-weight:500;letter-spacing:0"> of ${budgets.teams.filter(t => t.budget > 0).length}</span></span>
        <span class="sub"><a href="#/budgets">Review budgets</a></span>
      </div>
    </div>

    <div class="grid cols-3-1">
      <div class="card">
        <div class="card-head"><h2>Daily usage spend</h2><p>Models and agents. Licenses are billed monthly.</p></div>
        <div id="daily-chart"></div>
      </div>
      <div class="card">
        <div class="card-head"><h2>Spend by category</h2></div>
        ${stackBar(categories.map(c => ({ label: c.label, value: c.value, color: c.color })), { tall: true })}
        <dl class="breakdown-list">
          ${categories.map(c => `<div><dt><i class="cat-dot" style="background:${c.color}"></i>${c.label}</dt><dd>${fmt.money(c.value)}</dd><dd>${summary.total ? fmt.pct(c.value / summary.total * 100) : '–'}</dd></div>`).join('')}
        </dl>
        ${summary.unattributed > 0 ? `<p class="small muted" style="margin-top:10px">${fmt.money(summary.unattributed)} is not assigned to a team.</p>` : ''}
      </div>
    </div>

    <div class="grid cols-3-1">
      <div class="card">
        <div class="card-head"><h2>Spend by team</h2><a class="btn ghost small" href="#/budgets">Budgets <i class="ph ph-arrow-right" aria-hidden="true"></i></a></div>
        <div class="table-wrap"><table class="data">
          <thead><tr><th scope="col">Team</th><th scope="col">Mix</th><th scope="col" class="num">Models</th><th scope="col" class="num">Licenses</th><th scope="col" class="num">Agents</th><th scope="col" class="num">Total</th><th scope="col">This month</th></tr></thead>
          <tbody>${summary.byTeam.map(team => {
            const status = budgets.teams.find(t => t.id === team.id)?.status ?? 'none';
            return `<tr>
              <th scope="row">${esc(team.name)}</th>
              <td style="min-width:120px">${stackBar(CATEGORY_ORDER.map(k => ({ label: CATEGORY[k].label, value: team[k], color: CATEGORY[k].color })))}</td>
              <td class="num">${fmt.money(team.model)}</td><td class="num">${fmt.money(team.license)}</td><td class="num">${fmt.money(team.agent)}</td>
              <td class="num"><strong>${fmt.money(team.cost)}</strong></td>
              <td>${statusChip(status)}</td>
            </tr>`;
          }).join('') || '<tr class="empty-row"><td colspan="7">No teams yet. Teams are created from the team column when you import data.</td></tr>'}</tbody>
        </table></div>
        ${categoryLegend()}
      </div>
      <div class="card">
        <div class="card-head"><h2>Spend by provider</h2></div>
        ${hbars([...providers.map(p => ({ label: p.name, value: p.cost })), ...(otherProviders ? [{ label: 'Other providers', value: otherProviders }] : [])])}
      </div>
    </div>

    <div class="grid cols-2">
      <div class="card">
        <div class="card-head"><h2>Top recommendations</h2><a class="btn ghost small" href="#/savings">All savings <i class="ph ph-arrow-right" aria-hidden="true"></i></a></div>
        ${open.slice(0, 4).map(r => `
          <div class="rec-compact">
            <span class="rec-icon"><i class="ph ${REC_ICONS[r.type] ?? 'ph-lightbulb'}" aria-hidden="true"></i></span>
            <div><strong>${esc(r.title)}</strong><span>${r.monthlySavings ? 'Save about ' + fmt.money(r.monthlySavings) + ' a month' : esc(r.team ?? 'Workspace')}</span></div>
          </div>`).join('') || '<p class="muted small">No open recommendations. Nice work.</p>'}
      </div>
      <div class="card">
        <div class="card-head"><h2>Top items by spend</h2></div>
        <div class="table-wrap"><table class="data">
          <thead><tr><th scope="col">Item</th><th scope="col">Provider</th><th scope="col" class="num">Spend</th></tr></thead>
          <tbody>${summary.topItems.slice(0, 6).map(item => `<tr><td><i class="cat-dot" style="background:${CATEGORY[item.category].color}" aria-hidden="true"></i>${esc(item.name)}</td><td>${esc(item.provider)} <span class="muted small">· ${CATEGORY[item.category].label}</span></td><td class="num">${fmt.money(item.cost)}</td></tr>`).join('')}</tbody>
        </table></div>
      </div>
    </div>`;

  barChart(view.querySelector('#daily-chart'), summary.daily, { label: 'Usage spend' });
  view.querySelector('#period').addEventListener('change', event => {
    state.setPeriod(event.target.value);
    renderOverview(view, params, current);
  });
}
