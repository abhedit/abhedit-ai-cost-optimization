import { api } from '../../api.js';
import { state, handleError, refreshSavingsCount } from '../main.js';
import { esc, fmt, openModal, confirmAction, toast } from '../ui.js';
import { pageHead } from './common.js';

function licenseForm(license = {}, teams) {
  return `
    <label class="field">Product<input name="product" required maxlength="120" value="${esc(license.product ?? '')}" placeholder="e.g. ChatGPT Enterprise"></label>
    <label class="field">Vendor<input name="provider" required maxlength="80" value="${esc(license.provider ?? '')}" placeholder="e.g. OpenAI"></label>
    <label class="field">Team<select name="teamId"><option value="">No team</option>${teams.map(t => `<option value="${t.id}" ${t.id === license.teamId ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select></label>
    <div class="grid cols-2" style="gap:12px">
      <label class="field">Seats purchased<input name="seats" type="number" min="1" step="1" required value="${license.seats ?? ''}"></label>
      <label class="field">Seats active<input name="activeSeats" type="number" min="0" step="1" required value="${license.activeSeats ?? ''}"><small>Used in the last 30 days.</small></label>
    </div>
    <label class="field">Price per seat per month (USD)<input name="seatPrice" type="number" min="0" step="0.01" required value="${license.seatPrice ?? ''}"></label>`;
}

export async function renderLicenses(view, params, current) {
  const [{ licenses }, { teams }] = await Promise.all([api('/api/licenses'), api('/api/teams')]);
  if (!current()) return;
  const manage = state.canManage;
  const rerender = () => renderLicenses(view, params, current);
  const cost = licenses.reduce((s, l) => s + l.seats * l.seatPrice, 0);
  const idleCost = licenses.reduce((s, l) => s + (l.seats - l.activeSeats) * l.seatPrice, 0);
  const seats = licenses.reduce((s, l) => s + l.seats, 0);
  const active = licenses.reduce((s, l) => s + l.activeSeats, 0);

  const edit = license => openModal({
    title: license ? 'Edit ' + license.product : 'Add license',
    body: licenseForm(license ?? {}, teams),
    submitLabel: license ? 'Save changes' : 'Add license',
    onSubmit: async values => {
      const body = { ...values, seats: Number(values.seats), activeSeats: Number(values.activeSeats), seatPrice: Number(values.seatPrice), teamId: values.teamId ? Number(values.teamId) : null };
      await api(license ? '/api/licenses/' + license.id : '/api/licenses', { method: license ? 'PATCH' : 'POST', body });
      toast(license ? 'License updated' : 'License added');
      refreshSavingsCount();
      rerender();
    },
  });

  view.innerHTML = `
    ${pageHead('Licenses', 'Seat-based AI subscriptions. Keep seat and activity counts current to find idle seats before renewal.',
      manage ? '<button class="btn" type="button" id="add"><i class="ph ph-plus" aria-hidden="true"></i>Add license</button>' : '')}
    <div class="grid cols-4">
      <div class="card kpi"><span class="label">Monthly license cost</span><span class="value">${fmt.money(cost)}</span><span class="sub">${licenses.length} subscriptions</span></div>
      <div class="card kpi"><span class="label">Seat utilisation</span><span class="value">${seats ? fmt.pct(active / seats * 100) : '–'}</span><span class="sub">${fmt.number(active)} of ${fmt.number(seats)} seats active</span></div>
      <div class="card kpi"><span class="label">Idle seats</span><span class="value">${fmt.number(seats - active)}</span><span class="sub">not used in 30 days</span></div>
      <div class="card kpi"><span class="label">Cost of idle seats</span><span class="value">${fmt.money(idleCost)}</span><span class="sub">per month</span></div>
    </div>
    <div class="card">
      <div class="table-wrap"><table class="data">
        <thead><tr><th scope="col">Product</th><th scope="col">Vendor</th><th scope="col">Team</th><th scope="col" style="min-width:160px">Utilisation</th><th scope="col" class="num">Seats</th><th scope="col" class="num">Per seat</th><th scope="col" class="num">Monthly cost</th><th scope="col" class="num">Idle cost</th>${manage ? '<th scope="col"><span class="visually-hidden">Actions</span></th>' : ''}</tr></thead>
        <tbody>${licenses.map(l => {
          const used = l.activeSeats / l.seats * 100;
          return `<tr>
            <th scope="row">${esc(l.product)}</th>
            <td>${esc(l.provider)}</td>
            <td>${l.team ? esc(l.team) : '<span class="muted">—</span>'}</td>
            <td><div class="meter" role="img" aria-label="${Math.round(used)}% of seats active"><span class="spent" style="width:${used}%;${used < 80 ? 'background:var(--serious)' : ''}"></span></div><span class="small muted">${Math.round(used)}% active${used < 80 ? ' · below 80%' : ''}</span></td>
            <td class="num">${fmt.number(l.activeSeats)} / ${fmt.number(l.seats)}</td>
            <td class="num">${fmt.money2(l.seatPrice)}</td>
            <td class="num">${fmt.money(l.seats * l.seatPrice)}</td>
            <td class="num">${fmt.money((l.seats - l.activeSeats) * l.seatPrice)}</td>
            ${manage ? `<td class="actions"><button class="btn ghost small" type="button" data-edit="${l.id}">Edit</button><button class="btn ghost small" type="button" data-delete="${l.id}" aria-label="Delete ${esc(l.product)}"><i class="ph ph-trash" aria-hidden="true"></i></button></td>` : ''}
          </tr>`;
        }).join('') || `<tr class="empty-row"><td colspan="9">No licenses tracked yet.${manage ? ' Add your ChatGPT, Copilot, Claude or other seat-based subscriptions.' : ''}</td></tr>`}</tbody>
      </table></div>
    </div>`;

  view.querySelector('#add')?.addEventListener('click', () => edit(null));
  view.querySelectorAll('[data-edit]').forEach(b => b.addEventListener('click', () => edit(licenses.find(l => l.id === Number(b.dataset.edit)))));
  view.querySelectorAll('[data-delete]').forEach(b => b.addEventListener('click', () => {
    const license = licenses.find(l => l.id === Number(b.dataset.delete));
    confirmAction({
      title: `Delete ${license.product}?`,
      message: 'This removes the seat counts used for idle-seat recommendations. Recorded spend is not affected.',
      confirmLabel: 'Delete license',
      onConfirm: async () => {
        await api('/api/licenses/' + license.id, { method: 'DELETE' }).catch(error => { handleError(error); throw error; });
        toast('License deleted');
        refreshSavingsCount();
        rerender();
      },
    });
  }));
}
