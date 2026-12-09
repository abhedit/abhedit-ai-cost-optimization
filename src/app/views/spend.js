import { api } from '../../api.js';
import { state } from '../main.js';
import { esc, fmt, CATEGORY, CATEGORY_ORDER, download } from '../ui.js';
import { pageHead, periodSelect, historyNote } from './common.js';

export async function renderSpend(view, params, current) {
  const filters = { category: '', provider: '', team: '', q: '', page: 1 };
  const { teams } = await api('/api/teams');
  if (!current()) return;

  view.innerHTML = `
    ${pageHead('Spend explorer', 'Every usage and cost record in this workspace. Filter, search and export.', `
      <button class="btn secondary" type="button" id="export"><i class="ph ph-download-simple" aria-hidden="true"></i>Export CSV</button>`)}
    <div class="card">
      <form class="toolbar" id="filters" role="search" style="margin-bottom:14px">
        ${periodSelect(state.period)}
        <label class="visually-hidden" for="f-category">Category</label>
        <select id="f-category" name="category"><option value="">All categories</option>${CATEGORY_ORDER.map(k => `<option value="${k}">${CATEGORY[k].label}</option>`).join('')}</select>
        <label class="visually-hidden" for="f-provider">Provider</label>
        <select id="f-provider" name="provider"><option value="">All providers</option></select>
        <label class="visually-hidden" for="f-team">Team</label>
        <select id="f-team" name="team"><option value="">All teams</option>${teams.map(t => `<option value="${t.id}">${esc(t.name)}</option>`).join('')}<option value="none">No team</option></select>
        <label class="visually-hidden" for="f-q">Search items and projects</label>
        <input id="f-q" name="q" type="search" placeholder="Search item or project">
      </form>
      <div id="history"></div>
      <div class="table-wrap"><table class="data">
        <thead><tr><th scope="col">Date</th><th scope="col">Provider</th><th scope="col">Category</th><th scope="col">Item</th><th scope="col">Team</th><th scope="col">Project</th><th scope="col" class="num">Quantity</th><th scope="col" class="num">Cost</th></tr></thead>
        <tbody id="rows"><tr class="empty-row"><td colspan="8">Loading…</td></tr></tbody>
        <tfoot><tr><td colspan="7">Total for filtered records</td><td class="num" id="total"></td></tr></tfoot>
      </table></div>
      <div class="pager"><span id="count"></span><span class="toolbar"><button class="btn secondary small" type="button" id="prev">Previous</button><button class="btn secondary small" type="button" id="next">Next</button></span></div>
    </div>`;

  const providerSelect = view.querySelector('#f-provider');
  const query = () => {
    const search = new URLSearchParams({ period: state.period });
    for (const key of ['category', 'provider', 'team', 'q']) if (filters[key]) search.set(key, filters[key]);
    return search;
  };

  async function load() {
    const search = query();
    search.set('page', filters.page);
    const data = await api('/api/records?' + search);
    if (!current()) return;
    if (providerSelect.options.length === 1) {
      providerSelect.insertAdjacentHTML('beforeend', data.providers.map(p => `<option>${esc(p)}</option>`).join(''));
    }
    view.querySelector('#history').innerHTML = historyNote(data.period);
    view.querySelector('#rows').innerHTML = data.rows.map(r => `<tr>
        <td style="white-space:nowrap">${fmt.date(r.date)}</td>
        <td>${esc(r.provider)}</td>
        <td><i class="cat-dot" style="background:${CATEGORY[r.category].color}" aria-hidden="true"></i>${CATEGORY[r.category].label}</td>
        <td>${esc(r.item)}</td>
        <td>${r.team ? esc(r.team) : '<span class="muted">—</span>'}</td>
        <td>${esc(r.project) || '<span class="muted">—</span>'}</td>
        <td class="num">${fmt.number(r.quantity)} <span class="muted small">${esc(r.unit)}</span></td>
        <td class="num">${fmt.money2(r.cost)}</td>
      </tr>`).join('') || '<tr class="empty-row"><td colspan="8">No records match these filters.</td></tr>';
    view.querySelector('#total').textContent = fmt.money2(data.totalCost);
    const first = data.total ? (data.page - 1) * data.pageSize + 1 : 0;
    view.querySelector('#count').textContent = `${fmt.number(first)}–${fmt.number(Math.min(data.total, data.page * data.pageSize))} of ${fmt.number(data.total)} records`;
    view.querySelector('#prev').disabled = data.page <= 1;
    view.querySelector('#next').disabled = data.page * data.pageSize >= data.total;
  }

  let searchTimer;
  view.querySelector('#filters').addEventListener('input', event => {
    const { id, name, value } = event.target;
    if (id === 'period') state.setPeriod(value);
    else filters[name] = value;
    filters.page = 1;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(load, name === 'q' ? 250 : 0);
  });
  view.querySelector('#filters').addEventListener('submit', event => event.preventDefault());
  view.querySelector('#prev').addEventListener('click', () => { filters.page--; load(); });
  view.querySelector('#next').addEventListener('click', () => { filters.page++; load(); });
  view.querySelector('#export').addEventListener('click', () => download('/api/export.csv?' + query()));
  await load();
}
