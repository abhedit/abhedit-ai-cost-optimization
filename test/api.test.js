import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { openDatabase } from '../server/db.js';
import { createApp } from '../server/app.js';

const NOW = new Date('2026-11-20T12:00:00Z');
let server;
let base;

before(async () => {
  const db = openDatabase(':memory:');
  const app = createApp({ db, now: () => NOW, adminEmails: ['admin@abhedit.example'] });
  server = createServer(app);
  await new Promise(resolve => server.listen(0, resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

function client() {
  let cookie = '';
  return async function call(method, path, body, headers = {}) {
    const isText = typeof body === 'string';
    const res = await fetch(base + path, {
      method,
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(method !== 'GET' ? { 'x-requested-with': 'abhedit' } : {}),
        ...(body !== undefined ? { 'content-type': isText ? 'text/csv' : 'application/json' } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : isText ? body : JSON.stringify(body),
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    const type = res.headers.get('content-type') ?? '';
    return { status: res.status, body: type.includes('json') ? await res.json() : await res.text(), headers: res.headers };
  };
}

async function signup(email, company = 'Acme') {
  const call = client();
  const res = await call('POST', '/api/auth/signup', { name: 'Test User', email, password: 'correct horse battery', company });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return call;
}

test('signup creates a workspace and signs the user in', async () => {
  const call = await signup('owner@acme.example');
  const me = await call('GET', '/api/me');
  assert.equal(me.status, 200);
  assert.equal(me.body.workspace.name, 'Acme');
  assert.equal(me.body.role, 'owner');
  assert.equal(me.body.workspace.plan.id, 'starter');
  assert.equal(me.body.workspace.hasData, false);
});

test('duplicate signup, bad login and missing session are rejected', async () => {
  await signup('dup@acme.example');
  const call = client();
  assert.equal((await call('POST', '/api/auth/signup', { name: 'X', email: 'DUP@acme.example', password: 'correct horse battery', company: 'B' })).status, 409);
  assert.equal((await call('POST', '/api/auth/login', { email: 'dup@acme.example', password: 'wrong password!!' })).status, 401);
  assert.equal((await call('GET', '/api/me')).status, 401);
  assert.equal((await call('POST', '/api/auth/login', { email: 'dup@acme.example', password: 'correct horse battery' })).status, 200);
  assert.equal((await call('GET', '/api/me')).status, 200);
});

test('writes without the CSRF header are refused', async () => {
  const call = await signup('csrf@acme.example');
  const res = await call('POST', '/api/teams', { name: 'Team' }, { 'x-requested-with': '' });
  assert.equal(res.status, 403);
});

test('sample data produces a summary, budgets and recommendations', async () => {
  const call = await signup('sample@acme.example');
  assert.equal((await call('POST', '/api/sample')).status, 201);
  assert.equal((await call('POST', '/api/sample')).status, 409);

  const summary = await call('GET', '/api/summary?period=30d');
  assert.equal(summary.status, 200);
  assert.equal(summary.body.from, '2026-10-22');
  assert.equal(summary.body.daily.length, 30);
  assert.ok(summary.body.total > 50000, 'total ' + summary.body.total);
  const categories = summary.body.byCategory.map(c => c.name).sort();
  assert.deepEqual(categories, ['agent', 'license', 'model']);
  const sum = summary.body.byCategory.reduce((s, c) => s + c.cost, 0);
  assert.ok(Math.abs(sum - summary.body.total) < 1);
  assert.equal(summary.body.byTeam.length, 5);

  const budgets = await call('GET', '/api/budgets');
  assert.equal(budgets.body.month, '2026-11');
  assert.equal(budgets.body.teams.length, 5);

  const recs = (await call('GET', '/api/recommendations')).body.recommendations;
  const types = new Set(recs.map(r => r.type));
  for (const type of ['licenses', 'models', 'anomalies', 'hygiene']) assert.ok(types.has(type), 'missing ' + type + ' in ' + [...types]);
  assert.ok(recs.some(r => r.type === 'anomalies' && r.team === 'Engineering' && r.title.includes('2026-11-18')));

  const target = recs[0];
  assert.equal((await call('POST', '/api/recommendations/dismiss', { key: target.key })).status, 200);
  const after = (await call('GET', '/api/recommendations')).body.recommendations;
  assert.equal(after.find(r => r.key === target.key).dismissed, true);

  const records = await call('GET', '/api/records?period=30d&category=license');
  assert.ok(records.body.rows.every(r => r.category === 'license'));
  const csv = await call('GET', '/api/export.csv?period=30d');
  assert.match(csv.body, /^date,provider,category,item,team,project,quantity,unit,cost\r\n/);
});

test('CSV import validates rows and creates teams', async () => {
  const call = await signup('csv@acme.example');
  const bad = 'date,provider,category,item,team,cost\n2026-11-31,OpenAI,model,gpt,Product,10\n2026-11-02,OpenAI,thing,gpt,Product,10\n2026-11-02,OpenAI,model,gpt,Product,12.5\n';
  const rejected = await call('POST', '/api/imports?filename=bad.csv', bad);
  assert.equal(rejected.status, 422);
  assert.equal(rejected.body.errors.length, 2);
  assert.equal(rejected.body.validRows, 1);

  const partial = await call('POST', '/api/imports?filename=bad.csv&allowErrors=1', bad);
  assert.equal(partial.status, 201);
  assert.equal(partial.body.imported, 1);

  const good = 'date,provider,category,item,team,project,quantity,unit,cost\n2026-11-03,"Anthropic, PBC",models,claude,"Data, Science",,100,1k tokens,"$1,234.50"\n';
  const ok = await call('POST', '/api/imports?filename=good.csv', good);
  assert.equal(ok.status, 201);
  const teams = (await call('GET', '/api/teams')).body.teams.map(t => t.name).sort();
  assert.deepEqual(teams, ['Data, Science', 'Product']);
  const summary = (await call('GET', '/api/summary?period=month')).body;
  assert.equal(summary.total, 1247);

  const imports = (await call('GET', '/api/imports')).body.imports;
  assert.equal(imports.length, 2);
  await call('DELETE', '/api/imports/' + imports[0].id);
  assert.equal((await call('GET', '/api/summary?period=month')).body.total, 12.5);
});

test('API keys ingest usage and can be revoked; plan limits apply', async () => {
  const call = await signup('keys@acme.example');
  const created = await call('POST', '/api/keys', { name: 'Pipeline' });
  assert.equal(created.status, 201);
  assert.match(created.body.key, /^abh_/);
  const limited = await call('POST', '/api/keys', { name: 'Second' });
  assert.equal(limited.status, 402);
  assert.equal(limited.body.upgrade, true);

  const auth = { authorization: 'Bearer ' + created.body.key };
  const invalid = await fetch(base + '/api/v1/usage', { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ records: [{ date: 'nope' }] }) });
  assert.equal(invalid.status, 422);
  const res = await fetch(base + '/api/v1/usage', {
    method: 'POST', headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ records: [{ date: '2026-11-19', provider: 'OpenAI', category: 'model', item: 'gpt-4.1', team: 'Ops', quantity: 10, unit: '1k tokens', cost: 99.99 }] }),
  });
  assert.equal(res.status, 201);
  const summary = await (await fetch(base + '/api/v1/summary', { headers: auth })).json();
  assert.equal(summary.total, 99.99);

  await call('DELETE', '/api/keys/' + created.body.id);
  assert.equal((await fetch(base + '/api/v1/summary', { headers: auth })).status, 401);
});

test('teams, budgets and licenses are scoped to the workspace', async () => {
  const a = await signup('a@one.example', 'One');
  const b = await signup('b@two.example', 'Two');
  const team = await a('POST', '/api/teams', { name: 'Data', owner: 'Dana', budget: 5000, threshold: 75 });
  assert.equal(team.status, 201);
  assert.equal((await b('PATCH', '/api/teams/' + team.body.id, { budget: 1 })).status, 404);
  assert.equal((await b('DELETE', '/api/teams/' + team.body.id)).status, 404);
  assert.equal((await b('GET', '/api/teams')).body.teams.length, 0);

  assert.equal((await a('POST', '/api/licenses', { product: 'Copilot', provider: 'GitHub', seats: 10, activeSeats: 12, seatPrice: 19 })).status, 400);
  const license = await a('POST', '/api/licenses', { product: 'Copilot', provider: 'GitHub', seats: 10, activeSeats: 4, seatPrice: 19, teamId: team.body.id });
  assert.equal(license.status, 201);
  const recs = (await a('GET', '/api/recommendations')).body.recommendations;
  assert.equal(recs[0].type, 'licenses');
  assert.equal(recs[0].monthlySavings, 114);

  for (let i = 0; i < 4; i++) await a('POST', '/api/teams', { name: 'T' + i });
  assert.equal((await a('POST', '/api/teams', { name: 'One too many' })).status, 402);
});

test('invitations add members with roles; members are read-only', async () => {
  const owner = await signup('boss@team.example', 'Team Co');
  const invite = await owner('POST', '/api/invites', { email: 'new@team.example', role: 'member' });
  assert.equal(invite.status, 201);
  const guest = client();
  const info = await guest('GET', '/api/invites/' + invite.body.token);
  assert.equal(info.body.workspace, 'Team Co');
  assert.equal(info.body.existingAccount, false);
  assert.equal((await guest('POST', `/api/invites/${invite.body.token}/accept`, { name: 'New', password: 'another long password' })).status, 200);
  const me = (await guest('GET', '/api/me')).body;
  assert.equal(me.workspace.name, 'Team Co');
  assert.equal(me.role, 'member');
  assert.equal((await guest('POST', '/api/teams', { name: 'Nope' })).status, 403);
  assert.equal((await guest('GET', '/api/invites/' + invite.body.token)).status, 404);

  const members = (await owner('GET', '/api/members')).body.members;
  assert.equal(members.length, 2);
  const ownerId = members.find(m => m.role === 'owner').id;
  assert.equal((await owner('DELETE', '/api/members/' + ownerId)).status, 400);
});

test('leads, upgrade requests and the admin console', async () => {
  const visitor = client();
  assert.equal((await visitor('POST', '/api/leads', { name: 'Vee', email: 'bad', company: 'Co' })).status, 400);
  assert.equal((await visitor('POST', '/api/leads', { name: 'Vee', email: 'vee@co.example', company: 'Co', message: 'Hi' })).status, 201);

  const owner = await signup('grow@co.example', 'Grow Co');
  assert.equal((await owner('POST', '/api/upgrade-request', { plan: 'growth' })).status, 201);
  assert.equal((await owner('GET', '/api/admin/overview')).status, 404);

  const admin = await signup('admin@abhedit.example', 'ABHEDIT');
  const overview = (await admin('GET', '/api/admin/overview')).body;
  assert.ok(overview.leads.some(l => l.source === 'upgrade' && l.company === 'Grow Co'));
  const workspace = overview.workspaces.find(w => w.name === 'Grow Co');
  assert.equal((await admin('PATCH', '/api/admin/workspaces/' + workspace.id, { plan: 'growth' })).status, 200);
  assert.equal((await owner('GET', '/api/me')).body.workspace.plan.id, 'growth');
});

test('logout ends the session', async () => {
  const call = await signup('bye@acme.example');
  assert.equal((await call('POST', '/api/auth/logout')).status, 200);
  assert.equal((await call('GET', '/api/me')).status, 401);
});

test('sample spike is flagged on any day of the week', async () => {
  const { generateSample } = await import('../server/sample.js');
  const { openDatabase: open } = await import('../server/db.js');
  const { recommendations } = await import('../server/analytics.js');
  for (const today of ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-12', '2026-12-13']) {
    const db = open(':memory:');
    db.exec("INSERT INTO workspaces (id, name) VALUES (1, 'W')");
    const teamIds = new Map();
    const insert = db.prepare('INSERT INTO usage_records (workspace_id, date, provider, category, item, team_id, quantity, unit, cost) VALUES (1,?,?,?,?,?,?,?,?)');
    for (const r of generateSample(today)) {
      if (r.team && !teamIds.has(r.team)) teamIds.set(r.team, Number(db.prepare('INSERT INTO teams (workspace_id, name) VALUES (1, ?)').run(r.team).lastInsertRowid));
      insert.run(r.date, r.provider, r.category, r.item, teamIds.get(r.team) ?? null, r.quantity, r.unit, r.cost);
    }
    const recs = recommendations(db, 1, today);
    assert.ok(recs.some(r => r.type === 'anomalies' && r.team === 'Engineering'), 'no spike for ' + today);
  }
});
