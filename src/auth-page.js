import '@fontsource-variable/inter';
import '@phosphor-icons/web/regular';
import './base.css';
import './auth.css';
import { api, safeNext } from './api.js';

const page = document.body.dataset.page;
const form = document.querySelector('#auth-form');
const errorBox = document.querySelector('#form-error');
const submit = form.querySelector('button[type=submit]');
const next = safeNext(new URLSearchParams(location.search).get('next'));

function showError(message) {
  errorBox.textContent = message;
  if (message) errorBox.focus?.();
}

async function run(work) {
  showError('');
  submit.disabled = true;
  try {
    await work();
  } catch (error) {
    showError(error.message);
    submit.disabled = false;
  }
}

if (page === 'login' || page === 'signup') {
  // Already signed in: go straight to the app.
  api('/api/me').then(() => location.replace(next)).catch(() => {});
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    const fields = Object.fromEntries(new FormData(form));
    run(async () => {
      await api(page === 'login' ? '/api/auth/login' : '/api/auth/signup', { method: 'POST', body: fields });
      location.assign(page === 'signup' ? '/app.html#/welcome' : next);
    });
  });
}

if (page === 'invite') {
  const token = location.hash.slice(1);
  const fields = document.querySelector('#invite-fields');
  const lead = document.querySelector('#invite-lead');
  let existing = false;
  api('/api/invites/' + encodeURIComponent(token))
    .then(invite => {
      existing = invite.existingAccount;
      document.querySelector('#invite-title').textContent = 'Join ' + invite.workspace;
      lead.textContent = `You've been invited to ${invite.workspace} on ABHEDIT as ${invite.role === 'admin' ? 'an admin' : 'a member'}.`;
      form.elements.email.value = invite.email;
      document.querySelector('#name-field').hidden = existing;
      if (existing) {
        document.querySelector('#password-hint').textContent = 'Enter the password for your existing ABHEDIT account.';
        form.elements.password.autocomplete = 'current-password';
      }
      fields.hidden = false;
    })
    .catch(error => {
      lead.textContent = '';
      showError(token ? error.message : 'This invitation link is incomplete.');
    });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const body = { password: form.elements.password.value };
    if (!existing) body.name = form.elements.name.value;
    run(async () => {
      await api(`/api/invites/${encodeURIComponent(token)}/accept`, { method: 'POST', body });
      location.assign('/app.html');
    });
  });
}
