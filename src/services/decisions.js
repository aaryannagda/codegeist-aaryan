// Decision ledger operations shared by the UI resolvers, the Rovo actions and the triggers.

import { parseDecisionSentence, parseRejectedList, titleFor } from '../engine/parseDecision.js';
import { SAMPLE_DECISIONS } from '../engine/samples.js';
import { buildIndex } from '../engine/matcher.js';
import {
  decisionIdForSource,
  getDecision,
  listDecisions,
  logActivity,
  saveDecision,
} from '../store/index.js';

export const STATUSES = ['active', 'proposed', 'superseded', 'deprecated'];

function cleanTags(tags) {
  const list = Array.isArray(tags) ? tags : String(tags || '').split(/[,;\n]/);
  return [...new Set(list.map((t) => String(t).trim().toLowerCase()).filter(Boolean))].slice(0, 12);
}

/**
 * Accepts loose input (from a form, Rovo, MCP or an ingested page) and returns a clean record.
 * If only free text is given, the sentence parser fills in chosen/rejected/rationale.
 */
export function normalizeDecisionInput(input = {}) {
  const text = input.statement || input.summary || input.text || '';
  const parsed = text ? parseDecisionSentence(text) : { chosen: '', rejected: [], rationale: '', summary: '' };
  const rejected = parseRejectedList(input.rejected ?? input.rejectedOptions);
  const record = {
    title: String(input.title || '').trim() || titleFor(parsed, text),
    chosen: String(input.chosen || input.chosenOption || parsed.chosen || '').trim(),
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
    decidedAt: input.decidedAt || new Date().toISOString().slice(0, 10),
    reviewBy: input.reviewBy || undefined,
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

/** Record a new decision that replaces an old one, and link both ways. */
export async function supersedeDecision(oldId, input, actor) {
  const old = await getDecision(oldId);
  if (!old) return { ok: false, problems: [`No decision ${oldId}`] };
  const created = await createDecision({ ...input, supersedes: old.id, source: input.source || { type: 'manual' } }, actor);
  if (!created.ok) return created;
  const replacement = await saveDecision({ ...created.decision, supersedes: old.id });
  await saveDecision({ ...old, status: 'superseded', supersededBy: replacement.id });
  await logActivity({ type: 'decision-superseded', decisionId: old.id, by: actor || null, replacement: replacement.id });
  return { ok: true, decision: replacement, superseded: old.id };
}

/** Create or update a decision that came from an external source (keeps the DEC id stable). */
export async function upsertFromSource(sourceKey, input) {
  const existingId = await decisionIdForSource(sourceKey);
  const record = normalizeDecisionInput(input);
  if (validateDecision(record).length) return null;
  if (existingId) {
    const existing = await getDecision(existingId);
    if (existing) {
      const same = JSON.stringify([existing.title, existing.chosen, existing.rejected, existing.status, existing.rationale]) ===
        JSON.stringify([record.title, record.chosen, record.rejected, record.status, record.rationale]);
      if (same) return { decision: existing, changed: false };
      // keep a manual "superseded" status if the source didn't say otherwise
      const status = existing.status === 'superseded' && record.status === 'active' ? 'superseded' : record.status;
      const saved = await saveDecision({ ...existing, ...record, status, id: existing.id, createdAt: existing.createdAt, supersededBy: existing.supersededBy });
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

/** Build (or reuse within this invocation) the matcher index for the current ledger. */
export async function currentIndex() {
  const decisions = await listDecisions();
  const key = decisions.map((d) => `${d.id}:${d.updatedAt}`).join('|');
  if (!cachedIndex || key !== cachedKey) {
    cachedIndex = buildIndex(decisions);
    cachedKey = key;
  }
  return { index: cachedIndex, decisions };
}
