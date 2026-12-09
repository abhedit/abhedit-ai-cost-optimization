import { transaction } from './db.js';
import { hashPassword, verifyPassword, randomToken, sha256, createRateLimiter } from './security.js';
import { plans, planFor } from './plans.js';
import { recordsFromCsv, normalizeRecord, toCsv, CSV_TEMPLATE, RECORD_COLUMNS, MAX_RECORDS_PER_REQUEST } from './records.js';
import { spendSummary, budgetStatus, recommendations, resolvePeriod, isoDate, addDays } from './analytics.js';
import { generateSample, SAMPLE_TEAMS, SAMPLE_LICENSES } from './sample.js';

const SESSION_DAYS = 30;
const COOKIE = 'abhedit_session';
const MAX_BODY = 8 * 1024 * 1024;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

const fail = (status, message, extra) => { throw new HttpError(status, message, extra); };

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new HttpError(413, 'Request body is too large (8 MB limit)'));
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function parseCookies(header = '') {
  return Object.fromEntries(header.split(';').map(part => part.trim().split('=')).filter(([k]) => k).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));
}

function str(value, { max = 200, required = false, label = 'Value' } = {}) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (required && !text) fail(400, `${label} is required`);
  if (text.length > max) fail(400, `${label} must be ${max} characters or fewer`);
  return text;
}

function num(value, { min = 0, max = 1e9, label = 'Value', integer = false } = {}) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) fail(400, `${label} must be ${integer ? 'a whole number' : 'a number'} between ${min} and ${max}`);
  return n;
}

function emailOf(value) {
  const email = str(value, { max: 254, required: true, label: 'Email' }).toLowerCase();
  if (!EMAIL.test(email)) fail(400, 'Enter a valid email address');
  return email;
}

function password(value) {
  if (typeof value !== 'string' || value.length < 10) fail(400, 'Password must be at least 10 characters');
  if (value.length > 200) fail(400, 'Password is too long');
  return value;
}

export function createApp({ db, now = () => new Date(), adminEmails = [], secureCookies = false } = {}) {
  const admins = new Set(adminEmails.map(e => e.trim().toLowerCase()).filter(Boolean));
  const loginLimiter = createRateLimiter({ limit: 10, windowMs: 15 * 60 * 1000 });
  const formLimiter = createRateLimiter({ limit: 20, windowMs: 60 * 60 * 1000 });
  const today = () => isoDate(now());
  const q = sql => db.prepare(sql);

  // ---------- sessions ----------
  function createSession(res, userId, workspaceId) {
    const token = randomToken();
    const expires = new Date(now().getTime() + SESSION_DAYS * 86400000);
    q('INSERT INTO sessions (token_hash, user_id, workspace_id, expires_at) VALUES (?,?,?,?)').run(sha256(token), userId, workspaceId, expires.toISOString());
    res.setHeader('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secureCookies ? '; Secure' : ''}`);
  }

  function clearSession(res) {
    res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureCookies ? '; Secure' : ''}`);
  }

  function loadSession(req) {
    const token = parseCookies(req.headers.cookie)[COOKIE];
    if (!token) return null;
    const session = q(`SELECT s.token_hash, s.workspace_id, s.expires_at, u.id AS user_id, u.email, u.name
      FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`).get(sha256(token));
    if (!session) return null;
    if (session.expires_at < now().toISOString()) {
      q('DELETE FROM sessions WHERE token_hash = ?').run(session.token_hash);
      return null;
    }
    let membership = session.workspace_id
      ? q('SELECT workspace_id, role FROM memberships WHERE user_id=? AND workspace_id=?').get(session.user_id, session.workspace_id)
      : null;
    if (!membership) {
      membership = q('SELECT workspace_id, role FROM memberships WHERE user_id=? ORDER BY created_at LIMIT 1').get(session.user_id) ?? null;
      q('UPDATE sessions SET workspace_id=? WHERE token_hash=?').run(membership?.workspace_id ?? null, session.token_hash);
    }
    const workspace = membership ? q('SELECT * FROM workspaces WHERE id=?').get(membership.workspace_id) : null;
    return {
      tokenHash: session.token_hash,
      user: { id: session.user_id, email: session.email, name: session.name },
      workspace,
      role: membership?.role ?? null,
      isAdmin: admins.has(session.email.toLowerCase()),
    };
  }

  function requireUser(ctx) {
    if (!ctx.session) fail(401, 'Sign in to continue');
    return ctx.session;
  }

  function requireWorkspace(ctx) {
    const session = requireUser(ctx);
    if (!session.workspace) fail(403, 'You are not a member of any workspace');
    return session;
  }

  function requireManager(ctx) {
    const session = requireWorkspace(ctx);
    if (session.role !== 'owner' && session.role !== 'admin') fail(403, 'Only workspace owners and admins can do this');
    return session;
  }

  function requireAdmin(ctx) {
    const session = requireUser(ctx);
    if (!session.isAdmin) fail(404, 'Not found');
    return session;
  }

  function countOf(sql, ...args) {
    return q(sql).get(...args).n;
  }

  function enforceLimit(workspace, kind, current) {
    const limit = planFor(workspace.plan).limits[kind];
    if (limit != null && current >= limit) {
      fail(402, `Your ${planFor(workspace.plan).name} plan includes up to ${limit} ${kind === 'apiKeys' ? 'API keys' : kind}. Upgrade to add more.`, { upgrade: true });
    }
  }

  function historyFloor(workspace) {
    const days = planFor(workspace.plan).limits.historyDays;
    return days == null ? null : addDays(today(), -(days - 1));
  }

  function periodFor(workspace, query) {
    const period = resolvePeriod({ period: query.get('period'), from: query.get('from'), to: query.get('to') }, today());
    const floor = historyFloor(workspace);
    if (floor && period.from < floor) {
      period.from = floor;
      period.limited = true;
    }
    if (period.to < period.from) period.to = period.from;
    if (period.limited) period.monthly = false;
    return period;
  }

  // ---------- data writes ----------
  function teamIdFor(workspaceId, name, cache, workspace) {
    if (!name) return null;
    const key = name.toLowerCase();
    if (cache.has(key)) return cache.get(key);
    let team = q('SELECT id FROM teams WHERE workspace_id=? AND name=?').get(workspaceId, name);
    if (!team) {
      const limit = planFor(workspace.plan).limits.teams;
      const count = countOf('SELECT COUNT(*) AS n FROM teams WHERE workspace_id=?', workspaceId);
      if (limit != null && count >= limit) {
        cache.set(key, null);
        return null;
      }
      const result = q('INSERT INTO teams (workspace_id, name) VALUES (?, ?)').run(workspaceId, name);
      team = { id: Number(result.lastInsertRowid) };
    }
    cache.set(key, team.id);
    return team.id;
  }

  function insertRecords(workspace, records, { source, filename = '', userId = null }) {
    return transaction(db, () => {
      const result = q('INSERT INTO imports (workspace_id, source, filename, row_count, created_by) VALUES (?,?,?,?,?)').run(workspace.id, source, filename, records.length, userId);
      const importId = Number(result.lastInsertRowid);
      const insert = q(`INSERT INTO usage_records (workspace_id, import_id, date, provider, category, item, team_id, project, quantity, unit, cost)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
      const cache = new Map();
      for (const r of records) {
        insert.run(workspace.id, importId, r.date, r.provider, r.category, r.item, teamIdFor(workspace.id, r.team, cache, workspace), r.project, r.quantity, r.unit, r.cost);
      }
      return importId;
    });
  }

  // ---------- routes ----------
  const routes = [];
  const route = (method, pattern, handler) => {
    const keys = [];
    const regex = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, key) => { keys.push(key); return '([^/]+)'; }) + '$');
    routes.push({ method, regex, keys, handler });
  };

  route('GET', '/api/health', () => ({ ok: true }));
  route('GET', '/api/plans', () => ({ plans: Object.values(plans) }));

  route('POST', '/api/leads', ctx => {
    if (!formLimiter(ctx.ip)) fail(429, 'Too many requests. Try again later.');
    const body = ctx.json();
    const lead = {
      name: str(body.name, { required: true, label: 'Name', max: 120 }),
      email: emailOf(body.email),
      company: str(body.company, { required: true, label: 'Company', max: 160 }),
      message: str(body.message, { label: 'Message', max: 4000 }),
    };
    q('INSERT INTO leads (name, email, company, message, source) VALUES (?,?,?,?,?)').run(lead.name, lead.email, lead.company, lead.message, str(body.source, { max: 40 }) || 'website');
    return { status: 201, body: { ok: true } };
  });

  route('POST', '/api/auth/signup', ctx => {
    if (!formLimiter(ctx.ip)) fail(429, 'Too many sign-ups from this network. Try again later.');
    const body = ctx.json();
    const name = str(body.name, { required: true, label: 'Name', max: 120 });
    const email = emailOf(body.email);
    const pass = password(body.password);
    const company = str(body.company, { required: true, label: 'Company', max: 160 });
    if (q('SELECT 1 FROM users WHERE email=?').get(email)) fail(409, 'An account with this email already exists. Sign in instead.');
    const { userId, workspaceId } = transaction(db, () => {
      const userId = Number(q('INSERT INTO users (email, name, password_hash) VALUES (?,?,?)').run(email, name, hashPassword(pass)).lastInsertRowid);
      const workspaceId = Number(q('INSERT INTO workspaces (name) VALUES (?)').run(company).lastInsertRowid);
      q("INSERT INTO memberships (user_id, workspace_id, role) VALUES (?,?,'owner')").run(userId, workspaceId);
      return { userId, workspaceId };
    });
    createSession(ctx.res, userId, workspaceId);
    return { status: 201, body: { ok: true } };
  });

  route('POST', '/api/auth/login', ctx => {
    const body = ctx.json();
    const email = String(body.email ?? '').trim().toLowerCase();
    if (!loginLimiter(ctx.ip + '|' + email)) fail(429, 'Too many sign-in attempts. Wait 15 minutes and try again.');
    const user = q('SELECT id, password_hash FROM users WHERE email=?').get(email);
    if (!user || !verifyPassword(String(body.password ?? ''), user.password_hash)) fail(401, 'Email or password is incorrect');
    createSession(ctx.res, user.id, null);
    return { ok: true };
  });

  route('POST', '/api/auth/logout', ctx => {
    if (ctx.session) q('DELETE FROM sessions WHERE token_hash=?').run(ctx.session.tokenHash);
    clearSession(ctx.res);
    return { ok: true };
  });

  route('GET', '/api/invites/:token', ctx => {
    const invite = q(`SELECT i.email, i.role, i.accepted_at, w.name AS workspace FROM invites i JOIN workspaces w ON w.id=i.workspace_id WHERE i.token_hash=?`).get(sha256(ctx.params.token));
    if (!invite || invite.accepted_at) fail(404, 'This invitation is no longer valid');
    const existing = !!q('SELECT 1 FROM users WHERE email=?').get(invite.email);
    return { email: invite.email, role: invite.role, workspace: invite.workspace, existingAccount: existing };
  });

  route('POST', '/api/invites/:token/accept', ctx => {
    const invite = q('SELECT * FROM invites WHERE token_hash=?').get(sha256(ctx.params.token));
    if (!invite || invite.accepted_at) fail(404, 'This invitation is no longer valid');
    const body = ctx.json();
    let user = q('SELECT id, password_hash FROM users WHERE email=?').get(invite.email);
    if (user) {
      const signedInAsInvitee = ctx.session?.user.id === user.id;
      if (!signedInAsInvitee && !verifyPassword(String(body.password ?? ''), user.password_hash)) fail(401, 'Password is incorrect');
    } else {
      const name = str(body.name, { required: true, label: 'Name', max: 120 });
      user = { id: Number(q('INSERT INTO users (email, name, password_hash) VALUES (?,?,?)').run(invite.email, name, hashPassword(password(body.password))).lastInsertRowid) };
    }
    transaction(db, () => {
      q('INSERT OR IGNORE INTO memberships (user_id, workspace_id, role) VALUES (?,?,?)').run(user.id, invite.workspace_id, invite.role);
      q("UPDATE invites SET accepted_at=datetime('now') WHERE id=?").run(invite.id);
    });
    if (ctx.session) q('DELETE FROM sessions WHERE token_hash=?').run(ctx.session.tokenHash);
    createSession(ctx.res, user.id, invite.workspace_id);
    return { ok: true };
  });

  route('GET', '/api/me', ctx => {
    const session = requireUser(ctx);
    const workspaces = q(`SELECT w.id, w.name, m.role FROM memberships m JOIN workspaces w ON w.id=m.workspace_id WHERE m.user_id=? ORDER BY w.name`).all(session.user.id);
    const workspace = session.workspace;
    return {
      user: session.user,
      isAdmin: session.isAdmin,
      role: session.role,
      workspaces,
      workspace: workspace && {
        id: workspace.id,
        name: workspace.name,
        plan: planFor(workspace.plan),
        hasData: !!q('SELECT 1 FROM usage_records WHERE workspace_id=? LIMIT 1').get(workspace.id),
        usage: {
          members: countOf('SELECT COUNT(*) AS n FROM memberships WHERE workspace_id=?', workspace.id),
          teams: countOf('SELECT COUNT(*) AS n FROM teams WHERE workspace_id=?', workspace.id),
          apiKeys: countOf('SELECT COUNT(*) AS n FROM api_keys WHERE workspace_id=? AND revoked_at IS NULL', workspace.id),
        },
      },
      today: today(),
    };
  });

  route('PATCH', '/api/me', ctx => {
    const session = requireUser(ctx);
    const name = str(ctx.json().name, { required: true, label: 'Name', max: 120 });
    q('UPDATE users SET name=? WHERE id=?').run(name, session.user.id);
    return { ok: true };
  });

  route('POST', '/api/me/password', ctx => {
    const session = requireUser(ctx);
    const body = ctx.json();
    const user = q('SELECT password_hash FROM users WHERE id=?').get(session.user.id);
    if (!verifyPassword(String(body.current ?? ''), user.password_hash)) fail(400, 'Current password is incorrect');
    q('UPDATE users SET password_hash=? WHERE id=?').run(hashPassword(password(body.next)), session.user.id);
    q('DELETE FROM sessions WHERE user_id=? AND token_hash != ?').run(session.user.id, session.tokenHash);
    return { ok: true };
  });

  route('POST', '/api/me/workspace', ctx => {
    const session = requireUser(ctx);
    const id = Number(ctx.json().workspaceId);
    if (!q('SELECT 1 FROM memberships WHERE user_id=? AND workspace_id=?').get(session.user.id, id)) fail(404, 'Workspace not found');
    q('UPDATE sessions SET workspace_id=? WHERE token_hash=?').run(id, session.tokenHash);
    return { ok: true };
  });

  route('POST', '/api/workspaces', ctx => {
    const session = requireUser(ctx);
    const name = str(ctx.json().name, { required: true, label: 'Workspace name', max: 160 });
    const id = transaction(db, () => {
      const id = Number(q('INSERT INTO workspaces (name) VALUES (?)').run(name).lastInsertRowid);
      q("INSERT INTO memberships (user_id, workspace_id, role) VALUES (?,?,'owner')").run(session.user.id, id);
      return id;
    });
    q('UPDATE sessions SET workspace_id=? WHERE token_hash=?').run(id, session.tokenHash);
    return { status: 201, body: { id } };
  });

  route('PATCH', '/api/workspace', ctx => {
    const session = requireManager(ctx);
    const name = str(ctx.json().name, { required: true, label: 'Workspace name', max: 160 });
    q('UPDATE workspaces SET name=? WHERE id=?').run(name, session.workspace.id);
    return { ok: true };
  });

  route('DELETE', '/api/workspace/data', ctx => {
    const session = requireManager(ctx);
    transaction(db, () => {
      q('DELETE FROM usage_records WHERE workspace_id=?').run(session.workspace.id);
      q('DELETE FROM imports WHERE workspace_id=?').run(session.workspace.id);
      q('DELETE FROM licenses WHERE workspace_id=?').run(session.workspace.id);
      q('DELETE FROM dismissed_recommendations WHERE workspace_id=?').run(session.workspace.id);
    });
    return { ok: true };
  });

  // ---------- analytics ----------
  route('GET', '/api/summary', ctx => {
    const { workspace } = requireWorkspace(ctx);
    const period = periodFor(workspace, ctx.query);
    return { period, ...spendSummary(db, workspace.id, period) };
  });

  route('GET', '/api/budgets', ctx => {
    const { workspace } = requireWorkspace(ctx);
    return budgetStatus(db, workspace.id, today());
  });

  route('GET', '/api/recommendations', ctx => {
    const { workspace } = requireWorkspace(ctx);
    return { recommendations: recommendations(db, workspace.id, today()) };
  });

  route('POST', '/api/recommendations/dismiss', ctx => {
    const { workspace } = requireManager(ctx);
    const body = ctx.json();
    const key = str(body.key, { required: true, label: 'Key', max: 300 });
    if (body.dismissed === false) q('DELETE FROM dismissed_recommendations WHERE workspace_id=? AND rec_key=?').run(workspace.id, key);
    else q('INSERT OR IGNORE INTO dismissed_recommendations (workspace_id, rec_key) VALUES (?,?)').run(workspace.id, key);
    return { ok: true };
  });

  function recordFilter(workspace, query) {
    const period = periodFor(workspace, query);
    const where = ['u.workspace_id = ?', 'u.date BETWEEN ? AND ?'];
    const args = [workspace.id, period.from, period.to];
    const category = query.get('category');
    if (category) { where.push('u.category = ?'); args.push(category); }
    const provider = query.get('provider');
    if (provider) { where.push('u.provider = ?'); args.push(provider); }
    const team = query.get('team');
    if (team === 'none') where.push('u.team_id IS NULL');
    else if (team) { where.push('u.team_id = ?'); args.push(Number(team)); }
    const search = query.get('q');
    if (search) { where.push('(u.item LIKE ? OR u.project LIKE ?)'); args.push('%' + search + '%', '%' + search + '%'); }
    return { period, where: where.join(' AND '), args };
  }

  route('GET', '/api/records', ctx => {
    const { workspace } = requireWorkspace(ctx);
    const { period, where, args } = recordFilter(workspace, ctx.query);
    const pageSize = 50;
    const page = Math.max(1, Math.floor(Number(ctx.query.get('page')) || 1));
    const totals = q(`SELECT COUNT(*) AS n, COALESCE(SUM(cost),0) AS cost FROM usage_records u WHERE ${where}`).get(...args);
    const rows = q(`SELECT u.id, u.date, u.provider, u.category, u.item, t.name AS team, u.project, u.quantity, u.unit, u.cost
      FROM usage_records u LEFT JOIN teams t ON t.id=u.team_id WHERE ${where} ORDER BY u.date DESC, u.cost DESC LIMIT ? OFFSET ?`).all(...args, pageSize, (page - 1) * pageSize);
    const providers = q('SELECT DISTINCT provider FROM usage_records WHERE workspace_id=? ORDER BY provider').all(workspace.id).map(r => r.provider);
    return { period, page, pageSize, total: totals.n, totalCost: Math.round(totals.cost * 100) / 100, rows, providers };
  });

  route('GET', '/api/export.csv', ctx => {
    const { workspace } = requireWorkspace(ctx);
    const { period, where, args } = recordFilter(workspace, ctx.query);
    const rows = q(`SELECT u.date, u.provider, u.category, u.item, COALESCE(t.name,'') AS team, u.project, u.quantity, u.unit, u.cost
      FROM usage_records u LEFT JOIN teams t ON t.id=u.team_id WHERE ${where} ORDER BY u.date, u.provider, u.item`).all(...args);
    return {
      raw: toCsv([RECORD_COLUMNS, ...rows.map(r => RECORD_COLUMNS.map(c => r[c]))]),
      type: 'text/csv; charset=utf-8',
      headers: { 'Content-Disposition': `attachment; filename="abhedit-spend-${period.from}-to-${period.to}.csv"` },
    };
  });

  route('GET', '/api/template.csv', () => ({
    raw: CSV_TEMPLATE, type: 'text/csv; charset=utf-8',
    headers: { 'Content-Disposition': 'attachment; filename="abhedit-import-template.csv"' },
  }));

  // ---------- imports ----------
  route('GET', '/api/imports', ctx => {
    const { workspace } = requireWorkspace(ctx);
    return {
      imports: q(`SELECT i.id, i.source, i.filename, i.row_count AS rows, i.created_at AS createdAt, u.name AS createdBy,
          (SELECT COALESCE(SUM(cost),0) FROM usage_records r WHERE r.import_id=i.id) AS cost
        FROM imports i LEFT JOIN users u ON u.id=i.created_by WHERE i.workspace_id=? ORDER BY i.id DESC LIMIT 100`).all(workspace.id),
    };
  });

  route('POST', '/api/imports', ctx => {
    const session = requireManager(ctx);
    const { records, errors } = recordsFromCsv(ctx.body);
    if (records.length > MAX_RECORDS_PER_REQUEST * 10) fail(413, 'Split files larger than 50,000 rows into several imports');
    if (errors.length && ctx.query.get('allowErrors') !== '1') {
      return { status: 422, body: { error: `${errors.length} row${errors.length === 1 ? '' : 's'} could not be read`, errors: errors.slice(0, 50), validRows: records.length } };
    }
    if (!records.length) fail(400, 'The file has no rows to import');
    const filename = str(ctx.query.get('filename') ?? '', { max: 200 });
    const id = insertRecords(session.workspace, records, { source: 'csv', filename, userId: session.user.id });
    return { status: 201, body: { id, imported: records.length, skipped: errors.length } };
  });

  route('DELETE', '/api/imports/:id', ctx => {
    const { workspace } = requireManager(ctx);
    const result = q('DELETE FROM imports WHERE id=? AND workspace_id=?').run(Number(ctx.params.id), workspace.id);
    if (!result.changes) fail(404, 'Import not found');
    return { ok: true };
  });

  route('POST', '/api/sample', ctx => {
    const session = requireManager(ctx);
    const { workspace } = session;
    if (q("SELECT 1 FROM imports WHERE workspace_id=? AND source='sample'").get(workspace.id)) fail(409, 'Sample data is already loaded');
    const day = today();
    transaction(db, () => {
      for (const team of SAMPLE_TEAMS) {
        q(`INSERT INTO teams (workspace_id, name, owner_name, monthly_budget) VALUES (?,?,?,?)
          ON CONFLICT (workspace_id, name) DO UPDATE SET owner_name=excluded.owner_name, monthly_budget=excluded.monthly_budget`).run(workspace.id, team.name, team.owner, team.budget);
      }
      for (const license of SAMPLE_LICENSES) {
        const team = q('SELECT id FROM teams WHERE workspace_id=? AND name=?').get(workspace.id, license.team);
        q('INSERT INTO licenses (workspace_id, team_id, product, provider, seats, active_seats, seat_price) VALUES (?,?,?,?,?,?,?)')
          .run(workspace.id, team?.id ?? null, license.product, license.provider, license.seats, license.active, license.price);
      }
    });
    // Sample teams are created above, so the plan's team limit does not drop rows here.
    const id = insertRecords({ ...workspace, plan: 'enterprise' }, generateSample(day), { source: 'sample', filename: 'ABHEDIT sample data', userId: session.user.id });
    return { status: 201, body: { id } };
  });

  // ---------- teams & budgets ----------
  function teamInput(body, partial = false) {
    const team = {};
    if (!partial || body.name !== undefined) team.name = str(body.name, { required: true, label: 'Team name', max: 80 });
    if (!partial || body.owner !== undefined) team.owner_name = str(body.owner, { label: 'Budget owner', max: 120 });
    if (!partial || body.budget !== undefined) team.monthly_budget = num(body.budget ?? 0, { label: 'Monthly budget' });
    if (!partial || body.threshold !== undefined) team.alert_threshold = num(body.threshold ?? 80, { min: 1, max: 100, integer: true, label: 'Alert threshold' });
    return team;
  }

  route('GET', '/api/teams', ctx => {
    const { workspace } = requireWorkspace(ctx);
    return { teams: q('SELECT id, name, owner_name AS owner, monthly_budget AS budget, alert_threshold AS threshold FROM teams WHERE workspace_id=? ORDER BY name').all(workspace.id) };
  });

  route('POST', '/api/teams', ctx => {
    const { workspace } = requireManager(ctx);
    enforceLimit(workspace, 'teams', countOf('SELECT COUNT(*) AS n FROM teams WHERE workspace_id=?', workspace.id));
    const team = teamInput(ctx.json());
    if (q('SELECT 1 FROM teams WHERE workspace_id=? AND name=?').get(workspace.id, team.name)) fail(409, 'A team with this name already exists');
    const result = q('INSERT INTO teams (workspace_id, name, owner_name, monthly_budget, alert_threshold) VALUES (?,?,?,?,?)')
      .run(workspace.id, team.name, team.owner_name, team.monthly_budget, team.alert_threshold);
    return { status: 201, body: { id: Number(result.lastInsertRowid) } };
  });

  route('PATCH', '/api/teams/:id', ctx => {
    const { workspace } = requireManager(ctx);
    const id = Number(ctx.params.id);
    if (!q('SELECT 1 FROM teams WHERE id=? AND workspace_id=?').get(id, workspace.id)) fail(404, 'Team not found');
    const team = teamInput(ctx.json(), true);
    if (team.name && q('SELECT 1 FROM teams WHERE workspace_id=? AND name=? AND id != ?').get(workspace.id, team.name, id)) fail(409, 'A team with this name already exists');
    const fields = Object.keys(team);
    if (fields.length) q(`UPDATE teams SET ${fields.map(f => f + '=?').join(', ')} WHERE id=?`).run(...fields.map(f => team[f]), id);
    return { ok: true };
  });

  route('DELETE', '/api/teams/:id', ctx => {
    const { workspace } = requireManager(ctx);
    const result = q('DELETE FROM teams WHERE id=? AND workspace_id=?').run(Number(ctx.params.id), workspace.id);
    if (!result.changes) fail(404, 'Team not found');
    return { ok: true };
  });

  // ---------- licenses ----------
  function licenseInput(workspace, body) {
    const seats = num(body.seats, { min: 1, max: 1e6, integer: true, label: 'Seats' });
    const active = num(body.activeSeats, { min: 0, max: 1e6, integer: true, label: 'Active seats' });
    if (active > seats) fail(400, 'Active seats cannot be more than seats');
    let teamId = body.teamId ? Number(body.teamId) : null;
    if (teamId && !q('SELECT 1 FROM teams WHERE id=? AND workspace_id=?').get(teamId, workspace.id)) fail(400, 'Team not found');
    return {
      product: str(body.product, { required: true, label: 'Product', max: 120 }),
      provider: str(body.provider, { required: true, label: 'Vendor', max: 80 }),
      seats, active_seats: active,
      seat_price: num(body.seatPrice, { label: 'Price per seat' }),
      team_id: teamId,
    };
  }

  route('GET', '/api/licenses', ctx => {
    const { workspace } = requireWorkspace(ctx);
    return {
      licenses: q(`SELECT l.id, l.product, l.provider, l.seats, l.active_seats AS activeSeats, l.seat_price AS seatPrice, l.team_id AS teamId, t.name AS team
        FROM licenses l LEFT JOIN teams t ON t.id=l.team_id WHERE l.workspace_id=? ORDER BY l.product`).all(workspace.id),
    };
  });

  route('POST', '/api/licenses', ctx => {
    const { workspace } = requireManager(ctx);
    const l = licenseInput(workspace, ctx.json());
    const result = q('INSERT INTO licenses (workspace_id, team_id, product, provider, seats, active_seats, seat_price) VALUES (?,?,?,?,?,?,?)')
      .run(workspace.id, l.team_id, l.product, l.provider, l.seats, l.active_seats, l.seat_price);
    return { status: 201, body: { id: Number(result.lastInsertRowid) } };
  });

  route('PATCH', '/api/licenses/:id', ctx => {
    const { workspace } = requireManager(ctx);
    const id = Number(ctx.params.id);
    if (!q('SELECT 1 FROM licenses WHERE id=? AND workspace_id=?').get(id, workspace.id)) fail(404, 'License not found');
    const l = licenseInput(workspace, ctx.json());
    q('UPDATE licenses SET team_id=?, product=?, provider=?, seats=?, active_seats=?, seat_price=? WHERE id=?')
      .run(l.team_id, l.product, l.provider, l.seats, l.active_seats, l.seat_price, id);
    return { ok: true };
  });

  route('DELETE', '/api/licenses/:id', ctx => {
    const { workspace } = requireManager(ctx);
    const result = q('DELETE FROM licenses WHERE id=? AND workspace_id=?').run(Number(ctx.params.id), workspace.id);
    if (!result.changes) fail(404, 'License not found');
    return { ok: true };
  });

  // ---------- API keys ----------
  route('GET', '/api/keys', ctx => {
    const { workspace } = requireManager(ctx);
    return {
      keys: q(`SELECT k.id, k.name, k.prefix, k.created_at AS createdAt, k.last_used_at AS lastUsedAt, u.name AS createdBy
        FROM api_keys k LEFT JOIN users u ON u.id=k.created_by WHERE k.workspace_id=? AND k.revoked_at IS NULL ORDER BY k.id DESC`).all(workspace.id),
    };
  });

  route('POST', '/api/keys', ctx => {
    const session = requireManager(ctx);
    const { workspace } = session;
    enforceLimit(workspace, 'apiKeys', countOf('SELECT COUNT(*) AS n FROM api_keys WHERE workspace_id=? AND revoked_at IS NULL', workspace.id));
    const name = str(ctx.json().name, { required: true, label: 'Key name', max: 80 });
    const key = 'abh_' + randomToken(24);
    const result = q('INSERT INTO api_keys (workspace_id, name, prefix, key_hash, created_by) VALUES (?,?,?,?,?)')
      .run(workspace.id, name, key.slice(0, 10), sha256(key), session.user.id);
    return { status: 201, body: { id: Number(result.lastInsertRowid), key } };
  });

  route('DELETE', '/api/keys/:id', ctx => {
    const { workspace } = requireManager(ctx);
    const result = q("UPDATE api_keys SET revoked_at=datetime('now') WHERE id=? AND workspace_id=? AND revoked_at IS NULL").run(Number(ctx.params.id), workspace.id);
    if (!result.changes) fail(404, 'Key not found');
    return { ok: true };
  });

  // ---------- members ----------
  route('GET', '/api/members', ctx => {
    const { workspace } = requireWorkspace(ctx);
    return {
      members: q(`SELECT u.id, u.name, u.email, m.role, m.created_at AS joinedAt FROM memberships m JOIN users u ON u.id=m.user_id
        WHERE m.workspace_id=? ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, u.name`).all(workspace.id),
      invites: q('SELECT id, email, role, created_at AS createdAt FROM invites WHERE workspace_id=? AND accepted_at IS NULL ORDER BY id DESC').all(workspace.id),
    };
  });

  route('POST', '/api/invites', ctx => {
    const session = requireManager(ctx);
    const { workspace } = session;
    const body = ctx.json();
    const email = emailOf(body.email);
    const role = body.role === 'admin' ? 'admin' : 'member';
    const pending = countOf('SELECT COUNT(*) AS n FROM invites WHERE workspace_id=? AND accepted_at IS NULL', workspace.id);
    enforceLimit(workspace, 'members', countOf('SELECT COUNT(*) AS n FROM memberships WHERE workspace_id=?', workspace.id) + pending);
    if (q('SELECT 1 FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=? AND u.email=?').get(workspace.id, email)) fail(409, 'This person is already a member');
    q('DELETE FROM invites WHERE workspace_id=? AND email=? AND accepted_at IS NULL').run(workspace.id, email);
    const token = randomToken();
    q('INSERT INTO invites (workspace_id, email, role, token_hash, invited_by) VALUES (?,?,?,?,?)').run(workspace.id, email, role, sha256(token), session.user.id);
    return { status: 201, body: { token, path: `/invite.html#${token}` } };
  });

  route('DELETE', '/api/invites/:id', ctx => {
    const { workspace } = requireManager(ctx);
    const result = q('DELETE FROM invites WHERE id=? AND workspace_id=? AND accepted_at IS NULL').run(Number(ctx.params.id), workspace.id);
    if (!result.changes) fail(404, 'Invitation not found');
    return { ok: true };
  });

  route('PATCH', '/api/members/:id', ctx => {
    const session = requireManager(ctx);
    const id = Number(ctx.params.id);
    const role = ctx.json().role;
    if (!['owner', 'admin', 'member'].includes(role)) fail(400, 'Role must be owner, admin or member');
    const target = q('SELECT role FROM memberships WHERE user_id=? AND workspace_id=?').get(id, session.workspace.id);
    if (!target) fail(404, 'Member not found');
    if ((role === 'owner' || target.role === 'owner') && session.role !== 'owner') fail(403, 'Only an owner can change ownership');
    if (target.role === 'owner' && role !== 'owner' && countOf("SELECT COUNT(*) AS n FROM memberships WHERE workspace_id=? AND role='owner'", session.workspace.id) === 1) fail(400, 'A workspace needs at least one owner');
    q('UPDATE memberships SET role=? WHERE user_id=? AND workspace_id=?').run(role, id, session.workspace.id);
    return { ok: true };
  });

  route('DELETE', '/api/members/:id', ctx => {
    const session = requireWorkspace(ctx);
    const id = Number(ctx.params.id);
    const self = id === session.user.id;
    if (!self && session.role !== 'owner' && session.role !== 'admin') fail(403, 'Only workspace owners and admins can do this');
    const target = q('SELECT role FROM memberships WHERE user_id=? AND workspace_id=?').get(id, session.workspace.id);
    if (!target) fail(404, 'Member not found');
    if (target.role === 'owner' && !self && session.role !== 'owner') fail(403, 'Only an owner can remove an owner');
    if (target.role === 'owner' && countOf("SELECT COUNT(*) AS n FROM memberships WHERE workspace_id=? AND role='owner'", session.workspace.id) === 1) fail(400, 'A workspace needs at least one owner');
    q('DELETE FROM memberships WHERE user_id=? AND workspace_id=?').run(id, session.workspace.id);
    return { ok: true };
  });

  route('POST', '/api/upgrade-request', ctx => {
    const session = requireManager(ctx);
    const body = ctx.json();
    const plan = plans[body.plan];
    if (!plan || plan.id === 'starter') fail(400, 'Choose Growth or Enterprise');
    const message = `Upgrade request: ${plan.name} plan for workspace "${session.workspace.name}" (#${session.workspace.id}).\n\n${str(body.message, { max: 4000 })}`;
    q("INSERT INTO leads (name, email, company, message, source, workspace_id) VALUES (?,?,?,?, 'upgrade', ?)")
      .run(session.user.name, session.user.email, session.workspace.name, message, session.workspace.id);
    return { status: 201, body: { ok: true } };
  });

  // ---------- ABHEDIT admin console ----------
  route('GET', '/api/admin/overview', ctx => {
    requireAdmin(ctx);
    return {
      leads: q('SELECT * FROM leads ORDER BY id DESC LIMIT 200').all(),
      workspaces: q(`SELECT w.id, w.name, w.plan, w.created_at AS createdAt,
          (SELECT COUNT(*) FROM memberships m WHERE m.workspace_id=w.id) AS members,
          (SELECT COUNT(*) FROM usage_records r WHERE r.workspace_id=w.id) AS records,
          (SELECT COALESCE(SUM(cost),0) FROM usage_records r WHERE r.workspace_id=w.id AND r.date >= ?) AS spend30,
          (SELECT u.email FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.workspace_id=w.id AND m.role='owner' ORDER BY m.created_at LIMIT 1) AS owner
        FROM workspaces w ORDER BY w.id DESC`).all(addDays(today(), -29)),
      users: countOf('SELECT COUNT(*) AS n FROM users'),
    };
  });

  route('PATCH', '/api/admin/workspaces/:id', ctx => {
    requireAdmin(ctx);
    const plan = ctx.json().plan;
    if (!plans[plan]) fail(400, 'Unknown plan');
    const result = q('UPDATE workspaces SET plan=? WHERE id=?').run(plan, Number(ctx.params.id));
    if (!result.changes) fail(404, 'Workspace not found');
    return { ok: true };
  });

  route('PATCH', '/api/admin/leads/:id', ctx => {
    requireAdmin(ctx);
    const status = ctx.json().status;
    if (!['new', 'contacted', 'won', 'closed'].includes(status)) fail(400, 'Unknown status');
    const result = q('UPDATE leads SET status=? WHERE id=?').run(status, Number(ctx.params.id));
    if (!result.changes) fail(404, 'Lead not found');
    return { ok: true };
  });

  // ---------- public ingestion API (API key auth) ----------
  function apiKeyWorkspace(req) {
    const match = /^Bearer\s+(abh_[\w-]+)$/.exec(req.headers.authorization ?? '');
    if (!match) fail(401, 'Send an API key as "Authorization: Bearer abh_..."');
    const key = q('SELECT id, workspace_id FROM api_keys WHERE key_hash=? AND revoked_at IS NULL').get(sha256(match[1]));
    if (!key) fail(401, 'API key is invalid or revoked');
    q("UPDATE api_keys SET last_used_at=datetime('now') WHERE id=?").run(key.id);
    return q('SELECT * FROM workspaces WHERE id=?').get(key.workspace_id);
  }

  route('POST', '/api/v1/usage', ctx => {
    const workspace = apiKeyWorkspace(ctx.req);
    const body = ctx.json();
    const input = Array.isArray(body) ? body : body.records;
    if (!Array.isArray(input) || input.length === 0) fail(400, 'Send {"records": [...]} with at least one record');
    if (input.length > MAX_RECORDS_PER_REQUEST) fail(413, `Send at most ${MAX_RECORDS_PER_REQUEST} records per request`);
    const records = [];
    const errors = [];
    input.forEach((raw, index) => {
      const { record, error } = normalizeRecord(raw ?? {});
      if (error) errors.push({ index, error });
      else records.push(record);
    });
    if (errors.length) return { status: 422, body: { error: 'Some records are invalid; nothing was saved', errors: errors.slice(0, 50) } };
    const id = insertRecords(workspace, records, { source: 'api', filename: str(body.source, { max: 120 }) || 'API' });
    return { status: 201, body: { importId: id, accepted: records.length } };
  });

  route('GET', '/api/v1/summary', ctx => {
    const workspace = apiKeyWorkspace(ctx.req);
    const period = periodFor(workspace, ctx.query);
    const summary = spendSummary(db, workspace.id, period);
    return { period, total: summary.total, previous: summary.previous, byCategory: summary.byCategory, byProvider: summary.byProvider, byTeam: summary.byTeam };
  });

  // ---------- dispatcher ----------
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const send = (status, payload, type = 'application/json; charset=utf-8', headers = {}) => {
      res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...headers });
      res.end(type.startsWith('application/json') ? JSON.stringify(payload) : payload);
    };
    try {
      const matches = routes.filter(r => r.regex.test(url.pathname));
      if (!matches.length) fail(404, 'Not found');
      const match = matches.find(r => r.method === req.method);
      if (!match) fail(405, 'Method not allowed');
      const session = loadSession(req);
      const usesApiKey = url.pathname.startsWith('/api/v1/');
      // Cookie-authenticated writes must carry a header a cross-site form cannot set.
      if (req.method !== 'GET' && !usesApiKey && req.headers['x-requested-with'] !== 'abhedit') fail(403, 'Missing X-Requested-With header');
      const body = req.method === 'GET' ? '' : await readBody(req);
      const params = Object.fromEntries(match.keys.map((key, i) => [key, decodeURIComponent(url.pathname.match(match.regex)[i + 1])]));
      const ctx = {
        req, res, params, session, body, query: url.searchParams,
        ip: req.socket.remoteAddress ?? '',
        json() {
          if (!body) return {};
          try { return JSON.parse(body); } catch { fail(400, 'Request body must be valid JSON'); }
        },
      };
      const result = await match.handler(ctx);
      if (result?.raw !== undefined) send(200, result.raw, result.type, result.headers);
      else if (result?.status) send(result.status, result.body);
      else send(200, result ?? { ok: true });
    } catch (error) {
      if (error instanceof HttpError) send(error.status, { error: error.message, ...error.extra });
      else {
        console.error(error);
        send(500, { error: 'Something went wrong on our side. Try again.' });
      }
    }
  };
}
