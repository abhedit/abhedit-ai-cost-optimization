// Plan catalogue shared by the API and (through /api/plans) the marketing site and app.
// Prices are placeholders for ABHEDIT to set before launch.
export const plans = {
  starter: {
    id: 'starter',
    name: 'Starter',
    price: 0,
    priceLabel: 'Free',
    summary: 'For a first look at where AI spend goes.',
    limits: { members: 3, teams: 5, apiKeys: 1, historyDays: 90 },
    features: ['Up to 3 members', 'Up to 5 teams with budgets', 'CSV import and 1 API key', '90 days of history', 'Savings recommendations'],
  },
  growth: {
    id: 'growth',
    name: 'Growth',
    price: 249,
    priceLabel: '$249 / month',
    summary: 'For IT and finance teams running AI cost reviews every month.',
    limits: { members: 25, teams: 50, apiKeys: 10, historyDays: 730 },
    features: ['Up to 25 members', 'Up to 50 teams with budgets', '10 API keys for automated ingestion', '2 years of history', 'Quarterly review with an ABHEDIT advisor'],
  },
  enterprise: {
    id: 'enterprise',
    name: 'Enterprise',
    price: null,
    priceLabel: 'Custom',
    summary: 'For organisations that want ABHEDIT to run cost optimisation with them.',
    limits: { members: null, teams: null, apiKeys: null, historyDays: null },
    features: ['Unlimited members, teams and keys', 'Unlimited history', 'Dedicated ABHEDIT advisor', 'Custom integrations and SSO', 'Invoice billing'],
  },
};

export function planFor(id) {
  return plans[id] ?? plans.starter;
}
