// Persistence on Forge Key-Value Store. One installation = one ledger, shared by the Jira and
// Confluence sides of the app (Forge cross-product apps share an installation ID).
//
//   decision:<DEC-n>        decision record
//   source:<sourceKey>      DEC-n for an ingested source (Confluence page/ADR/decision item)
//   check:issue:<KEY>       last check result for a Jira issue
//   check:page:<id>         last check result for a Confluence page
//   meta:counter            last DEC number
//   meta:settings           app settings
//   meta:site               cached site base URL
//   log:<ts>:<rand>         activity feed (30-day TTL)

import { kvs, WhereConditions } from '@forge/kvs';

const PAGE = 100;

async function listByPrefix(prefix, max = 2000) {
  const out = [];
  let cursor;
  do {
    let q = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(PAGE);
    if (cursor) q = q.cursor(cursor);
    const page = await q.getMany();
    out.push(...page.results);
    cursor = page.nextCursor;
  } while (cursor && out.length < max);
  return out;
}

// ---------------------------------------------------------------- decisions

export async function nextDecisionId() {
  const n = ((await kvs.get('meta:counter')) || 0) + 1;
  await kvs.set('meta:counter', n);
  return `DEC-${n}`;
}

export async function getDecision(id) {
  if (!id) return null;
  return (await kvs.get(`decision:${String(id).toUpperCase()}`)) || null;
}

export async function listDecisions() {
  const rows = await listByPrefix('decision:');
  return rows.map((r) => r.value).sort((a, b) => decisionNumber(b.id) - decisionNumber(a.id));
}

export function decisionNumber(id) {
  return Number(String(id || '').replace(/\D/g, '')) || 0;
}

export async function saveDecision(decision) {
  const now = new Date().toISOString();
  const record = { ...decision, updatedAt: now, createdAt: decision.createdAt || now };
  if (!record.id) record.id = await nextDecisionId();
  await kvs.set(`decision:${record.id}`, stripUndefined(record));
  if (record.source?.key) await kvs.set(`source:${record.source.key}`, record.id);
  return record;
}

export async function deleteDecision(id) {
  const d = await getDecision(id);
  if (!d) return false;
  await kvs.delete(`decision:${d.id}`);
  if (d.source?.key) await kvs.delete(`source:${d.source.key}`);
  return true;
}

export async function decisionIdForSource(sourceKey) {
  return (await kvs.get(`source:${sourceKey}`)) || null;
}

// ---------------------------------------------------------------- checks

export async function getCheck(kind, id) {
  return (await kvs.get(`check:${kind}:${id}`)) || null;
}

export async function saveCheck(kind, id, check) {
  await kvs.set(`check:${kind}:${id}`, stripUndefined(check));
  return check;
}

export async function listChecks(kind) {
  const rows = await listByPrefix(`check:${kind}:`);
  return rows.map((r) => r.value);
}

/**
 * Atomically claim a one-time action (e.g. "comment on LOG-1 about DEC-3"). Jira often fires
 * created + updated events for the same issue within milliseconds; only the first claim wins.
 */
export async function claimOnce(key) {
  try {
    await kvs.set(`claim:${key}`, Date.now(), { keyPolicy: 'FAIL_IF_EXISTS' });
    return true;
  } catch (e) {
    return false;
  }
}

// ---------------------------------------------------------------- settings / meta

export const DEFAULT_SETTINGS = {
  autoComment: true,
  sensitivity: 'balanced',
  scanLabels: ['adr', 'decision', 'decisions', 'architecture-decision'],
  checkPages: true,
};

export async function getSettings() {
  return { ...DEFAULT_SETTINGS, ...((await kvs.get('meta:settings')) || {}) };
}

export async function saveSettings(patch) {
  const next = { ...(await getSettings()), ...patch };
  await kvs.set('meta:settings', next);
  return next;
}

export async function getMeta(key) {
  return kvs.get(`meta:${key}`);
}

export async function setMeta(key, value) {
  return kvs.set(`meta:${key}`, value);
}

// ---------------------------------------------------------------- activity log

export async function logActivity(entry) {
  const ts = Date.now();
  const key = `log:${String(9999999999999 - ts).padStart(13, '0')}:${Math.random().toString(36).slice(2, 8)}`;
  await kvs.set(key, { ...entry, at: new Date(ts).toISOString() }, { ttl: { value: 30, unit: 'DAYS' } });
}

export async function recentActivity(limit = 25) {
  // keys are reverse-chronological, so the first page is the newest
  const page = await kvs.query().where('key', WhereConditions.beginsWith('log:')).limit(Math.min(limit, PAGE)).getMany();
  return page.results.map((r) => r.value);
}

function stripUndefined(obj) {
  return JSON.parse(JSON.stringify(obj));
}
