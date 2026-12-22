// Persistence on Forge Key-Value Store. One installation = one ledger, shared by the Jira and
// Confluence sides of the app (Forge cross-product apps share an installation ID).
//
//   decision:<DEC-n>          decision record
//   seq:<n>                   DEC number slot, claimed with FAIL_IF_EXISTS so two creates never share a number
//   source:<sourceKey>        DEC-n for an ingested source (Confluence page/ADR/decision item), or
//                             {deletedAt} once someone deleted that decision from the ledger
//   meta:ledger               {version, updatedAt}: a new version on every ledger change
//   idx:matcher[:<n>]         compact index of the decisions in force, sharded past 180 KiB
//   check:issue:<KEY>         last check result for a Jira issue (with textHash + ledgerVersion)
//   check:page:<id>           last check result for a Confluence page
//   open:<kind>:<id>          the open conflicts of one checked item, so listing them never means
//                             reading every check
//   meta:openIndex            set once open:* has been built from checks made before it existed
//   claim:<issueId>:<DEC-n>   one bot comment per issue and decision: {commentId, verdict, claimedAt}
//   fixes:<KEY>               "Fixed before?" matches for a bug (keys and scores only, 14-day TTL)
//   overlap:<kind>:<id>       "Related work" matches (keys and scores only, 7-day TTL)
//   dismiss:<id>:<otherId>    a "Not related" verdict, never shown again
//   job:<jobId>               progress of a queued backlog scan or Confluence import
//   meta:counter              last DEC number (a hint; seq slots are the truth)
//   meta:settings             app settings
//   meta:site                 cached site base URL
//   meta:graph                Teamwork Graph connection {connectionId, connectedAt, lastSync}
//   meta:aiUsage              AI second opinions this month {month, calls, inputTokens, outputTokens}
//   ai:<hash>:<DEC-n>         a validated AI second opinion for one text and decision (30-day TTL)
//   prop:<issueId>            the `precedent` issue property as last written (skip unchanged writes)
//   review:<DEC-n>:<date>     the review task opened for one review date: {issueKey}
//   secret pr-check-key       hash of the key the Bitbucket companion app sends (KVS secret)
//   log:<ts>:<rand>           activity feed (30-day TTL)

import { kvs, MetadataField, WhereConditions } from '@forge/kvs';
import { assertDecisionRecord, readDecision } from '../contracts/index.ts';

const PAGE = 100;
export const INDEX_SHARD_BYTES = 180 * 1024;

async function listByPrefix(prefix, max = 2000, { metadata = false } = {}) {
  const out = [];
  let cursor;
  do {
    let q = (metadata ? kvs.query({ metadataFields: [MetadataField.EXPIRE_TIME] }) : kvs.query())
      .where('key', WhereConditions.beginsWith(prefix))
      .limit(PAGE);
    if (cursor) q = q.cursor(cursor);
    const page = await q.getMany();
    out.push(...page.results);
    cursor = page.nextCursor;
  } while (cursor && out.length < max);
  return out;
}

/**
 * Forge purges expired keys asynchronously (up to 48 hours late), so reads of TTL'd keys drop
 * anything past its expiry themselves: from KVS metadata when the runtime returns it, else from
 * the `expiresAt` the value carries.
 */
export function isExpired(row, now = Date.now()) {
  const at = row?.expireTime || row?.value?.expiresAt;
  return Boolean(at) && Date.parse(at) <= now;
}

function ttlOptions(days) {
  return { ttl: { value: days, unit: 'DAYS' } };
}

function expiresAt(days, now = Date.now()) {
  return new Date(now + days * 86400e3).toISOString();
}

function newVersion() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function stripUndefined(obj) {
  return JSON.parse(JSON.stringify(obj));
}

// ---------------------------------------------------------------- decisions

/**
 * Allocate the next DEC number. Each number has a seq:<n> slot written with FAIL_IF_EXISTS, so
 * two concurrent creates can never be handed the same id (the old read-then-write counter could).
 * Ledgers from before seq slots are protected by also skipping numbers that already hold a decision.
 */
export async function nextDecisionId() {
  let n = ((await kvs.get('meta:counter')) || 0) + 1;
  for (let tries = 0; tries < 50; tries++, n++) {
    try {
      await kvs.set(`seq:${n}`, Date.now(), { keyPolicy: 'FAIL_IF_EXISTS' });
    } catch {
      continue; // a concurrent create holds this number
    }
    if (await kvs.get(`decision:DEC-${n}`)) continue;
    await kvs.set('meta:counter', n);
    return `DEC-${n}`;
  }
  throw new Error('Could not allocate a decision id');
}

export async function getDecision(id) {
  if (!id) return null;
  const raw = await kvs.get(`decision:${String(id).toUpperCase()}`);
  return raw ? readDecision(raw) : null;
}

export async function listDecisions() {
  const rows = await listByPrefix('decision:');
  return rows
    .map((r) => readDecision(r.value))
    .filter(Boolean)
    .sort((a, b) => decisionNumber(b.id) - decisionNumber(a.id));
}

export function decisionNumber(id) {
  return Number(String(id || '').replace(/\D/g, '')) || 0;
}

// Listeners told about every saved or deleted decision (the Teamwork Graph connector). They run
// after the write has committed and can never fail it.
const ledgerListeners = [];

export function onLedgerChange(fn) {
  if (!ledgerListeners.includes(fn)) ledgerListeners.push(fn);
}

async function notifyLedger(saved, deletedIds) {
  for (const fn of ledgerListeners) {
    try {
      await fn(saved, deletedIds);
    } catch (e) {
      console.warn('ledger listener failed', e.message);
    }
  }
}

async function prepare(decision, now) {
  const record = { ...decision, updatedAt: now, createdAt: decision.createdAt || now };
  if (!record.id) record.id = await nextDecisionId();
  return assertDecisionRecord(stripUndefined(record));
}

/**
 * Save one or more decisions and bump the ledger version in a single KVS transaction, so a
 * supersession (old decision superseded + new one active) is never half-written.
 * @param {object[]} decisions
 * @returns {Promise<object[]>} the saved records
 */
export async function saveDecisions(decisions) {
  const now = new Date().toISOString();
  const records = [];
  for (const d of decisions) records.push(await prepare(d, now));
  const tx = kvs.transact();
  for (const r of records) {
    tx.set(`decision:${r.id}`, r);
    if (r.source?.key) tx.set(`source:${r.source.key}`, r.id);
  }
  tx.set('meta:ledger', { version: newVersion(), updatedAt: now });
  await tx.execute();
  await notifyLedger(records, []);
  return records;
}

export async function saveDecision(decision) {
  return (await saveDecisions([decision]))[0];
}

export async function deleteDecision(id) {
  const d = await getDecision(id);
  if (!d) return false;
  const tx = kvs.transact().delete(`decision:${d.id}`);
  // a page keeps its decision's place, so the next page edit or daily sync does not bring it back
  if (d.source?.key && d.source.type === 'confluence') tx.set(`source:${d.source.key}`, { deletedAt: new Date().toISOString() });
  else if (d.source?.key) tx.delete(`source:${d.source.key}`);
  tx.set('meta:ledger', { version: newVersion(), updatedAt: new Date().toISOString() });
  await tx.execute();
  await notifyLedger([], [d.id]);
  return true;
}

/** @returns {Promise<{id: string|null, deleted: boolean}>} */
export async function decisionForSource(sourceKey) {
  const v = await kvs.get(`source:${sourceKey}`);
  return { id: typeof v === 'string' ? v : null, deleted: Boolean(v && typeof v === 'object' && v.deletedAt) };
}

// ---------------------------------------------------------------- ledger version and matcher index

export async function ledgerMeta() {
  return (await kvs.get('meta:ledger')) || null;
}

/** Make sure the ledger has a version (installs from before meta:ledger). */
async function ensureLedgerMeta() {
  const meta = await ledgerMeta();
  if (meta?.version) return meta;
  const fresh = { version: newVersion(), updatedAt: new Date().toISOString() };
  await kvs.set('meta:ledger', fresh);
  return fresh;
}

const trim = (s, n) => (s ? String(s).slice(0, n) : undefined);

/** What the matcher and the checker need of a decision, and no more. */
export function compactDecision(d) {
  return stripUndefined({
    id: d.id,
    title: d.title,
    chosen: d.chosen || undefined,
    chosenAliases: d.chosenAliases?.length ? d.chosenAliases : undefined,
    rejected: (d.rejected || []).map((r) => ({ option: r.option, reason: trim(r.reason, 300), aliases: r.aliases?.length ? r.aliases : undefined })),
    summary: trim(d.summary, 400),
    rationale: trim(d.rationale, 400),
    tags: d.tags?.length ? d.tags : undefined,
    status: d.status || 'active',
    reviewBy: d.reviewBy || undefined,
    scope: d.scope || undefined,
    updatedAt: d.updatedAt,
    source: d.source ? { type: d.source.type, issueKey: d.source.issueKey, pageId: d.source.pageId } : undefined,
  });
}

/** Split entries into shards of at most maxBytes of JSON each. */
export function shardEntries(entries, maxBytes = INDEX_SHARD_BYTES) {
  const shards = [[]];
  let size = 2;
  for (const e of entries) {
    const len = JSON.stringify(e).length + 1;
    if (size + len > maxBytes && shards[shards.length - 1].length) {
      shards.push([]);
      size = 2;
    }
    shards[shards.length - 1].push(e);
    size += len;
  }
  return shards;
}

/**
 * Rebuild idx:matcher from the full ledger. Labelled with the ledger version read *before*
 * listing, so a change that lands mid-rebuild leaves a version mismatch and the next reader
 * rebuilds again: the index can be briefly behind, never wrongly current.
 */
export async function rebuildMatcherIndex() {
  const meta = await ensureLedgerMeta();
  const all = await listDecisions();
  const entries = all.filter((d) => d.status === 'active' || d.status === 'proposed').map(compactDecision);
  const shards = shardEntries(entries);
  const previous = (await kvs.get('idx:matcher'))?.shards || 1;
  const head = { version: meta.version, builtAt: new Date().toISOString(), shards: shards.length, activeCount: entries.filter((e) => e.status === 'active').length, entries: shards[0] };
  const tx = kvs.transact();
  shards.slice(1).forEach((s, i) => tx.set(`idx:matcher:${i + 1}`, s));
  for (let i = shards.length; i < previous; i++) tx.delete(`idx:matcher:${i}`);
  tx.set('idx:matcher', head);
  await tx.execute();
  return { version: meta.version, entries, activeCount: head.activeCount };
}

/**
 * The decisions in force, compact, in one round trip when the index is current: the ledger
 * version and the index head are read together.
 * @returns {Promise<{version: string, entries: object[], activeCount: number}>}
 */
export async function loadMatcherIndex() {
  const [meta, head] = await Promise.all([ledgerMeta(), kvs.get('idx:matcher')]);
  if (!meta?.version || !head || head.version !== meta.version) return rebuildMatcherIndex();
  let entries = head.entries || [];
  if (head.shards > 1) {
    const rest = await Promise.all(Array.from({ length: head.shards - 1 }, (_, i) => kvs.get(`idx:matcher:${i + 1}`)));
    if (rest.some((r) => !r)) return rebuildMatcherIndex();
    entries = entries.concat(...rest);
  }
  return { version: head.version, entries, activeCount: head.activeCount ?? entries.length };
}

// ---------------------------------------------------------------- checks

export async function getCheck(kind, id) {
  return (await kvs.get(`check:${kind}:${id}`)) || null;
}

/** The findings that still need someone's attention. */
export function openFindings(check) {
  return (check?.findings || []).filter((f) => (f.verdict === 'conflict' || f.verdict === 'possible') && !f.acknowledged);
}

const openRow = (kind, id, check) =>
  stripUndefined({
    kind,
    id,
    title: check.title,
    url: check.url,
    project: check.project,
    status: check.status,
    statusCategory: check.statusCategory,
    checkedAt: check.checkedAt,
    findings: openFindings(check).map((f) => ({ decisionId: f.decisionId, verdict: f.verdict, explanation: f.explanation, option: f.signal?.option || null })),
  });

/** @param {object} [previous] the check this one replaces */
export async function saveCheck(kind, id, check, previous = null) {
  await kvs.set(`check:${kind}:${id}`, stripUndefined(check));
  if (openFindings(check).length) await kvs.set(`open:${kind}:${id}`, openRow(kind, id, check));
  else if (openFindings(previous).length) await kvs.delete(`open:${kind}:${id}`);
  return check;
}

export async function listChecks(kind, max = 2000) {
  const rows = await listByPrefix(`check:${kind}:`, max);
  return rows.map((r) => r.value);
}

/** Every checked issue and page with an open conflict. */
export async function listOpenChecks() {
  if (!(await kvs.get('meta:openIndex'))) {
    for (const kind of ['issue', 'page']) {
      for (const c of await listChecks(kind, 10000)) if (openFindings(c).length) await kvs.set(`open:${kind}:${c.id}`, openRow(kind, c.id, c));
    }
    await kvs.set('meta:openIndex', { builtAt: new Date().toISOString() });
  }
  return (await listByPrefix('open:', 5000)).map((r) => r.value);
}

/**
 * Atomically claim a one-time action (e.g. "comment on LOG-1 about DEC-3"). Jira often fires
 * created + updated events for the same issue within milliseconds; only the first claim wins.
 */
export async function claimOnce(key, value = Date.now()) {
  try {
    await kvs.set(`claim:${key}`, value, { keyPolicy: 'FAIL_IF_EXISTS' });
    return true;
  } catch (e) {
    return false;
  }
}

/** The bot comment Precedent left on an issue about a decision, once per decision. */
export async function claimComment(issueId, decisionId, verdict) {
  return claimOnce(`${issueId}:${decisionId}`, { verdict, claimedAt: new Date().toISOString() });
}

export async function recordCommentClaim(issueId, decisionId, data) {
  const key = `claim:${issueId}:${decisionId}`;
  const prev = (await kvs.get(key)) || {};
  await kvs.set(key, stripUndefined({ ...(typeof prev === 'object' ? prev : {}), ...data }));
}

/** Give a claim back after the comment could not be posted, so a later check tries again. */
export async function releaseCommentClaim(issueId, decisionId) {
  await kvs.delete(`claim:${issueId}:${decisionId}`);
}

// ---------------------------------------------------------------- settings / meta

export const DEFAULT_SETTINGS = {
  autoComment: true,
  sensitivity: 'balanced',
  scanLabels: ['adr', 'decision', 'decisions', 'architecture-decision'],
  checkPages: true,
  // governance: 'open' lets anyone edit the ledger; 'admins-only' lets anyone propose changes or
  // note exceptions, while editing, deleting and accepting decisions needs a Jira or project admin
  governanceMode: 'open',
  // Fixed before?
  bugTypes: ['Bug'],
  pastFixLookbackDays: 730,
  revertComment: false,
  // Related work
  relatedTypes: ['Epic', 'Initiative'],
  relatedLookbackDays: 90,
  relatedPageLabels: ['plan', 'rfc', 'proposal'],
  excludedSpaces: [],
  // Stage-2 AI second opinion (Forge LLMs, billable): off until an admin turns it on
  aiSecondOpinion: false,
  aiModel: 'claude-opus-5-5',
  // review-by reminders: one Jira task per decision due for review, in this project ('' = off)
  reviewTaskProject: '',
  reviewTaskType: 'Task',
  reviewLeadDays: 14,
  // write each issue's verdict to the `precedent` issue property (JQL: precedentVerdict = conflict)
  issueProperty: true,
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

/** A cached value that expires (status lists, field ids): null once older than maxAgeMs. */
export async function getCachedMeta(key, maxAgeMs) {
  const v = await kvs.get(`meta:${key}`);
  if (!v || !v.cachedAt || Date.now() - Date.parse(v.cachedAt) > maxAgeMs) return null;
  return v.value;
}

export async function setCachedMeta(key, value) {
  await kvs.set(`meta:${key}`, { value, cachedAt: new Date().toISOString() });
  return value;
}

// ---------------------------------------------------------------- TTL'd results (fixes, overlaps, jobs)

export async function getExpiring(key) {
  const res = await kvs.get(key, { metadataFields: [MetadataField.EXPIRE_TIME] });
  if (!res) return null;
  // older runtimes return the bare value
  const row = res && typeof res === 'object' && 'value' in res && 'key' in res ? res : { value: res };
  return isExpired(row) ? null : row.value;
}

export async function setExpiring(key, value, days) {
  await kvs.set(key, stripUndefined({ ...value, expiresAt: expiresAt(days) }), ttlOptions(days));
  return value;
}

export async function listExpiring(prefix, max = 500) {
  const rows = await listByPrefix(prefix, max, { metadata: true });
  return rows.filter((r) => !isExpired(r)).map((r) => ({ key: r.key, value: r.value }));
}

export async function deleteKey(key) {
  await kvs.delete(key);
}

export async function setFlag(key, value = true) {
  await kvs.set(key, value);
}

export async function getKey(key) {
  return kvs.get(key);
}

// ---------------------------------------------------------------- secrets (encrypted KVS)

export async function getSecretValue(key) {
  return (await kvs.getSecret(key)) || null;
}

export async function setSecretValue(key, value) {
  await kvs.setSecret(key, value);
}

export async function deleteSecretValue(key) {
  await kvs.deleteSecret(key);
}

// ---------------------------------------------------------------- activity log

const LOG_DAYS = 30;

export async function logActivity(entry) {
  const ts = Date.now();
  const key = `log:${String(9999999999999 - ts).padStart(13, '0')}:${Math.random().toString(36).slice(2, 8)}`;
  await kvs.set(key, { ...entry, at: new Date(ts).toISOString(), expiresAt: expiresAt(LOG_DAYS, ts) }, ttlOptions(LOG_DAYS));
}

export async function recentActivity(limit = 25) {
  // keys are reverse-chronological, so the first page is the newest; expired entries may linger
  // for up to 48 hours before Forge purges them, so read a little more and drop those
  const page = await kvs
    .query({ metadataFields: [MetadataField.EXPIRE_TIME] })
    .where('key', WhereConditions.beginsWith('log:'))
    .limit(Math.min(limit + 10, PAGE))
    .getMany();
  return page.results
    .filter((r) => !isExpired(r))
    .slice(0, limit)
    .map((r) => {
      const { expiresAt: _drop, ...rest } = r.value || {};
      return rest;
    });
}
