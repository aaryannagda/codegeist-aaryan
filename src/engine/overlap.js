// "Related work": is another team's epic, issue or page about the same piece of work?
// Two things must both hold, so a shared topic word is never enough:
//   1. at least one shared distinctive word pair ("currency conversion", "document verification");
//   2. two-way text similarity of RELATED or more, tuned against near misses such as
//      "currency conversion service" vs "currency display bug" (test/fixtures/overlap-pairs.json).

import { pairKeys, twoWayOverlap, weightedProfile, wordsByStem } from './similarity.js';
import { stem } from './text.js';

export const RELATED = 0.5;

// Planning words: every epic has them, none says what the work is.
const PLANNING_WORDS = new Set(
  'build built building design designing plan planning project initiative phase mvp v1 v2 v3 q1 q2 q3 q4 roadmap epic poc pilot launch rollout milestone okr goal goals deliver delivering ship shipping'
    .split(' ')
    .map(stem)
);

function profileOf(item) {
  return weightedProfile([{ text: item.text || '', factor: 1 }, { text: item.title || '', factor: 2 }], PLANNING_WORDS);
}

function pairsOf(item) {
  return pairKeys(`${item.title || ''}\n${item.text || ''}`, PLANNING_WORDS);
}

/**
 * @param {{title: string, text?: string}} a
 * @param {{title: string, text?: string}} b
 * @returns {{score: number, related: boolean, sharedPairs: string[], sharedTerms: string[], reasons: string[]}}
 */
export function overlapBetween(a, b) {
  const pa = pairsOf(a);
  const pb = pairsOf(b);
  const sharedPairs = [...pa.keys()].filter((k) => pb.has(k)).map((k) => pa.get(k));
  const sim = twoWayOverlap(profileOf(a), profileOf(b));
  const related = sharedPairs.length > 0 && sim.score >= RELATED;
  const reasons = [];
  if (sharedPairs.length) reasons.push(`both mention “${sharedPairs.slice(0, 2).join('”, “')}”`);
  const words = wordsByStem(`${a.title || ''}\n${a.text || ''}`);
  if (sim.shared.length) reasons.push(`shared words: ${sim.shared.slice(0, 5).map((t) => words.get(t) || t).join(', ')}`);
  return { score: Math.round(sim.score * 100) / 100, related, sharedPairs, sharedTerms: sim.shared, reasons };
}

/**
 * Rank candidates against the current item and keep the related ones.
 * @param {{title: string, text?: string}} current
 * @param {{kind: 'issue'|'page', id: string, key?: string, title: string, text?: string}[]} candidates
 * @param {{limit?: number, dismissed?: Set<string>}} [opts] dismissed: ids/keys marked "Not related"
 */
export function rankRelated(current, candidates, { limit = 3, dismissed = new Set() } = {}) {
  return candidates
    .filter((c) => !dismissed.has(c.key || c.id))
    .map((c) => ({ c, o: overlapBetween(current, c) }))
    .filter(({ o }) => o.related)
    .sort((x, y) => y.o.score - x.o.score || y.o.sharedPairs.length - x.o.sharedPairs.length)
    .slice(0, limit)
    .map(({ c, o }) => ({ kind: c.kind, id: c.id, ...(c.key ? { key: c.key } : {}), score: o.score, reasons: o.reasons }));
}

/** The words to search for related work with: the best pairs, then the best single terms. */
export function relatedSearchTerms(item, { pairs = 3, terms = 2 } = {}) {
  const pa = [...pairsOf(item).values()].slice(0, pairs);
  const prof = [...profileOf(item).entries()].sort((x, y) => y[1] - x[1]).map(([t]) => t);
  const words = prof.filter((t) => !pa.some((p) => p.includes(t))).slice(0, terms);
  return { pairs: pa, words };
}
