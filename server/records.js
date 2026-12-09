export const RECORD_COLUMNS = ['date', 'provider', 'category', 'item', 'team', 'project', 'quantity', 'unit', 'cost'];
export const MAX_RECORDS_PER_REQUEST = 5000;

const CATEGORY_ALIASES = {
  model: 'model', models: 'model', api: 'model', tokens: 'model',
  license: 'license', licenses: 'license', licence: 'license', licences: 'license', seat: 'license', seats: 'license', subscription: 'license',
  agent: 'agent', agents: 'agent', automation: 'agent',
};

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const input = String(text).replace(/^﻿/, '');
  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    if (quoted) {
      if (char === '"' && input[i + 1] === '"') { field += '"'; i++; }
      else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"' && field === '') quoted = true;
    else if (char === ',') { row.push(field); field = ''; }
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && input[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some(cell => cell.trim() !== '')) rows.push(row);
      row = [];
    } else field += char;
  }
  row.push(field);
  if (row.some(cell => cell.trim() !== '')) rows.push(row);
  return rows;
}

function csvCell(value) {
  const text = value == null ? '' : String(value);
  // Prefix cells a spreadsheet would treat as a formula.
  const safe = /^[=+\-@\t\r]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text) ? "'" + text : text;
  return /[",\n\r]/.test(safe) ? '"' + safe.replaceAll('"', '""') + '"' : safe;
}

export function toCsv(rows) {
  return rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

function isRealDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function text(value, max) {
  return String(value ?? '').trim().slice(0, max);
}

// Validates one usage record from CSV or the ingestion API.
export function normalizeRecord(raw) {
  const date = text(raw.date, 10);
  if (!isRealDate(date)) return { error: 'date must be YYYY-MM-DD' };
  const provider = text(raw.provider, 80);
  if (!provider) return { error: 'provider is required' };
  const category = CATEGORY_ALIASES[text(raw.category, 20).toLowerCase()];
  if (!category) return { error: 'category must be model, license or agent' };
  const item = text(raw.item, 120);
  if (!item) return { error: 'item is required' };
  const cost = Number(String(raw.cost ?? '').replace(/[$,\s]/g, ''));
  if (!Number.isFinite(cost) || String(raw.cost ?? '').trim() === '') return { error: 'cost must be a number' };
  if (Math.abs(cost) > 1e9) return { error: 'cost is out of range' };
  const quantityText = String(raw.quantity ?? '').replace(/[,\s]/g, '');
  const quantity = quantityText === '' ? 0 : Number(quantityText);
  if (!Number.isFinite(quantity)) return { error: 'quantity must be a number' };
  return {
    record: {
      date, provider, category, item,
      team: text(raw.team, 80),
      project: text(raw.project, 120),
      quantity,
      unit: text(raw.unit, 40),
      cost: Math.round(cost * 100) / 100,
    },
  };
}

export function recordsFromCsv(textBody) {
  const rows = parseCsv(textBody);
  if (rows.length === 0) return { records: [], errors: [{ row: 0, error: 'The file is empty' }] };
  const header = rows[0].map(cell => cell.trim().toLowerCase());
  const missing = ['date', 'provider', 'category', 'item', 'cost'].filter(column => !header.includes(column));
  if (missing.length) return { records: [], errors: [{ row: 1, error: 'Missing columns: ' + missing.join(', ') }] };
  const records = [];
  const errors = [];
  rows.slice(1).forEach((cells, index) => {
    const raw = Object.fromEntries(header.map((column, i) => [column, cells[i]]));
    const { record, error } = normalizeRecord(raw);
    if (error) errors.push({ row: index + 2, error });
    else records.push(record);
  });
  return { records, errors };
}

export const CSV_TEMPLATE = toCsv([
  RECORD_COLUMNS,
  ['2026-11-03', 'OpenAI', 'model', 'gpt-4.1', 'Product', 'Support assistant', '1250', '1k tokens', '412.50'],
  ['2026-11-01', 'GitHub', 'license', 'Copilot Business', 'Engineering', '', '40', 'seats', '760.00'],
  ['2026-11-03', 'AWS Bedrock', 'agent', 'Invoice triage agent', 'Finance', 'AP automation', '310', 'runs', '96.10'],
]);
