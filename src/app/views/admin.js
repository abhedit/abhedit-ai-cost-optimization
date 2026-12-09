import { api } from '../../api.js';
import { state, handleError } from '../main.js';
import { esc, fmt, toast } from '../ui.js';
import { pageHead } from './common.js';

const LEAD_STATUSES = ['new', 'contacted', 'won', 'closed'];

export async function renderAdmin(view, params, current) {
  if (!state.me.isAdmin) {
    view.innerHTML = '<div class="card"><h2>Not found</h2></div>';
    return;
  }
  const [overview, { plans }] = await Promise.all([api('/api/admin/overview'), api('/api/plans')]);
  if (!current()) return;
  const newLeads = overview.leads.filter(l => l.status === 'new').length;
  const paying = overview.workspaces.filter(w => w.plan !== 'starter').length;

  view.innerHTML = `
    ${pageHead('ABHEDIT admin', 'Internal console for the ABHEDIT team: consultation requests, upgrade requests and customer workspaces.')}
    <div class="grid cols-4">
      <div class="card kpi"><span class="label">Workspaces</span><span class="value">${fmt.number(overview.workspaces.length)}</span><span class="sub">${paying} on a paid plan</span></div>
      <div class="card kpi"><span class="label">Users</span><span class="value">${fmt.number(overview.users)}</span></div>
      <div class="card kpi"><span class="label">New leads</span><span class="value">${newLeads}</span><span class="sub">${overview.leads.length} total</span></div>
      <div class="card kpi"><span class="label">Customer AI spend tracked</span><span class="value">${fmt.compact(overview.workspaces.reduce((s, w) => s + w.spend30, 0))}</span><span class="sub">last 30 days</span></div>
    </div>
    <section class="card">
      <div class="card-head"><h2>Leads and upgrade requests</h2></div>
      <div class="table-wrap"><table class="data">
        <thead><tr><th scope="col">Received</th><th scope="col">Source</th><th scope="col">Name</th><th scope="col">Company</th><th scope="col">Message</th><th scope="col">Status</th></tr></thead>
        <tbody>${overview.leads.map(l => `<tr>
          <td style="white-space:nowrap">${fmt.date(l.created_at)}</td>
          <td><span class="chip">${l.source === 'upgrade' ? 'Upgrade' : 'Website'}</span></td>
          <td>${esc(l.name)}<br><a class="small" href="mailto:${esc(l.email)}">${esc(l.email)}</a></td>
          <td>${esc(l.company)}</td>
          <td style="max-width:360px;white-space:pre-line" class="small">${esc(l.message) || '<span class="muted">—</span>'}</td>
          <td><label class="visually-hidden" for="lead-${l.id}">Status</label><select class="input" style="width:auto;padding:5px 8px" id="lead-${l.id}" data-lead="${l.id}">${LEAD_STATUSES.map(s => `<option value="${s}" ${s === l.status ? 'selected' : ''}>${s[0].toUpperCase() + s.slice(1)}</option>`).join('')}</select></td>
        </tr>`).join('') || '<tr class="empty-row"><td colspan="6">No leads yet.</td></tr>'}</tbody>
      </table></div>
    </section>
    <section class="card">
      <div class="card-head"><h2>Customer workspaces</h2></div>
      <div class="table-wrap"><table class="data">
        <thead><tr><th scope="col">Workspace</th><th scope="col">Owner</th><th scope="col">Created</th><th scope="col" class="num">Members</th><th scope="col" class="num">Records</th><th scope="col" class="num">AI spend (30d)</th><th scope="col">Plan</th></tr></thead>
        <tbody>${overview.workspaces.map(w => `<tr>
          <th scope="row">${esc(w.name)}</th>
          <td>${esc(w.owner ?? '—')}</td>
          <td>${fmt.date(w.createdAt)}</td>
          <td class="num">${w.members}</td>
          <td class="num">${fmt.number(w.records)}</td>
          <td class="num">${fmt.money(w.spend30)}</td>
          <td><label class="visually-hidden" for="plan-${w.id}">Plan for ${esc(w.name)}</label><select class="input" style="width:auto;padding:5px 8px" id="plan-${w.id}" data-workspace="${w.id}">${plans.map(p => `<option value="${p.id}" ${p.id === w.plan ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></td>
        </tr>`).join('')}</tbody>
      </table></div>
    </section>`;

  view.querySelectorAll('[data-lead]').forEach(select => select.addEventListener('change', async () => {
    try {
      await api('/api/admin/leads/' + select.dataset.lead, { method: 'PATCH', body: { status: select.value } });
      toast('Lead updated');
    } catch (error) { handleError(error); }
  }));
  view.querySelectorAll('[data-workspace]').forEach(select => select.addEventListener('change', async () => {
    try {
      await api('/api/admin/workspaces/' + select.dataset.workspace, { method: 'PATCH', body: { plan: select.value } });
      toast('Plan changed');
    } catch (error) { handleError(error); }
  }));
}
