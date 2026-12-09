# ABHEDIT AI Cost Optimization

ABHEDIT's SaaS platform for IT and finance teams to track AI spend across models, licenses and agents, find savings, and keep teams on budget.

## What's included

**Marketing site** (`index.html`): product overview, features, pricing, FAQ, and a consultation form that sends leads to the ABHEDIT team.

**Accounts** (`signup.html`, `login.html`, `invite.html`): self-serve sign-up creates a workspace on the free Starter plan. Owners and admins invite colleagues by link.

**The app** (`app.html`):

| Screen | What it does |
| --- | --- |
| Overview | Spend for the period vs the previous one, month-end forecast, potential savings, budgets at risk, daily usage chart, breakdowns by category, team and provider |
| Spend explorer | Every record, filterable by period, category, provider, team and text; CSV export |
| Budgets | Monthly budget, owner and alert threshold per team; spent, forecast and status |
| Savings | Recommendations with estimated monthly savings: idle license seats, expensive-model routing, daily spend spikes, budget overruns, untagged spend. Dismiss or restore |
| Licenses | Seat-based subscriptions with utilisation and idle-seat cost |
| Data sources | CSV import with row-level validation, import history and undo, API keys, sample data, clear data |
| Settings | Workspace, members and roles, plan usage and upgrade requests, profile and password |
| ABHEDIT admin | Internal console for the ABHEDIT team: leads, upgrade requests, customer workspaces, plan changes. Only for emails listed in `ADMIN_EMAILS` |

Roles: **owner** and **admin** can change data, budgets, keys and members; **member** is read-only.

Plans (`server/plans.js`): Starter (free), Growth and Enterprise, with limits on members, teams, API keys and history. Upgrades are sales-assisted: a customer's request appears in the admin console and an ABHEDIT admin switches the plan. No payment processor is connected.

## Run locally

Requires Node.js 22.13 or later (the server uses the built-in `node:sqlite`).

```sh
npm ci
npm run dev        # API on :8787 and Vite on :5173 (proxies /api)
```

Open http://localhost:5173, choose **Start free**, then **Load sample data** to see every screen populated.

```sh
npm test           # API tests
npm run build      # build the site into dist/
npm start          # serve dist/ and the API from one Node process (PORT, default 8787)
```

### Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `8787` | HTTP port |
| `DATABASE_PATH` | `data/abhedit.db` | SQLite database file; keep it on persistent storage |
| `ADMIN_EMAILS` | _(none)_ | Comma-separated emails that get the ABHEDIT admin console |
| `SECURE_COOKIES` | `true` when `NODE_ENV=production` | Set `false` only when serving production without HTTPS |

Deploy anywhere that runs a long-lived Node process with a persistent disk (a VM, Render, Fly.io, Railway). Serverless platforms are not a fit for the SQLite file as-is.

## Ingestion API

Create a key under **Data sources**, then:

```sh
curl -X POST https://your-host/api/v1/usage \
  -H "Authorization: Bearer $ABHEDIT_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"records":[{"date":"2026-11-03","provider":"OpenAI","category":"model","item":"gpt-4.1","team":"Product","quantity":1250,"unit":"1k tokens","cost":412.5}]}'
```

Records need `date` (YYYY-MM-DD), `provider`, `category` (`model`, `license` or `agent`), `item` and `cost`; `team`, `project`, `quantity` and `unit` are optional. Unknown teams are created. Up to 5,000 records per request; if any record is invalid, nothing is saved. `GET /api/v1/summary?period=month|last-month|30d|90d` returns totals.

CSV imports use the same columns; download the template from **Data sources**.

## Security notes

- Passwords are hashed with scrypt; session tokens and API keys are stored only as SHA-256 hashes.
- Session cookies are `HttpOnly` and `SameSite=Lax`; cookie-authenticated writes also require an `X-Requested-With: abhedit` header.
- Every query is scoped to the caller's workspace. Sign-in and public forms are rate-limited per process.
- Responses carry a strict Content-Security-Policy and `X-Frame-Options: DENY`. CSV exports neutralise spreadsheet formulas.

## Project layout

```
server/      Node API: app.js (routes), analytics.js (summaries, budgets, recommendations),
             db.js (schema), records.js (CSV/validation), plans.js, sample.js, index.js (HTTP + static)
src/         Front end: marketing.*, auth-page.js, app/ (shell, views, charts)
test/        API tests (node --test)
```
