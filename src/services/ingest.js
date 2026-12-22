// Confluence -> ledger. Reads a page, extracts ADR-style decisions and inline /decision items,
// and upserts them with stable DEC ids keyed by page + item.

import { extractDecisionsFromPage } from '../engine/adf.js';
import { getDecision, listDecisions, saveDecision } from '../store/index.js';
import { findLabelledPages, getPage } from './atlassian.js';
import { upsertFromSource } from './decisions.js';
import { validExtractedDecisions } from '../contracts/index.ts';

const NOISE_LABELS = new Set(['adr', 'decision', 'decisions', 'architecture-decision', 'decision-record']);

function tagsFor(page, extracted) {
  const fromLabels = page.labels.filter((l) => !NOISE_LABELS.has(l.toLowerCase()));
  return [...new Set([...fromLabels, ...(extracted.tags || [])])];
}

/**
 * Ingest one page. Returns { pageId, title, decisions: [{id, title, created, updated}] }.
 * `page` may be passed in when the caller already fetched it. `restore` also brings back decisions
 * someone deleted from the ledger: only for a person who asks for this page.
 */
export async function ingestPage(pageId, { page: prefetched, restore = false } = {}) {
  const page = prefetched || (await getPage(pageId));
  if (!page?.doc) return { pageId, title: page?.title || '', decisions: [] };
  // the ADF boundary: only well-formed decisions reach the ledger (an item without an id gets one by position)
  const { valid: extracted } = validExtractedDecisions(
    extractDecisionsFromPage(page.doc, { title: page.title, labels: page.labels }).map((d, i) => ({ ...d, key: d.key || `item-${i}` }))
  );
  const results = [];
  for (const d of extracted) {
    const sourceKey = `conf:${page.id}:${d.key}`;
    const input = {
      title: d.title,
      chosen: d.chosen,
      chosenAliases: d.chosenAliases,
      rejected: d.rejected,
      rationale: d.rationale,
      summary: d.summary,
      status: d.status,
      tags: tagsFor(page, d),
      decidedAt: page.createdAt,
      source: { type: 'confluence', key: sourceKey, pageId: page.id, pageTitle: page.title, url: page.url, kind: d.kind, ownerId: page.ownerId || page.authorId },
    };
    const res = await upsertFromSource(sourceKey, input, { restore });
    if (res?.decision) {
      results.push({ id: res.decision.id, title: res.decision.title, created: Boolean(res.created), updated: Boolean(res.updated), ref: d.supersededByRef || d.supersedes || null });
    }
  }
  await linkSupersession(page, extracted, results);
  return { pageId: page.id, title: page.title, decisions: results };
}

/**
 * ADR pages say "Superseded by ADR-14" or "Supersedes ADR-3". Resolve those references to
 * ledger decisions by matching the referenced ADR number in other pages' titles.
 */
async function linkSupersession(page, extracted, results) {
  const adr = extracted.find((d) => d.kind === 'adr');
  if (!adr || (!adr.supersededByRef && !adr.supersedes)) return;
  const all = await listDecisions();
  const findByRef = (ref) => {
    const num = String(ref).replace(/\D/g, '');
    if (!num) return null;
    return all.find((d) => d.source?.type === 'confluence' && new RegExp(`\\b(adr|decision)[\\s-]*0*${num}\\b`, 'i').test(d.source.pageTitle || ''));
  };
  const self = results.find((r) => r.id && all.find((d) => d.id === r.id && d.source?.kind === 'adr'));
  if (!self) return;
  if (adr.supersededByRef) {
    const target = findByRef(adr.supersededByRef);
    if (target && target.id !== self.id) {
      const me = await getDecision(self.id);
      if (me.status !== 'superseded' || me.supersededBy !== target.id) await saveDecision({ ...me, status: 'superseded', supersededBy: target.id });
      if (target.supersedes !== me.id) await saveDecision({ ...target, supersedes: me.id });
    }
  }
  if (adr.supersedes) {
    const target = findByRef(adr.supersedes);
    if (target && target.status !== 'superseded') {
      const me = await getDecision(self.id);
      await saveDecision({ ...target, status: 'superseded', supersededBy: me.id });
      await saveDecision({ ...me, supersedes: target.id });
    }
  }
}

/** Re-read the labelled decision pages (the daily catch-up for page events that never arrived). */
export async function importLabelledPages(labels, max = 40) {
  const targets = await findLabelledPages(labels, max).catch((e) => {
    console.warn('label search failed', e.message);
    return [];
  });
  const summary = { pagesScanned: 0, created: 0, updated: 0 };
  // Fetch pages in parallel (the slow part), then write decisions one page at a time so
  // DEC numbers stay sequential and supersession links resolve in a stable order.
  for (let i = 0; i < targets.length; i += 8) {
    const fetched = await Promise.all(targets.slice(i, i + 8).map((p) => getPage(p.id).catch((e) => ({ error: e.message, id: p.id }))));
    for (const page of fetched) {
      if (page.error) {
        console.warn(`ingest ${page.id} failed`, page.error);
        continue;
      }
      try {
        const res = await ingestPage(page.id, { page });
        summary.pagesScanned += 1;
        for (const d of res.decisions) {
          if (d.created) summary.created += 1;
          if (d.updated) summary.updated += 1;
        }
      } catch (e) {
        console.warn(`ingest ${page.id} failed`, e.message);
      }
    }
  }
  return summary;
}

/** Decisions whose source is this page (excluded when checking the page against the ledger). */
export async function decisionIdsFromPage(pageId) {
  const all = await listDecisions();
  return all.filter((d) => d.source?.pageId === String(pageId)).map((d) => d.id);
}
