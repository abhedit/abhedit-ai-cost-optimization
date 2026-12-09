// Spend aggregation, budget status and savings recommendations for one workspace.

const DAY = 86400000;

export function isoDate(date) {
  return date.toISOString().slice(0, 10);
}

export function addDays(iso, days) {
  return isoDate(new Date(Date.parse(iso + 'T00:00:00Z') + days * DAY));
}

function daysBetween(from, to) {
  return Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / DAY) + 1;
}

function monthStart(iso) {
  return iso.slice(0, 8) + '01';
}

function daysInMonth(iso) {
  const [year, month] = iso.split('-').map(Number);
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

// Resolves a named period ("month", "last-month", "30d", "90d") or an explicit range.
// Calendar-month periods compare with the same days of the month before, so monthly
// license charges land in both windows; other periods compare with the preceding window.
export function resolvePeriod({ period, from, to }, today) {
  const isDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value ?? '');
  if (isDate(from) && isDate(to) && from <= to) return { from, to, label: from + ' to ' + to };
  switch (period) {
    case 'last-month': {
      const end = addDays(monthStart(today), -1);
      return { from: monthStart(end), to: end, label: 'Last month', monthly: true };
    }
    case '30d': return { from: addDays(today, -29), to: today, label: 'Last 30 days' };
    case '90d': return { from: addDays(today, -89), to: today, label: 'Last 90 days' };
    default: return { from: monthStart(today), to: today, label: 'This month', monthly: true };
  }
}

export function comparisonWindow({ from, to, monthly }) {
  if (monthly) {
    const previousStart = monthStart(addDays(from, -1));
    const lastDay = previousStart.slice(0, 8) + String(daysInMonth(previousStart)).padStart(2, '0');
    const sameDay = previousStart.slice(0, 8) + to.slice(8, 10);
    return { from: previousStart, to: sameDay < lastDay ? sameDay : lastDay };
  }
  const length = daysBetween(from, to);
  return { from: addDays(from, -length), to: addDays(from, -1) };
}

function round(value) {
  return Math.round(value * 100) / 100;
}

export function spendSummary(db, workspaceId, { from, to, monthly = false }) {
  const { from: previousFrom, to: previousTo } = comparisonWindow({ from, to, monthly });
  const scalar = (sql, ...args) => db.prepare(sql).get(workspaceId, ...args);
  const all = (sql, ...args) => db.prepare(sql).all(workspaceId, ...args);

  const total = scalar('SELECT COALESCE(SUM(cost),0) AS v FROM usage_records WHERE workspace_id=? AND date BETWEEN ? AND ?', from, to).v;
  const previous = scalar('SELECT COALESCE(SUM(cost),0) AS v FROM usage_records WHERE workspace_id=? AND date BETWEEN ? AND ?', previousFrom, previousTo).v;
  const unattributed = scalar('SELECT COALESCE(SUM(cost),0) AS v FROM usage_records WHERE workspace_id=? AND date BETWEEN ? AND ? AND team_id IS NULL', from, to).v;
  const recordCount = scalar('SELECT COUNT(*) AS v FROM usage_records WHERE workspace_id=?').v;

  const byCategory = all(`SELECT category AS name, SUM(cost) AS cost FROM usage_records
    WHERE workspace_id=? AND date BETWEEN ? AND ? GROUP BY category ORDER BY cost DESC`, from, to);
  const byProvider = all(`SELECT provider AS name, SUM(cost) AS cost FROM usage_records
    WHERE workspace_id=? AND date BETWEEN ? AND ? GROUP BY provider ORDER BY cost DESC`, from, to);
  const byTeam = all(`SELECT t.id, t.name, t.owner_name AS owner, t.monthly_budget AS budget,
      COALESCE(SUM(CASE WHEN u.category='model' THEN u.cost END),0) AS model,
      COALESCE(SUM(CASE WHEN u.category='license' THEN u.cost END),0) AS license,
      COALESCE(SUM(CASE WHEN u.category='agent' THEN u.cost END),0) AS agent,
      COALESCE(SUM(u.cost),0) AS cost
    FROM teams t LEFT JOIN usage_records u ON u.team_id=t.id AND u.date BETWEEN ?2 AND ?3
    WHERE t.workspace_id=?1 GROUP BY t.id ORDER BY cost DESC, t.name`, from, to);
  const topItems = all(`SELECT item AS name, provider, category, SUM(cost) AS cost, SUM(quantity) AS quantity, MAX(unit) AS unit
    FROM usage_records WHERE workspace_id=? AND date BETWEEN ? AND ? GROUP BY item, provider, category ORDER BY cost DESC LIMIT 10`, from, to);
  // Licenses are billed in monthly lumps, so the daily series shows usage-based spend only.
  const dailyRows = all(`SELECT date, SUM(cost) AS cost FROM usage_records
    WHERE workspace_id=? AND date BETWEEN ? AND ? AND category != 'license' GROUP BY date`, from, to);
  const dailyMap = new Map(dailyRows.map(row => [row.date, row.cost]));
  const daily = [];
  for (let day = from; day <= to; day = addDays(day, 1)) daily.push({ date: day, cost: round(dailyMap.get(day) ?? 0) });

  const roundAll = rows => rows.map(row => ({ ...row, cost: round(row.cost), ...(row.model != null ? { model: round(row.model), license: round(row.license), agent: round(row.agent) } : {}) }));
  return {
    from, to,
    total: round(total),
    previous: { from: previousFrom, to: previousTo, total: round(previous) },
    unattributed: round(unattributed),
    recordCount,
    byCategory: roundAll(byCategory),
    byProvider: roundAll(byProvider),
    byTeam: roundAll(byTeam),
    topItems: roundAll(topItems),
    daily,
  };
}

export function budgetStatus(db, workspaceId, today) {
  const start = monthStart(today);
  const elapsed = Number(today.slice(8, 10));
  const length = daysInMonth(today);
  const teams = db.prepare(`SELECT t.id, t.name, t.owner_name AS owner, t.monthly_budget AS budget, t.alert_threshold AS threshold,
      COALESCE(SUM(u.cost),0) AS spent, COALESCE(SUM(CASE WHEN u.category='license' THEN u.cost END),0) AS fixed
    FROM teams t LEFT JOIN usage_records u ON u.team_id=t.id AND u.date BETWEEN ?1 AND ?2
    WHERE t.workspace_id=?3 GROUP BY t.id ORDER BY t.name`).all(start, today, workspaceId);
  return {
    month: today.slice(0, 7),
    daysElapsed: elapsed,
    daysInMonth: length,
    teams: teams.map(({ fixed, ...team }) => {
      // License charges are fixed for the month; only usage spend is projected at the current run rate.
      const forecast = fixed + (team.spent - fixed) / elapsed * length;
      const used = team.budget > 0 ? team.spent / team.budget * 100 : null;
      let status = 'none';
      if (team.budget > 0) {
        if (team.spent >= team.budget) status = 'over';
        else if (used >= team.threshold) status = 'threshold';
        else if (forecast > team.budget) status = 'forecast';
        else status = 'ok';
      }
      return { ...team, spent: round(team.spent), forecast: round(forecast), used: used == null ? null : Math.round(used), status };
    }),
  };
}

// Each rule returns zero or more recommendations with a stable key so a dismissal sticks.
export function recommendations(db, workspaceId, today) {
  const results = [];
  const from30 = addDays(today, -29);

  // 1. Licenses with idle seats.
  const licenses = db.prepare(`SELECT l.*, t.name AS team FROM licenses l LEFT JOIN teams t ON t.id=l.team_id WHERE l.workspace_id=?`).all(workspaceId);
  for (const license of licenses) {
    const idle = license.seats - license.active_seats;
    if (license.seats > 0 && idle > 0 && license.active_seats / license.seats < 0.8) {
      results.push({
        key: `idle-seats:${license.id}:${license.seats}:${license.active_seats}`,
        type: 'licenses',
        severity: idle / license.seats >= 0.3 ? 'high' : 'medium',
        title: `Reclaim ${idle} idle ${license.product} seats`,
        detail: `${license.active_seats} of ${license.seats} seats were active${license.team ? ' in ' + license.team : ''}. Remove or reassign the unused seats at renewal.`,
        team: license.team ?? null,
        monthlySavings: round(idle * license.seat_price),
      });
    }
  }

  // 2. Expensive models where a cheaper model from the same provider and unit is already in use.
  const models = db.prepare(`SELECT provider, item, unit, SUM(cost) AS cost, SUM(quantity) AS quantity
    FROM usage_records WHERE workspace_id=? AND category='model' AND date BETWEEN ? AND ? AND quantity > 0
    GROUP BY provider, item, unit`).all(workspaceId, from30, today);
  const groups = new Map();
  for (const model of models) {
    const key = model.provider + '\u0000' + model.unit;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ ...model, rate: model.cost / model.quantity });
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const cheapest = group.reduce((a, b) => (a.rate <= b.rate ? a : b));
    for (const model of group) {
      if (model === cheapest || model.cost < 500 || model.rate < cheapest.rate * 3) continue;
      // Assume a quarter of the expensive model's traffic is routine work that the cheaper model can serve.
      const savings = model.cost * 0.25 * (1 - cheapest.rate / model.rate);
      results.push({
        key: `model-routing:${model.provider}:${model.item}:${cheapest.item}`,
        type: 'models',
        severity: savings >= 1000 ? 'high' : 'medium',
        title: `Route routine ${model.item} work to ${cheapest.item}`,
        detail: `${model.item} costs ${(model.rate / cheapest.rate).toFixed(1)}× more per ${model.unit || 'unit'} than ${cheapest.item}. Moving a quarter of its last-30-day volume would save about this much a month.`,
        team: null,
        monthlySavings: round(savings),
      });
    }
  }

  // 3. Daily spikes: a team day above 2.5× its trailing 14-day average.
  const daily = db.prepare(`SELECT u.team_id, t.name AS team, u.date, SUM(u.cost) AS cost
    FROM usage_records u JOIN teams t ON t.id=u.team_id
    WHERE u.workspace_id=? AND u.date BETWEEN ? AND ? AND u.category != 'license'
    GROUP BY u.team_id, u.date ORDER BY u.team_id, u.date`).all(workspaceId, addDays(today, -44), today);
  const byTeam = new Map();
  for (const row of daily) {
    if (!byTeam.has(row.team_id)) byTeam.set(row.team_id, new Map());
    byTeam.get(row.team_id).set(row.date, row);
  }
  for (const [teamId, days] of byTeam) {
    for (let day = addDays(today, -13); day <= today; day = addDays(day, 1)) {
      const row = days.get(day);
      if (!row) continue;
      let sum = 0;
      for (let i = 1; i <= 14; i++) sum += days.get(addDays(day, -i))?.cost ?? 0;
      const average = sum / 14;
      if (average > 0 && row.cost > average * 2.5 && row.cost - average > 200) {
        results.push({
          key: `spike:${teamId}:${day}`,
          type: 'anomalies',
          severity: 'high',
          title: `Spend spike in ${row.team} on ${day}`,
          detail: `Usage spend was $${Math.round(row.cost).toLocaleString('en-US')} against a 14-day average of $${Math.round(average).toLocaleString('en-US')}. Check for runaway jobs, retries or a new workload.`,
          team: row.team,
          monthlySavings: null,
        });
      }
    }
  }

  // 4. Teams forecast to exceed their monthly budget.
  for (const team of budgetStatus(db, workspaceId, today).teams) {
    if (team.status === 'forecast' || team.status === 'over' || team.status === 'threshold') {
      const over = team.forecast - team.budget;
      if (over <= 0) continue;
      results.push({
        key: `budget:${team.id}:${today.slice(0, 7)}`,
        type: 'budgets',
        severity: team.status === 'over' ? 'high' : 'medium',
        title: `${team.name} is on track to exceed its budget`,
        detail: `Forecast spend is $${Math.round(team.forecast).toLocaleString('en-US')} against a $${Math.round(team.budget).toLocaleString('en-US')} budget this month. Agree with ${team.owner || 'the budget owner'} whether to raise the budget or cut usage.`,
        team: team.name,
        monthlySavings: null,
      });
    }
  }

  // 5. Spend not attributed to a team.
  const totals = db.prepare(`SELECT COALESCE(SUM(cost),0) AS total, COALESCE(SUM(CASE WHEN team_id IS NULL THEN cost END),0) AS unassigned
    FROM usage_records WHERE workspace_id=? AND date BETWEEN ? AND ?`).get(workspaceId, from30, today);
  if (totals.total > 0 && totals.unassigned / totals.total > 0.1) {
    results.push({
      key: `unattributed:${today.slice(0, 7)}`,
      type: 'hygiene',
      severity: 'medium',
      title: `Assign ${Math.round(totals.unassigned / totals.total * 100)}% of spend to teams`,
      detail: `$${Math.round(totals.unassigned).toLocaleString('en-US')} of the last 30 days has no team. Add a team column to imports or tag API usage so budgets reflect it.`,
      team: null,
      monthlySavings: null,
    });
  }

  const dismissed = new Set(db.prepare('SELECT rec_key FROM dismissed_recommendations WHERE workspace_id=?').all(workspaceId).map(row => row.rec_key));
  const order = { high: 0, medium: 1, low: 2 };
  return results
    .map(rec => ({ ...rec, dismissed: dismissed.has(rec.key) }))
    .sort((a, b) => order[a.severity] - order[b.severity] || (b.monthlySavings ?? 0) - (a.monthlySavings ?? 0));
}
