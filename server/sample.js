import { addDays } from './analytics.js';

// Deterministic sample workspace data: 120 days ending on `today`.
function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const SAMPLE_TEAMS = [
  { name: 'Product', owner: 'Product Operations', budget: 32000, scale: 1.15 },
  { name: 'Engineering', owner: 'Engineering Operations', budget: 36000, scale: 1.3 },
  { name: 'Operations', owner: 'Business Operations', budget: 20000, scale: 0.55 },
  { name: 'Finance', owner: 'Finance Operations', budget: 6000, scale: 0.22 },
  { name: 'Shared services', owner: 'IT Operations', budget: 22000, scale: 0.5 },
];

// rate: dollars per 1k tokens; daily: dollars per weekday for a team with scale 1.
const MODELS = [
  { provider: 'OpenAI', item: 'gpt-4.1', rate: 0.005, daily: 180 },
  { provider: 'OpenAI', item: 'gpt-4.1-mini', rate: 0.001, daily: 35 },
  { provider: 'Anthropic', item: 'claude-sonnet', rate: 0.006, daily: 210 },
  { provider: 'Anthropic', item: 'claude-haiku', rate: 0.0012, daily: 28 },
  { provider: 'Google Vertex AI', item: 'gemini-pro', rate: 0.004, daily: 85 },
];

// rate: dollars per run; runs: weekday runs shared across the listed teams.
const AGENTS = [
  { provider: 'AWS Bedrock', item: 'Support triage agent', rate: 0.42, runs: 1000, teams: ['Operations', 'Product'] },
  { provider: 'AWS Bedrock', item: 'Invoice matching agent', rate: 0.31, runs: 420, teams: ['Finance'] },
  { provider: 'Azure OpenAI', item: 'Code review agent', rate: 0.58, runs: 820, teams: ['Engineering'] },
  { provider: 'Azure OpenAI', item: 'Research assistant agent', rate: 0.66, runs: 380, teams: ['Product', 'Shared services'] },
];

export const SAMPLE_LICENSES = [
  { product: 'ChatGPT Enterprise', provider: 'OpenAI', team: 'Shared services', seats: 180, active: 121, price: 60 },
  { product: 'Microsoft 365 Copilot', provider: 'Microsoft', team: 'Operations', seats: 120, active: 97, price: 30 },
  { product: 'GitHub Copilot Business', provider: 'GitHub', team: 'Engineering', seats: 140, active: 131, price: 19 },
  { product: 'Cursor Business', provider: 'Anysphere', team: 'Engineering', seats: 60, active: 34, price: 40 },
  { product: 'Claude Team', provider: 'Anthropic', team: 'Product', seats: 75, active: 68, price: 30 },
  { product: 'Notion AI', provider: 'Notion', team: 'Finance', seats: 40, active: 18, price: 10 },
];

export function generateSample(today, seed = 20261125) {
  const rand = random(seed);
  const records = [];
  const start = addDays(today, -119);
  // A runaway batch job in Engineering on the most recent weekday at least two days ago.
  let spikeDay = addDays(today, -2);
  while ([0, 6].includes(new Date(spikeDay + 'T00:00:00Z').getUTCDay())) spikeDay = addDays(spikeDay, -1);
  for (let day = start, index = 0; day <= today; day = addDays(day, 1), index++) {
    const weekday = new Date(day + 'T00:00:00Z').getUTCDay();
    const weekFactor = weekday === 0 || weekday === 6 ? 0.35 : 1;
    const growth = 0.82 + index / 119 * 0.3;

    for (const team of SAMPLE_TEAMS) {
      for (const model of MODELS) {
        if (team.name === 'Finance' && model.provider === 'Google Vertex AI') continue;
        let cost = model.daily * team.scale * weekFactor * growth * (0.75 + rand() * 0.5);
        if (team.name === 'Engineering' && model.item === 'claude-sonnet' && day === spikeDay) cost *= 9;
        const quantity = Math.round(cost / model.rate);
        records.push({
          date: day, provider: model.provider, category: 'model', item: model.item, team: team.name,
          project: /mini|haiku/.test(model.item) ? 'Internal tooling' : 'Customer-facing features',
          quantity, unit: '1k tokens', cost: Math.round(quantity * model.rate * 100) / 100,
        });
      }
    }

    for (const agent of AGENTS) {
      for (const teamName of agent.teams) {
        const runs = Math.round(agent.runs / agent.teams.length * weekFactor * growth * (0.7 + rand() * 0.6));
        records.push({
          date: day, provider: agent.provider, category: 'agent', item: agent.item, team: teamName,
          project: 'Automation', quantity: runs, unit: 'runs', cost: Math.round(runs * agent.rate * 100) / 100,
        });
      }
    }

    // API usage nobody has tagged with a team yet.
    const untagged = Math.round(620 * weekFactor * growth * (0.6 + rand() * 0.8) / 0.005);
    records.push({
      date: day, provider: 'OpenAI', category: 'model', item: 'gpt-4.1', team: '', project: '',
      quantity: untagged, unit: '1k tokens', cost: Math.round(untagged * 0.005 * 100) / 100,
    });

    if (day.endsWith('-01') || day === start) {
      for (const license of SAMPLE_LICENSES) {
        records.push({
          date: day, provider: license.provider, category: 'license', item: license.product, team: license.team,
          project: '', quantity: license.seats, unit: 'seats', cost: license.seats * license.price,
        });
      }
    }
  }
  return records;
}
