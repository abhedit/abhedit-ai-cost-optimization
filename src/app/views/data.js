import { api, ApiError } from '../../api.js';
import { state, handleError, refreshMe, refreshSavingsCount } from '../main.js';
import { esc, fmt, toast, confirmAction, openModal, download } from '../ui.js';
import { pageHead } from './common.js';

const SOURCES = { csv: 'CSV import', api: 'API', sample: 'Sample data' };

export async function renderData(view, params, current) {
  const manage = state.canManage;
  const [{ imports }, keys] = await Promise.all([
    api('/api/imports'),
    manage ? api('/api/keys') : Promise.resolve({ keys: [] }),
  ]);
  if (!current()) return;
  const rerender = () => renderData(view, params, current);
  const hasSample = imports.some(i => i.source === 'sample');
  const origin = location.origin;

  view.innerHTML = `
    ${pageHead('Data sources', 'Bring AI usage and spend into ABHEDIT by CSV or API. Each record has a date, provider, category (model, license or agent), item and cost; team, project, quantity and unit are optional.')}
    <div class="grid cols-2">
      <section class="card" aria-labelledby="csv-title">
        <div class="card-head"><h2 id="csv-title">Import a CSV</h2><button class="btn ghost small" type="button" id="template"><i class="ph ph-download-simple" aria-hidden="true"></i>Template</button></div>
        ${manage ? `
        <label class="dropzone" id="dropzone">
          <i class="ph ph-upload-simple" aria-hidden="true"></i>
          <strong>Drop a CSV file here or choose one</strong>
          <span class="small muted">Columns: date, provider, category, item, team, project, quantity, unit, cost. Up to 8 MB.</span>
          <input type="file" accept=".csv,text/csv" id="file" class="visually-hidden">
          <span class="btn secondary small" aria-hidden="true">Choose file</span>
        </label>
        <div id="import-result" style="margin-top:12px"></div>` : '<p class="muted">Only workspace owners and admins can import data.</p>'}
      </section>
      <section class="card" aria-labelledby="api-title">
        <div class="card-head"><h2 id="api-title">Ingestion API</h2>${manage ? '<button class="btn small" type="button" id="new-key"><i class="ph ph-key" aria-hidden="true"></i>Create API key</button>' : ''}</div>
        <p class="small muted">Push usage from billing exports, an LLM gateway or your FinOps pipeline. Up to 5,000 records per request; a request with any invalid record saves nothing.</p>
        <div id="new-key-result"></div>
        <pre class="code">curl -X POST ${esc(origin)}/api/v1/usage \\
  -H "Authorization: Bearer $ABHEDIT_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"records":[{"date":"2026-11-03","provider":"OpenAI",
       "category":"model","item":"gpt-4.1","team":"Product",
       "quantity":1250,"unit":"1k tokens","cost":412.5}]}'</pre>
        <p class="small muted" style="margin-top:8px">Read totals back with <code>GET /api/v1/summary?period=month</code>.</p>
        ${manage ? `
        <div class="table-wrap" style="margin-top:12px"><table class="data">
          <thead><tr><th scope="col">Key</th><th scope="col">Prefix</th><th scope="col">Last used</th><th scope="col"><span class="visually-hidden">Actions</span></th></tr></thead>
          <tbody>${keys.keys.map(k => `<tr><td>${esc(k.name)}</td><td class="mono">${esc(k.prefix)}…</td><td>${k.lastUsedAt ? fmt.date(k.lastUsedAt) : '<span class="muted">Never</span>'}</td><td class="actions"><button class="btn ghost small" type="button" data-revoke="${k.id}">Revoke</button></td></tr>`).join('') || '<tr class="empty-row"><td colspan="4">No API keys yet.</td></tr>'}</tbody>
        </table></div>` : ''}
      </section>
    </div>

    <section class="card" aria-labelledby="history-title">
      <div class="card-head"><h2 id="history-title">Import history</h2>
        ${manage && !hasSample ? '<button class="btn secondary small" type="button" id="sample"><i class="ph ph-sparkle" aria-hidden="true"></i>Load sample data</button>' : ''}</div>
      <div class="table-wrap"><table class="data">
        <thead><tr><th scope="col">Source</th><th scope="col">File / name</th><th scope="col">Added</th><th scope="col">By</th><th scope="col" class="num">Records</th><th scope="col" class="num">Spend</th>${manage ? '<th scope="col"><span class="visually-hidden">Actions</span></th>' : ''}</tr></thead>
        <tbody>${imports.map(i => `<tr>
          <td><span class="chip">${SOURCES[i.source] ?? esc(i.source)}</span></td>
          <td>${esc(i.filename) || '<span class="muted">—</span>'}</td>
          <td>${fmt.date(i.createdAt)}</td>
          <td>${esc(i.createdBy ?? 'API key')}</td>
          <td class="num">${fmt.number(i.rows)}</td>
          <td class="num">${fmt.money(i.cost)}</td>
          ${manage ? `<td class="actions"><button class="btn ghost small" type="button" data-remove="${i.id}">Remove</button></td>` : ''}
        </tr>`).join('') || '<tr class="empty-row"><td colspan="7">Nothing imported yet.</td></tr>'}</tbody>
      </table></div>
    </section>

    ${manage ? `<section class="card" aria-labelledby="danger-title">
      <div class="card-head"><div><h2 id="danger-title">Clear workspace data</h2><p>Delete every spend record, import and license in this workspace. Teams and budgets are kept.</p></div>
      <button class="btn danger" type="button" id="clear">Clear data</button></div>
    </section>` : ''}`;

  view.querySelector('#template').addEventListener('click', () => download('/api/template.csv'));

  async function upload(file, allowErrors = false) {
    const result = view.querySelector('#import-result');
    if (file.size > 8 * 1024 * 1024) {
      result.innerHTML = '<p class="notice error">This file is larger than 8 MB. Split it into smaller files.</p>';
      return;
    }
    result.innerHTML = `<p class="notice info"><i class="ph ph-spinner" aria-hidden="true"></i>Importing ${esc(file.name)}…</p>`;
    try {
      const text = await file.text();
      const data = await api(`/api/imports?filename=${encodeURIComponent(file.name)}${allowErrors ? '&allowErrors=1' : ''}`, { method: 'POST', csv: text });
      toast(`Imported ${fmt.number(data.imported)} records`);
      await refreshMe();
      refreshSavingsCount();
      await rerender();
      view.querySelector('#import-result').innerHTML = `<p class="notice success"><i class="ph ph-check-circle" aria-hidden="true"></i>Imported ${fmt.number(data.imported)} records from ${esc(file.name)}${data.skipped ? `, skipped ${data.skipped} invalid rows` : ''}.</p>`;
    } catch (error) {
      if (error instanceof ApiError && error.status === 422) {
        result.innerHTML = `<div class="notice error" role="alert"><i class="ph ph-warning" aria-hidden="true"></i><div>
          <strong>${esc(error.message)}.</strong> Nothing was imported.
          <ul class="errors-list">${error.body.errors.map(e => `<li>Row ${e.row}: ${esc(e.error)}</li>`).join('')}</ul>
          ${error.body.validRows ? `<button class="btn small" type="button" id="import-valid" style="margin-top:8px">Import the ${fmt.number(error.body.validRows)} valid rows</button>` : ''}
        </div></div>`;
        result.querySelector('#import-valid')?.addEventListener('click', () => upload(file, true));
      } else {
        result.innerHTML = `<p class="notice error" role="alert">${esc(error.message)}</p>`;
        if (error instanceof ApiError && error.status === 401) handleError(error);
      }
    }
  }

  const dropzone = view.querySelector('#dropzone');
  if (dropzone) {
    const input = view.querySelector('#file');
    input.addEventListener('change', () => input.files[0] && upload(input.files[0]));
    dropzone.addEventListener('dragover', event => { event.preventDefault(); dropzone.classList.add('drag'); });
    dropzone.addEventListener('dragleave', () => dropzone.classList.remove('drag'));
    dropzone.addEventListener('drop', event => {
      event.preventDefault();
      dropzone.classList.remove('drag');
      const file = event.dataTransfer.files[0];
      if (file) upload(file);
    });
  }

  view.querySelector('#new-key')?.addEventListener('click', () => openModal({
    title: 'Create API key',
    body: '<label class="field">Key name<input name="name" required maxlength="80" placeholder="e.g. Nightly billing sync"></label>',
    submitLabel: 'Create key',
    onSubmit: async values => {
      const { key } = await api('/api/keys', { method: 'POST', body: values });
      await refreshMe();
      await rerender();
      const box = view.querySelector('#new-key-result');
      box.innerHTML = `<div class="secret"><i class="ph ph-key" aria-hidden="true"></i><code>${esc(key)}</code><button class="btn small secondary" type="button" id="copy-key">Copy</button></div>
        <p class="small muted" style="margin-top:6px">Copy this key now. ABHEDIT stores only a hash, so it won't be shown again.</p>`;
      box.querySelector('#copy-key').addEventListener('click', () => navigator.clipboard.writeText(key).then(() => toast('Key copied')));
    },
  }));

  view.querySelectorAll('[data-revoke]').forEach(button => button.addEventListener('click', () => confirmAction({
    title: 'Revoke this API key?',
    message: 'Anything still using this key will stop sending data immediately.',
    confirmLabel: 'Revoke key',
    onConfirm: async () => {
      await api('/api/keys/' + button.dataset.revoke, { method: 'DELETE' });
      toast('API key revoked');
      await refreshMe();
      rerender();
    },
  })));

  view.querySelectorAll('[data-remove]').forEach(button => button.addEventListener('click', () => confirmAction({
    title: 'Remove this import?',
    message: 'All spend records added by this import will be deleted.',
    confirmLabel: 'Remove import',
    onConfirm: async () => {
      await api('/api/imports/' + button.dataset.remove, { method: 'DELETE' });
      toast('Import removed');
      await refreshMe();
      refreshSavingsCount();
      rerender();
    },
  })));

  view.querySelector('#sample')?.addEventListener('click', async event => {
    event.currentTarget.disabled = true;
    try {
      await api('/api/sample', { method: 'POST' });
      toast('Sample data loaded');
      await refreshMe();
      refreshSavingsCount();
      rerender();
    } catch (error) {
      handleError(error);
    }
  });

  view.querySelector('#clear')?.addEventListener('click', () => confirmAction({
    title: 'Clear all workspace data?',
    message: 'Every spend record, import and license in this workspace will be permanently deleted. This cannot be undone.',
    confirmLabel: 'Clear all data',
    onConfirm: async () => {
      await api('/api/workspace/data', { method: 'DELETE' });
      toast('Workspace data cleared');
      await refreshMe();
      refreshSavingsCount();
      rerender();
    },
  }));
}
