import { api } from '../../api.js';
import { state, handleError, refreshMe } from '../main.js';
import { esc, fmt, toast, openModal, confirmAction } from '../ui.js';
import { pageHead } from './common.js';

const TABS = [
  ['workspace', 'Workspace'],
  ['members', 'Members'],
  ['billing', 'Plan & billing'],
  ['profile', 'Your profile'],
];

function usageRow(label, used, limit) {
  const pct = limit ? Math.min(100, used / limit * 100) : 0;
  return `<div class="row"><div><span>${label}</span><span class="muted">${fmt.number(used)} of ${limit == null ? 'unlimited' : fmt.number(limit)}</span></div>
    ${limit == null ? '' : `<div class="meter"><span class="spent ${used >= limit ? 'over' : ''}" style="width:${pct}%"></span></div>`}</div>`;
}

async function workspaceTab(panel, rerender) {
  const { workspace } = state.me;
  panel.innerHTML = `
    <section class="card">
      <h2>Workspace details</h2>
      <form class="form-grid" id="ws-form" style="margin-top:14px">
        <label class="field">Workspace name<input name="name" required maxlength="160" value="${esc(workspace.name)}" ${state.canManage ? '' : 'disabled'}></label>
        ${state.canManage ? '<div><button class="btn" type="submit">Save</button></div>' : ''}
      </form>
    </section>
    <section class="card">
      <h2>Leave workspace</h2>
      <p class="muted small" style="margin:6px 0 12px">You'll lose access to ${esc(workspace.name)} until someone invites you again.</p>
      <button class="btn danger" type="button" id="leave">Leave workspace</button>
    </section>`;
  panel.querySelector('#ws-form').addEventListener('submit', async event => {
    event.preventDefault();
    try {
      await api('/api/workspace', { method: 'PATCH', body: { name: event.target.elements.name.value } });
      await refreshMe();
      toast('Workspace updated');
    } catch (error) { handleError(error); }
  });
  panel.querySelector('#leave').addEventListener('click', () => confirmAction({
    title: 'Leave ' + workspace.name + '?',
    message: 'You can only rejoin if an admin invites you again.',
    confirmLabel: 'Leave workspace',
    onConfirm: async () => {
      await api('/api/members/' + state.me.user.id, { method: 'DELETE' });
      await refreshMe();
      location.hash = '#/';
      rerender();
    },
  }));
}

async function membersTab(panel, rerender) {
  const { members, invites } = await api('/api/members');
  const manage = state.canManage;
  const isOwner = state.me.role === 'owner';
  panel.innerHTML = `
    <section class="card">
      <div class="card-head"><div><h2>Members</h2><p>Owners and admins manage data, budgets, keys and members. Members have read-only access.</p></div>
        ${manage ? '<button class="btn" type="button" id="invite"><i class="ph ph-user-plus" aria-hidden="true"></i>Invite member</button>' : ''}</div>
      <div id="invite-result"></div>
      <div class="table-wrap"><table class="data">
        <thead><tr><th scope="col">Name</th><th scope="col">Email</th><th scope="col">Role</th><th scope="col">Joined</th>${manage ? '<th scope="col"><span class="visually-hidden">Actions</span></th>' : ''}</tr></thead>
        <tbody>${members.map(m => `<tr>
          <td>${esc(m.name)}${m.id === state.me.user.id ? ' <span class="chip">You</span>' : ''}</td>
          <td>${esc(m.email)}</td>
          <td>${manage && m.id !== state.me.user.id && (isOwner || m.role !== 'owner')
            ? `<label class="visually-hidden" for="role-${m.id}">Role for ${esc(m.name)}</label><select class="input" style="width:auto;padding:5px 8px" id="role-${m.id}" data-role="${m.id}">${['owner', 'admin', 'member'].filter(r => isOwner || r !== 'owner').map(r => `<option value="${r}" ${r === m.role ? 'selected' : ''}>${r[0].toUpperCase() + r.slice(1)}</option>`).join('')}</select>`
            : `<span class="chip">${m.role[0].toUpperCase() + m.role.slice(1)}</span>`}</td>
          <td>${fmt.date(m.joinedAt)}</td>
          ${manage ? `<td class="actions">${m.id !== state.me.user.id && (isOwner || m.role !== 'owner') ? `<button class="btn ghost small" type="button" data-remove="${m.id}">Remove</button>` : ''}</td>` : ''}
        </tr>`).join('')}</tbody>
      </table></div>
    </section>
    ${invites.length ? `<section class="card"><h2>Pending invitations</h2>
      <div class="table-wrap" style="margin-top:10px"><table class="data"><thead><tr><th scope="col">Email</th><th scope="col">Role</th><th scope="col">Sent</th>${manage ? '<th scope="col"><span class="visually-hidden">Actions</span></th>' : ''}</tr></thead>
      <tbody>${invites.map(i => `<tr><td>${esc(i.email)}</td><td>${esc(i.role)}</td><td>${fmt.date(i.createdAt)}</td>${manage ? `<td class="actions"><button class="btn ghost small" type="button" data-cancel-invite="${i.id}">Cancel</button></td>` : ''}</tr>`).join('')}</tbody></table></div></section>` : ''}`;

  panel.querySelector('#invite')?.addEventListener('click', () => openModal({
    title: 'Invite a member',
    body: `<label class="field">Work email<input name="email" type="email" required></label>
      <label class="field">Role<select name="role"><option value="member">Member (read-only)</option><option value="admin">Admin</option></select></label>`,
    submitLabel: 'Create invitation',
    onSubmit: async values => {
      const { path } = await api('/api/invites', { method: 'POST', body: values });
      const link = location.origin + path;
      await rerender();
      const box = document.querySelector('#invite-result');
      box.innerHTML = `<div class="secret"><i class="ph ph-link" aria-hidden="true"></i><code>${esc(link)}</code><button class="btn small secondary" type="button" id="copy-link">Copy link</button></div>
        <p class="small muted" style="margin:6px 0 12px">Send this link to ${esc(values.email)}. It works once and only for that email address.</p>`;
      box.querySelector('#copy-link').addEventListener('click', () => navigator.clipboard.writeText(link).then(() => toast('Link copied')));
    },
  }));
  panel.querySelectorAll('[data-role]').forEach(select => select.addEventListener('change', async () => {
    try {
      await api('/api/members/' + select.dataset.role, { method: 'PATCH', body: { role: select.value } });
      toast('Role updated');
    } catch (error) {
      handleError(error);
      rerender();
    }
  }));
  panel.querySelectorAll('[data-remove]').forEach(button => button.addEventListener('click', () => {
    const member = members.find(m => m.id === Number(button.dataset.remove));
    confirmAction({
      title: `Remove ${member.name}?`,
      message: `${esc(member.email)} will lose access to this workspace.`,
      confirmLabel: 'Remove member',
      onConfirm: async () => {
        await api('/api/members/' + member.id, { method: 'DELETE' });
        toast('Member removed');
        await refreshMe();
        rerender();
      },
    });
  }));
  panel.querySelectorAll('[data-cancel-invite]').forEach(button => button.addEventListener('click', async () => {
    try {
      await api('/api/invites/' + button.dataset.cancelInvite, { method: 'DELETE' });
      toast('Invitation cancelled');
      rerender();
    } catch (error) { handleError(error); }
  }));
}

async function billingTab(panel) {
  const { plans } = await api('/api/plans');
  const { workspace } = state.me;
  const current = workspace.plan;
  panel.innerHTML = `
    <section class="card">
      <div class="card-head"><div><h2>Current plan: ${esc(current.name)}</h2><p>${esc(current.summary)}</p></div><span class="chip status-ok"><i class="ph ph-check-circle" aria-hidden="true"></i>Active</span></div>
      <div class="usage-bars">
        ${usageRow('Members (including pending invitations)', workspace.usage.members, current.limits.members)}
        ${usageRow('Teams', workspace.usage.teams, current.limits.teams)}
        ${usageRow('API keys', workspace.usage.apiKeys, current.limits.apiKeys)}
        <div class="row"><div><span>History</span><span class="muted">${current.limits.historyDays == null ? 'Unlimited' : current.limits.historyDays + ' days'}</span></div></div>
      </div>
    </section>
    <div class="plans" style="margin-top:16px">
      ${plans.map(plan => `
        <article class="card plan ${plan.id === current.id ? 'current' : ''}">
          <h3>${esc(plan.name)}</h3>
          <span class="price">${esc(plan.priceLabel)}</span>
          <p class="small muted">${esc(plan.summary)}</p>
          <ul>${plan.features.map(f => `<li>${esc(f)}</li>`).join('')}</ul>
          ${plan.id === current.id ? '<span class="chip">Your plan</span>'
            : plan.id === 'starter' ? ''
            : state.canManage ? `<button class="btn ${plan.id === 'growth' ? '' : 'secondary'}" type="button" data-plan="${plan.id}">${plan.id === 'enterprise' ? 'Talk to ABHEDIT' : 'Upgrade to ' + esc(plan.name)}</button>` : '<span class="small muted">Ask a workspace owner to upgrade.</span>'}
        </article>`).join('')}
    </div>
    <p class="small muted" style="margin-top:14px">Upgrades are arranged with the ABHEDIT team, who will confirm pricing, set up invoicing and switch your workspace over.</p>`;

  panel.querySelectorAll('[data-plan]').forEach(button => button.addEventListener('click', () => {
    const plan = plans.find(p => p.id === button.dataset.plan);
    openModal({
      title: `Request ${plan.name}`,
      body: `<p class="muted">We'll contact you at ${esc(state.me.user.email)} to confirm details and switch ${esc(workspace.name)} to ${esc(plan.name)}.</p>
        <label class="field">Anything we should know? <small>Optional: team size, tools in use, timelines.</small><textarea name="message" rows="4" maxlength="4000"></textarea></label>`,
      submitLabel: 'Send request',
      onSubmit: async values => {
        await api('/api/upgrade-request', { method: 'POST', body: { plan: plan.id, message: values.message } });
        toast('Request sent. The ABHEDIT team will be in touch.');
      },
    });
  }));
}

async function profileTab(panel) {
  panel.innerHTML = `
    <section class="card">
      <h2>Profile</h2>
      <form class="form-grid" id="profile-form" style="margin-top:14px">
        <label class="field">Name<input name="name" required maxlength="120" value="${esc(state.me.user.name)}"></label>
        <label class="field">Email<input value="${esc(state.me.user.email)}" disabled></label>
        <div><button class="btn" type="submit">Save</button></div>
      </form>
    </section>
    <section class="card">
      <h2>Change password</h2>
      <form class="form-grid" id="password-form" style="margin-top:14px">
        <p class="notice error" role="alert"></p>
        <label class="field">Current password<input name="current" type="password" autocomplete="current-password" required></label>
        <label class="field">New password<input name="next" type="password" autocomplete="new-password" minlength="10" required><small>At least 10 characters. Other devices will be signed out.</small></label>
        <div><button class="btn" type="submit">Change password</button></div>
      </form>
    </section>`;
  panel.querySelector('#profile-form').addEventListener('submit', async event => {
    event.preventDefault();
    try {
      await api('/api/me', { method: 'PATCH', body: { name: event.target.elements.name.value } });
      await refreshMe();
      toast('Profile updated');
    } catch (error) { handleError(error); }
  });
  const passwordForm = panel.querySelector('#password-form');
  passwordForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!passwordForm.reportValidity()) return;
    const error = passwordForm.querySelector('.notice');
    error.textContent = '';
    try {
      await api('/api/me/password', { method: 'POST', body: Object.fromEntries(new FormData(passwordForm)) });
      passwordForm.reset();
      toast('Password changed');
    } catch (err) { error.textContent = err.message; }
  });
}

export async function renderSettings(view, params, current) {
  const tab = TABS.some(([key]) => key === params[0]) ? params[0] : 'workspace';
  const rerender = () => renderSettings(view, params, current);
  view.innerHTML = `
    ${pageHead('Settings', '')}
    <nav class="tabs" aria-label="Settings">${TABS.map(([key, label]) => `<a href="#/settings/${key}" ${key === tab ? 'aria-current="page"' : ''}>${label}</a>`).join('')}</nav>
    <div id="panel"><p class="loading">Loading…</p></div>`;
  const panel = view.querySelector('#panel');
  const render = { workspace: workspaceTab, members: membersTab, billing: billingTab, profile: profileTab }[tab];
  await render(panel, rerender);
  if (!current()) return;
}
