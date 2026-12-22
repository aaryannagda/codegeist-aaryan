// Decision ledger operations shared by the UI resolvers, the Rovo actions and the triggers.

import { parseDecisionSentence, parseRejectedList, splitAka, titleFor } from '../engine/parseDecision.js';
import { SAMPLE_DECISIONS } from '../engine/samples.js';
import { buildIndex } from '../engine/matcher.js';
import {
  decisionForSource,
  getDecision,
  listDecisions,
  loadMatcherIndex,
  logActivity,
  nextDecisionId,
  saveDecision,
  saveDecisions,
} from '../store/index.js';

export const STATUSES = ['active', 'proposed', 'superseded', 'deprecated'];

function cleanTags(tags) {
  const list = Array.isArray(tags) ? tags : String(tags || '').split(/[,;\n]/);
  return [...new Set(list.map((t) => String(t).trim().toLowerCase()).filter(Boolean))].slice(0, 12);
}

function cleanList(value, { upper = false, max = 20 } = {}) {
  const list = Array.isArray(value) ? value : String(value || '').split(/[,;\n]/);
  return [...new Set(list.map((t) => String(t).trim()).filter(Boolean).map((t) => (upper ? t.toUpperCase() : t)))].slice(0, max);
}

/**
 * Where a decision applies. No scope (or an empty one) means everywhere.
 * Accepts {projectKeys, components, labels} as arrays or comma-separated text.
 */
export function normalizeScope(scope) {
  if (!scope || scope.global === true) return undefined;
  const projectKeys = cleanList(scope.projectKeys, { upper: true });
  const components = cleanList(scope.components);
  const labels = cleanList(scope.labels).map((l) => l.toLowerCase());
  if (!projectKeys.length && !components.length && !labels.length) return undefined;
  return { global: false, projectKeys, components, labels };
}

/** "2027-06-30" from a date as people and agents write it, or undefined if it is not one. */
function isoDay(value) {
  const s = String(value || '').trim();
  if (!s) return undefined;
  const t = Date.parse(/^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : s);
  return Number.isNaN(t) ? undefined : new Date(t).toISOString().slice(0, 10);
}

/** Where a decision came from. Only real web addresses are kept: Jira refuses a comment that links to anything else. */
function cleanSource(source) {
  if (!source) return { type: 'manual' };
  return source.url && !/^https?:\/\/\S+$/i.test(source.url) ? { ...source, url: null } : source;
}

/**
 * Accepts loose input (from a form, Rovo, MCP or an ingested page) and returns a clean record.
 * If only free text is given, the sentence parser fills in chosen/rejected/rationale.
 */
export function normalizeDecisionInput(input = {}) {
  const text = input.statement || input.summary || input.text || '';
  const parsed = text ? parseDecisionSentence(text) : { chosen: '', rejected: [], rationale: '', summary: '' };
  const rejected = parseRejectedList(input.rejected ?? input.rejectedOptions);
  // "Keycloak (aka Red Hat SSO)" in the chosen field: the name, plus its other names
  const chosenRaw = splitAka(String(input.chosen || input.chosenOption || parsed.chosen || '').trim());
  const chosenAliases = [...new Set([...chosenRaw.aliases, ...cleanList(input.chosenAliases)])];
  const record = {
    title: String(input.title || '').trim() || titleFor(parsed, text),
    chosen: chosenRaw.name,
    chosenAliases: chosenAliases.length ? chosenAliases : undefined,
    summary: String(input.summary || text || '').trim(),
    rationale: String(input.rationale || parsed.rationale || '').trim(),
    rejected: (rejected.length ? rejected : parsed.rejected).map((r) => ({
      option: String(r.option).trim(),
      reason: String(r.reason || '').trim(),
      ...(r.aliases?.length ? { aliases: r.aliases } : {}),
    })),
    tags: cleanTags(input.tags),
    status: STATUSES.includes(String(input.status || '').toLowerCase()) ? String(input.status).toLowerCase() : 'active',
    owner: input.owner ? String(input.owner).trim() : undefined,
    // the Atlassian account the review task is assigned to (picked in the ledger form)
    ownerAccountId: /^[\w:-]{6,128}$/.test(String(input.ownerAccountId || '')) ? String(input.ownerAccountId) : undefined,
    decidedAt: isoDay(input.decidedAt) || new Date().toISOString().slice(0, 10),
    reviewBy: isoDay(input.reviewBy),
    scope: normalizeScope(input.scope),
    source: cleanSource(input.source),
  };
  if (!record.title) record.title = record.chosen ? `Use ${record.chosen}` : 'Untitled decision';
  return record;
}

/** @param {object} [input] what the record was made from, for problems the clean record no longer shows */
export function validateDecision(d, input = {}) {
  const problems = [];
  if (input.reviewBy && !d.reviewBy) problems.push('The review date must be a date, for example 2027-06-30.');
  if (!d.chosen && !d.rejected.length) problems.push('Name the option you chose, or at least one option you rejected.');
  if (d.title.length > 200) problems.push('Title is too long (200 characters max).');
  return problems;
}

export async function createDecision(input, actor) {
  const record = normalizeDecisionInput(input);
  const problems = validateDecision(record, input);
  if (problems.length) return { ok: false, problems };
  record.createdBy = actor || undefined;
  const saved = await saveDecision(record);
  await logActivity({ type: 'decision-created', decisionId: saved.id, title: saved.title, by: actor || null, via: record.source.type });
  return { ok: true, decision: saved };
}

export async function updateDecision(id, patch, actor) {
  const existing = await getDecision(id);
  if (!existing) return { ok: false, problems: [`No decision ${id}`] };
  const merged = { ...existing, ...normalizeDecisionInput({ ...existing, ...patch, source: existing.source }) };
  merged.id = existing.id;
  merged.createdAt = existing.createdAt;
  // a decision back in force was not replaced after all
  merged.supersededBy = merged.status === 'superseded' ? patch.supersededBy ?? existing.supersededBy : undefined;
  merged.supersedes = patch.supersedes ?? existing.supersedes;
  const problems = validateDecision(merged, patch);
  if (problems.length) return { ok: false, problems };
  const saved = await saveDecision(merged);
  await logActivity({ type: 'decision-updated', decisionId: saved.id, title: saved.title, by: actor || null });
  return { ok: true, decision: saved };
}

/** What a replacement keeps from the decision it replaces, unless it says otherwise: where it applies, its topics and who owns it. */
export function inheritedFrom(old, input = {}) {
  return {
    tags: input.tags ?? old.tags,
    scope: input.scope ?? old.scope,
    owner: input.owner ?? old.owner,
    ownerAccountId: input.ownerAccountId ?? old.ownerAccountId,
  };
}

/**
 * Record a new decision that replaces an old one, and link both ways. The replacement and the
 * superseded decision are written in one KVS transaction, so neither can exist without the other.
 */
export async function supersedeDecision(oldId, input, actor) {
  const old = await getDecision(oldId);
  if (!old) return { ok: false, problems: [`No decision ${oldId}`] };
  const record = normalizeDecisionInput({ ...input, ...inheritedFrom(old, input), source: input.source || { type: 'manual' } });
  const problems = validateDecision(record, input);
  if (problems.length) return { ok: false, problems };
  const id = await nextDecisionId();
  const [replacement] = await saveDecisions([
    { ...record, id, supersedes: old.id, createdBy: actor || undefined },
    { ...old, status: 'superseded', supersededBy: id },
  ]);
  await logActivity({ type: 'decision-created', decisionId: replacement.id, title: replacement.title, by: actor || null, via: record.source.type });
  await logActivity({ type: 'decision-superseded', decisionId: old.id, by: actor || null, replacement: replacement.id });
  return { ok: true, decision: replacement, superseded: old.id };
}

/**
 * Accept a proposed decision. If it proposes to supersede another, the proposal becomes active
 * and the old decision superseded in one transaction.
 */
export async function acceptProposal(id, actor) {
  const proposal = await getDecision(id);
  if (!proposal) return { ok: false, problems: [`No decision ${id}`] };
  if (!proposal.proposedToSupersede) return updateDecision(id, { status: 'active' }, actor);
  const old = await getDecision(proposal.proposedToSupersede);
  const title = String(proposal.title || '').replace(/\s*\(proposed change to DEC-\d+\)\s*$/i, '');
  const accepted = { ...proposal, title, status: 'active', supersedes: old?.id, proposedToSupersede: undefined };
  const [saved] = await saveDecisions(old ? [accepted, { ...old, status: 'superseded', supersededBy: proposal.id }] : [accepted]);
  if (old) await logActivity({ type: 'decision-superseded', decisionId: old.id, by: actor || null, replacement: saved.id });
  return { ok: true, decision: saved };
}

/** Everything a source says about a decision, as one short string to compare imports by. */
function fingerprintOf(r) {
  const s = JSON.stringify([r.title, r.chosen, r.chosenAliases, r.rejected, r.rationale, r.summary, r.status, r.tags]);
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return `${(h >>> 0).toString(36)}-${s.length}`;
}

/**
 * Create or update a decision that came from an external source (keeps the DEC id stable).
 * The source only wins when it changed since the last import: what people did in the ledger
 * meanwhile (edits, accepting, deprecating, deleting) otherwise stands.
 * @param {{restore?: boolean}} [opts] restore: import it even if someone deleted it from the ledger
 */
export async function upsertFromSource(sourceKey, input, { restore = false } = {}) {
  const { id: existingId, deleted } = await decisionForSource(sourceKey);
  if (deleted && !restore) return null;
  const record = normalizeDecisionInput(input);
  if (validateDecision(record).length) return null;
  record.source = { ...record.source, fingerprint: fingerprintOf(record), status: record.status };
  const existing = existingId ? await getDecision(existingId) : null;
  if (existing) {
    const last = existing.source?.fingerprint;
    if (last === record.source.fingerprint) return { decision: existing, changed: false };
    // imported before fingerprints, and still the same: note the fingerprint and change nothing else
    const content = (r) => JSON.stringify([r.title, r.chosen, r.chosenAliases, r.rejected, r.rationale]);
    if (!last && content(existing) === content(record)) {
      return { decision: await saveDecision({ ...existing, source: record.source }), changed: false };
    }
    const statusMoved = last ? existing.source.status !== record.status : existing.status === 'proposed';
    const status = statusMoved && !(existing.status === 'superseded' && record.status === 'active') ? record.status : existing.status;
    const saved = await saveDecision({
      ...existing,
      title: record.title,
      chosen: record.chosen,
      chosenAliases: record.chosenAliases,
      rejected: record.rejected,
      rationale: record.rationale,
      summary: record.summary,
      tags: cleanTags([...record.tags, ...(existing.tags || [])]),
      source: record.source,
      status,
      supersededBy: status === 'superseded' ? existing.supersededBy : undefined,
    });
    return { decision: saved, changed: true, updated: true };
  }
  const saved = await saveDecision(record);
  if (record.source?.type !== 'sample') {
    await logActivity({ type: 'decision-imported', decisionId: saved.id, title: saved.title, via: record.source?.type });
  }
  return { decision: saved, changed: true, created: true };
}

export async function loadSampleDecisions(actor) {
  const existing = await listDecisions();
  const created = [];
  for (const sample of SAMPLE_DECISIONS) {
    const key = `sample:${sample.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 80)}`;
    if (existing.some((d) => d.source?.key === key)) continue;
    const { supersededByIndex, ...rest } = sample;
    const res = await upsertFromSource(key, { ...rest, source: { type: 'sample', key } });
    if (res?.decision) created.push({ ...res.decision, supersededByIndex });
  }
  // wire up superseded links between samples
  const all = await listDecisions();
  for (const d of created) {
    if (d.supersededByIndex === undefined) continue;
    const target = SAMPLE_DECISIONS[d.supersededByIndex];
    const replacement = all.find((x) => x.title === target.title);
    if (replacement) {
      await saveDecision({ ...(await getDecision(d.id)), supersededBy: replacement.id, status: 'superseded' });
      await saveDecision({ ...(await getDecision(replacement.id)), supersedes: d.id });
    }
  }
  if (created.length) await logActivity({ type: 'samples-loaded', count: created.length, by: actor || null });
  return created.length;
}

/** Search the ledger by free text, status and tag; returns lightweight rows. */
export async function searchDecisions({ query = '', status = '', tag = '' } = {}) {
  const all = await listDecisions();
  const q = String(query || '').toLowerCase().trim();
  const words = q.split(/\s+/).filter(Boolean);
  return all.filter((d) => {
    if (status && status !== 'all' && d.status !== status) return false;
    if (tag && !(d.tags || []).includes(String(tag).toLowerCase())) return false;
    if (!words.length) return true;
    const hay = [d.id, d.title, d.chosen, d.summary, d.rationale, ...(d.tags || []), ...(d.rejected || []).flatMap((r) => [r.option, r.reason])]
      .join(' ')
      .toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

let cachedIndex = null;
let cachedKey = '';

/**
 * The matcher index for the decisions in force. Reads the compact idx:matcher (one round trip
 * when it is current) instead of listing every decision, and reuses the built index for as long
 * as the ledger version holds.
 * @returns {Promise<{index: object, decisions: object[], version: string}>} decisions are compact entries
 */
export async function currentIndex() {
  const { version, entries } = await loadMatcherIndex();
  if (!cachedIndex || version !== cachedKey) {
    cachedIndex = buildIndex(entries);
    cachedKey = version;
  }
  return { index: cachedIndex, decisions: entries, version };
}
