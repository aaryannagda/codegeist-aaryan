// Decision ledger operations shared by the UI resolvers, the Rovo actions and the triggers.

import { parseDecisionSentence, parseRejectedList, splitAka, titleFor } from '../engine/parseDecision.js';
import { SAMPLE_DECISIONS } from '../engine/samples.js';
import { buildIndex } from '../engine/matcher.js';
import {
  decisionIdForSource,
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
    decidedAt: input.decidedAt || new Date().toISOString().slice(0, 10),
    reviewBy: input.reviewBy || undefined,
    scope: normalizeScope(input.scope),
    source: input.source || { type: 'manual' },
  };
  if (!record.title) record.title = record.chosen ? `Use ${record.chosen}` : 'Untitled decision';
  return record;
}

export function validateDecision(d) {
  const problems = [];
  if (!d.chosen && !d.rejected.length) problems.push('Name the option you chose, or at least one option you rejected.');
  if (d.title.length > 200) problems.push('Title is too long (200 characters max).');
  return problems;
}

export async function createDecision(input, actor) {
  const record = normalizeDecisionInput(input);
  const problems = validateDecision(record);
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
  merged.supersededBy = patch.supersededBy ?? existing.supersededBy;
  merged.supersedes = patch.supersedes ?? existing.supersedes;
  const problems = validateDecision(merged);
  if (problems.length) return { ok: false, problems };
  const saved = await saveDecision(merged);
  await logActivity({ type: 'decision-updated', decisionId: saved.id, title: saved.title, by: actor || null });
  return { ok: true, decision: saved };
}

/**
 * Record a new decision that replaces an old one, and link both ways. The replacement and the
 * superseded decision are written in one KVS transaction, so neither can exist without the other.
 */
export async function supersedeDecision(oldId, input, actor) {
  const old = await getDecision(oldId);
  if (!old) return { ok: false, problems: [`No decision ${oldId}`] };
  const record = normalizeDecisionInput({ ...input, source: input.source || { type: 'manual' } });
  const problems = validateDecision(record);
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

/** Create or update a decision that came from an external source (keeps the DEC id stable). */
export async function upsertFromSource(sourceKey, input) {
  const existingId = await decisionIdForSource(sourceKey);
  const record = normalizeDecisionInput(input);
  if (validateDecision(record).length) return null;
  if (existingId) {
    const existing = await getDecision(existingId);
    if (existing) {
      const same = JSON.stringify([existing.title, existing.chosen, existing.chosenAliases, existing.rejected, existing.status, existing.rationale]) ===
        JSON.stringify([record.title, record.chosen, record.chosenAliases, record.rejected, record.status, record.rationale]);
      if (same) return { decision: existing, changed: false };
      // keep a manual "superseded" status if the source didn't say otherwise
      const status = existing.status === 'superseded' && record.status === 'active' ? 'superseded' : record.status;
      // what people set in the ledger (scope, owner) survives a re-import of the page
      const saved = await saveDecision({
        ...existing,
        ...record,
        status,
        id: existing.id,
        createdAt: existing.createdAt,
        supersededBy: existing.supersededBy,
        scope: record.scope ?? existing.scope,
        owner: record.owner ?? existing.owner,
        ownerAccountId: record.ownerAccountId ?? existing.ownerAccountId,
      });
      return { decision: saved, changed: true, updated: true };
    }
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

/** Tests only: forget the built index. */
export function resetIndexCache() {
  cachedIndex = null;
  cachedKey = '';
}
