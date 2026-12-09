import '@fontsource-variable/inter';
import '@phosphor-icons/web/regular';
import '@phosphor-icons/web/fill';
import '../base.css';
import './app.css';
import { api, ApiError } from '../api.js';
import { esc, toast } from './ui.js';
import { renderOverview, renderWelcome } from './views/overview.js';
import { renderSpend } from './views/spend.js';
import { renderBudgets } from './views/budgets.js';
import { renderSavings } from './views/savings.js';
import { renderLicenses } from './views/licenses.js';
import { renderData } from './views/data.js';
import { renderSettings } from './views/settings.js';
import { renderAdmin } from './views/admin.js';

export const state = {
  me: null,
  period: localStorage.getItem('abhedit.period') ?? 'month',
  setPeriod(value) {
    this.period = value;
    localStorage.setItem('abhedit.period', value);
  },
  get canManage() {
    return this.me?.role === 'owner' || this.me?.role === 'admin';
  },
};

const routes = {
  '': ['overview', renderOverview],
  welcome: ['overview', renderWelcome],
  spend: ['spend', renderSpend],
  budgets: ['budgets', renderBudgets],
  savings: ['savings', renderSavings],
  licenses: ['licenses', renderLicenses],
  data: ['data', renderData],
  settings: ['settings', renderSettings],
  admin: ['admin', renderAdmin],
};

const view = document.querySelector('#view');
const sidebar = document.querySelector('#sidebar');
let renderToken = 0;

export function handleError(error) {
  if (error instanceof ApiError && error.status === 401) {
    location.replace('/login.html?next=' + encodeURIComponent('/app.html' + location.hash));
    return;
  }
  toast(error.message, 'error');
}

export async function refreshMe() {
  state.me = await api('/api/me');
  renderShell();
  return state.me;
}

function renderShell() {
  const { me } = state;
  document.querySelector('#user-name').textContent = me.user.name;
  document.querySelector('#user-email').textContent = me.user.email;
  document.querySelector('#user-avatar').textContent = me.user.name.split(/\s+/).map(part => part[0]).slice(0, 2).join('').toUpperCase();
  document.querySelector('#admin-link').hidden = !me.isAdmin;
  const select = document.querySelector('#workspace-select');
  select.innerHTML = me.workspaces.map(w => `<option value="${w.id}" ${w.id === me.workspace?.id ? 'selected' : ''}>${esc(w.name)}</option>`).join('') +
    '<option value="new">+ New workspace…</option>';
  document.querySelector('#plan-chip').innerHTML = me.workspace
    ? `<strong>${esc(me.workspace.plan.name)} plan</strong> · ${me.workspace.plan.id === 'starter' ? 'Upgrade' : 'Manage'}`
    : '';
}

export async function refreshSavingsCount() {
  try {
    const { recommendations } = await api('/api/recommendations');
    const open = recommendations.filter(r => !r.dismissed).length;
    const badge = document.querySelector('#savings-count');
    badge.textContent = open;
    badge.hidden = open === 0;
  } catch { /* the badge is optional */ }
}

async function route() {
  const [name = '', ...rest] = location.hash.replace(/^#\/?/, '').split('/');
  const [navKey, render] = routes[name] ?? routes[''];
  for (const link of document.querySelectorAll('.sidebar nav a')) {
    if (link.dataset.route === navKey) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  sidebar.classList.remove('open');
  document.querySelector('#menu-toggle').setAttribute('aria-expanded', 'false');
  const token = ++renderToken;
  view.innerHTML = '<p class="loading">Loading…</p>';
  try {
    if (!state.me.workspace && name !== 'admin') {
      view.innerHTML = `<div class="card"><h2>You're not in a workspace</h2><p class="muted">Create a workspace from the menu, or ask a colleague to invite you.</p></div>`;
      return;
    }
    await render(view, rest, () => token === renderToken);
    if (token === renderToken) document.title = (view.querySelector('h1')?.textContent ?? 'App') + ' | ABHEDIT';
  } catch (error) {
    if (token !== renderToken) return;
    view.innerHTML = `<div class="card"><h2>Something went wrong</h2><p class="muted">${esc(error.message)}</p></div>`;
    handleError(error);
  }
}

export function rerender() {
  return route();
}

async function start() {
  try {
    await refreshMe();
  } catch (error) {
    handleError(error);
    return;
  }
  document.querySelector('#boot').remove();
  document.querySelector('#shell').hidden = false;

  document.querySelector('#workspace-select').addEventListener('change', async event => {
    const value = event.target.value;
    try {
      if (value === 'new') {
        const name = prompt('Name of the new workspace');
        if (!name?.trim()) { renderShell(); return; }
        await api('/api/workspaces', { method: 'POST', body: { name } });
        await refreshMe();
        location.hash = '#/welcome';
      } else {
        await api('/api/me/workspace', { method: 'POST', body: { workspaceId: Number(value) } });
        await refreshMe();
      }
      refreshSavingsCount();
      route();
    } catch (error) {
      handleError(error);
    }
  });
  document.querySelector('#logout').addEventListener('click', async () => {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
    location.assign('/login.html');
  });
  document.querySelector('#menu-toggle').addEventListener('click', event => {
    const open = sidebar.classList.toggle('open');
    event.currentTarget.setAttribute('aria-expanded', String(open));
  });
  window.addEventListener('hashchange', route);
  refreshSavingsCount();
  route();
}

start();
