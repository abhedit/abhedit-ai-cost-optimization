import { api } from '../../api.js';
import { state, handleError, refreshMe } from '../main.js';
import { esc, fmt, statusChip, openModal, confirmAction, toast } from '../ui.js';
import { pageHead } from './common.js';

function teamForm(team = {}) {
  return `
    <label class="field">Team name<input name="name" required maxlength="80" value="${esc(team.name ?? '')}"></label>
    <label class="field">Budget owner<input name="owner" maxlength="120" value="${esc(team.owner ?? '')}" placeholder="e.g. Engineering Operations"></label>
    <label class="field">Monthly budget (USD)<input name="budget" type="number" min="0" step="1" required value="${team.budget ?? 0}"><small>Set 0 to track spend without a budget.</small></label>
    <label class="field">Alert threshold (% of budget)<input name="threshold" type="number" min="1" max="100" step="1" required value="${team.threshold ?? 80}"></label>`;
}

export function editTeam(team, onDone) {
  openModal({
    title: team ? 'Edit ' + team.name : 'Add team',
    body: teamForm(team),
    submitLabel: team ? 'Save changes' : 'Add team',
    onSubmit: async values => {
      const body = { name: values.name, owner: values.owner, budget: Number(values.budget), threshold: Number(values.threshold) };
      await api(team ? '/api/teams/' + team.id : '/api/teams', { method: team ? 'PATCH' : 'POST', body });
      toast(team ? 'Team updated' : 'Team added');
      await refreshMe();
      onDone();
    },
  });
}

export async function renderBudgets(view, params, current) {
  const [budgets, { teams }] = await Promise.all([api('/api/budgets'), api('/api/teams')]);
  if (!current()) return;
  const manage = state.canManage;
  const totalBudget = budgets.teams.reduce((s, t) => s + t.budget, 0);
  const totalSpent = budgets.teams.reduce((s, t) => s + t.spent, 0);
  const totalForecast = budgets.teams.reduce((s, t) => s + t.forecast, 0);
  const month = new Date(budgets.month + '-01T00:00:00Z').toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const rerender = () => renderBudgets(view, params, current);

  view.innerHTML = `
    ${pageHead('Budgets', `Monthly budgets by team for ${month}. Day ${budgets.daysElapsed} of ${budgets.daysInMonth}; forecasts assume the current daily run rate continues.`,
      manage ? '<button class="btn" type="button" id="add-team"><i class="ph ph-plus" aria-hidden="true"></i>Add team</button>' : '')}
    <div class="grid cols-4">
      <div class="card kpi"><span class="label">Total budget</span><span class="value">${fmt.money(totalBudget)}</span><span class="sub">across ${budgets.teams.filter(t => t.budget > 0).length} teams</span></div>
      <div class="card kpi"><span class="label">Spent this month</span><span class="value">${fmt.money(totalSpent)}</span><span class="sub">${totalBudget ? fmt.pct(totalSpent / totalBudget * 100) + ' of budget' : 'No budgets set'}</span></div>
      <div class="card kpi"><span class="label">Month-end forecast</span><span class="value">${fmt.money(totalForecast)}</span><span class="sub">${totalBudget ? (totalForecast > totalBudget ? `<span class="delta up">${fmt.money(totalForecast - totalBudget)} over</span>` : `<span class="delta down">${fmt.money(totalBudget - totalForecast)} under</span>`) + ' budget' : ''}</span></div>
      <div class="card kpi"><span class="label">Teams needing attention</span><span class="value">${budgets.teams.filter(t => ['over', 'forecast', 'threshold'].includes(t.status)).length}</span><span class="sub">near limit, over, or forecast over</span></div>
    </div>
    <div class="card">
      <div class="card-head"><h2>Team budgets</h2><p><span style="display:inline-block;width:2px;height:12px;background:#3b403c;vertical-align:middle;margin-right:6px"></span>marks the month-end forecast</p></div>
      <div class="table-wrap"><table class="data">
        <thead><tr><th scope="col">Team</th><th scope="col">Owner</th><th scope="col" style="min-width:180px">Spent vs budget</th><th scope="col" class="num">Spent</th><th scope="col" class="num">Budget</th><th scope="col" class="num">Forecast</th><th scope="col">Status</th>${manage ? '<th scope="col"><span class="visually-hidden">Actions</span></th>' : ''}</tr></thead>
        <tbody>${budgets.teams.map(team => {
          return `<tr>
            <th scope="row">${esc(team.name)}</th>
            <td>${esc(team.owner) || '<span class="muted">—</span>'}</td>
            <td>${team.budget > 0 ? `<div class="meter" role="img" aria-label="${fmt.money(team.spent)} of ${fmt.money(team.budget)}"><span class="spent ${team.spent > team.budget ? 'over' : ''}" style="width:${Math.min(100, team.spent / team.budget * 100)}%"></span><span class="forecast" style="left:${Math.min(100, team.forecast / team.budget * 100)}%"></span></div><span class="small muted">${team.used}% used · alert at ${team.threshold}%</span>` : '<span class="small muted">No budget set</span>'}</td>
            <td class="num">${fmt.money(team.spent)}</td>
            <td class="num">${team.budget > 0 ? fmt.money(team.budget) : '—'}</td>
            <td class="num">${fmt.money(team.forecast)}</td>
            <td>${statusChip(team.status)}</td>
            ${manage ? `<td class="actions"><button class="btn ghost small" type="button" data-edit="${team.id}">Edit</button><button class="btn ghost small" type="button" data-delete="${team.id}" aria-label="Delete ${esc(team.name)}"><i class="ph ph-trash" aria-hidden="true"></i></button></td>` : ''}
          </tr>`;
        }).join('') || `<tr class="empty-row"><td colspan="8">No teams yet.${manage ? ' Add a team or import data with a team column.' : ''}</td></tr>`}</tbody>
      </table></div>
    </div>`;

  view.querySelector('#add-team')?.addEventListener('click', () => editTeam(null, rerender));
  view.querySelectorAll('[data-edit]').forEach(button => button.addEventListener('click', () => {
    editTeam(teams.find(t => t.id === Number(button.dataset.edit)), rerender);
  }));
  view.querySelectorAll('[data-delete]').forEach(button => button.addEventListener('click', () => {
    const team = teams.find(t => t.id === Number(button.dataset.delete));
    confirmAction({
      title: 'Delete ' + team.name + '?',
      message: 'Spend recorded for this team stays in the workspace but will no longer be assigned to a team.',
      confirmLabel: 'Delete team',
      onConfirm: async () => {
        await api('/api/teams/' + team.id, { method: 'DELETE' }).catch(error => { handleError(error); throw error; });
        toast('Team deleted');
        await refreshMe();
        rerender();
      },
    });
  }));
}
