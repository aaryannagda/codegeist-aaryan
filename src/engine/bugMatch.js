// Scores how likely a resolved bug is the same bug as a new report. Candidates come pre-filtered
// by a Jira text search, so an IDF over that pool would call every shared word common; instead
// terms carry a static weight (identifiers and long words count more) and term frequency is
// sublinear. Error signatures, when the report has any, carry their own share of the score.

import { normalize } from './text.js';
import { extractDistinctiveBigrams, staticWeight, terms } from './similarity.js';
import { extractSignatures, signatureOverlap } from './signatures.js';

export const LIKELY = 0.6;
export const SIMILAR = 0.4;
// without a shared exception, code or frame, "likely the same bug" needs this much two-way overlap
export const LIKELY_TEXT = 0.62;

// Words of bug reports and error templates that say nothing about which bug it is
// ("TypeError: cannot read properties of undefined (reading 'name')").
const BUG_STOPWORDS = new Set([
  'cannot', 'read', 'reading', 'properties', 'property', 'undefined', 'null', 'nil', 'show', 'shows', 'showing', 'wrong',
  'return', 'returns', 'returned', 'get', 'gets', 'got', 'after', 'when', 'load', 'loads', 'loading', 'slow', 'still',
  'expected', 'actual', 'steps', 'reproduce', 'repro', 'see', 'seen', 'getting',
]);

const WEIGHTS_WITH_SIGNATURES = { text: 0.5, signatures: 0.3, component: 0.1, recency: 0.1 };
const WEIGHTS_TEXT_ONLY = { text: 0.75, signatures: 0, component: 0.15, recency: 0.1 };

/** Weighted term profile of a bug: summary words count double. */
function profile(bug) {
  const weights = new Map();
  const add = (text, factor) => {
    for (const t of terms(text)) {
      if (BUG_STOPWORDS.has(t)) continue;
      weights.set(t, Math.max(weights.get(t) || 0, staticWeight(t) * factor));
    }
  };
  add(bug.description, 1);
  add(bug.summary, 2);
  return weights;
}

function coverageOf(a, b) {
  let total = 0;
  let hit = 0;
  for (const [t, w] of a) {
    total += w;
    if (b.has(t)) hit += w;
  }
  return total ? hit / total : 0;
}

/**
 * Two-way overlap (F1 of each report's weighted words found in the other). One-way coverage
 * would call "Checkout returns 500 for Amex cards" a match for "Checkout returns 500 when the
 * coupon is empty"; counting what the other report says that this one does not, it is not.
 */
function textOverlap(cur, cand, curText, candText) {
  const recall = coverageOf(cur, cand);
  const precision = coverageOf(cand, cur);
  const score = recall + precision ? (2 * recall * precision) / (recall + precision) : 0;
  const shared = [...cur.keys()].filter((t) => cand.has(t));
  // shared two-word phrases, for the explanation only
  const curPhrases = new Map(extractDistinctiveBigrams(curText, { limit: 20 }).map((b) => [b.key, b.phrase]));
  const sharedPhrases = extractDistinctiveBigrams(candText, { limit: 40 })
    .filter((b) => curPhrases.has(b.key))
    .map((b) => curPhrases.get(b.key));
  return { score, shared, sharedPhrases };
}

function setOverlap(a, b) {
  const A = new Set((a || []).map((x) => normalize(x)));
  const B = new Set((b || []).map((x) => normalize(x)));
  if (!A.size || !B.size) return 0;
  let n = 0;
  for (const x of A) if (B.has(x)) n++;
  return n / Math.min(A.size, B.size);
}

function recency(resolved, now, lookbackDays) {
  if (!resolved) return 0.5;
  const ageDays = (now - Date.parse(resolved)) / 86400e3;
  if (!(ageDays >= 0)) return 0.5;
  if (ageDays <= 90) return 1;
  return Math.max(0, 1 - (ageDays - 90) / Math.max(1, lookbackDays - 90));
}

function ago(resolved, now) {
  const days = Math.round((now - Date.parse(resolved)) / 86400e3);
  if (!(days >= 0)) return '';
  if (days < 45) return `${Math.max(1, days)} day${days === 1 ? '' : 's'} ago`;
  if (days < 540) return `${Math.round(days / 30)} months ago`;
  return `${(days / 365).toFixed(1)} years ago`;
}

/**
 * @param {{summary: string, description?: string, components?: string[], labels?: string[]}} current
 * @param {{key?: string, summary: string, description?: string, components?: string[], labels?: string[], resolved?: string}} candidate
 * @param {{now?: number, lookbackDays?: number, currentSignatures?: object}} [opts]
 * @returns {{score: number, likely: boolean, similar: boolean, reasons: string[], parts: object}}
 */
export function scorePastBug(current, candidate, { now = Date.now(), lookbackDays = 730, currentSignatures } = {}) {
  const curText = `${current.summary}\n${current.description || ''}`;
  const candText = `${candidate.summary}\n${candidate.description || ''}`;
  const curSig = currentSignatures || extractSignatures(curText);
  const candSig = extractSignatures(candText);
  const text = textOverlap(profile(current), profile(candidate), curText, candText);
  const sig = signatureOverlap(curSig, candSig);
  const component = setOverlap([...(current.components || []), ...(current.labels || [])], [...(candidate.components || []), ...(candidate.labels || [])]);
  const rec = recency(candidate.resolved, now, lookbackDays);
  const w = curSig.all.length ? WEIGHTS_WITH_SIGNATURES : WEIGHTS_TEXT_ONLY;
  const score = w.text * text.score + w.signatures * sig.score + w.component * component + w.recency * rec;

  // "Likely the same bug" needs real evidence: most of both reports' distinctive words, or a
  // shared exception, error code or stack frame. A shared "500" or "timeout" never suffices.
  const likely = score >= LIKELY && (text.score >= LIKELY_TEXT || (sig.strong && text.score >= 0.3));
  const reasons = [];
  if (sig.shared.length) reasons.push(`same error: ${sig.shared.slice(0, 3).join(', ')}`);
  if (text.sharedPhrases.length) reasons.push(`same wording: “${text.sharedPhrases.slice(0, 2).join('”, “')}”`);
  else if (text.shared.length) reasons.push(`shared words: ${text.shared.slice(0, 4).join(', ')}`);
  if (component > 0) reasons.push('same component or label');
  if (candidate.resolved) reasons.push(`fixed ${ago(candidate.resolved, now)}`);
  return {
    score: Math.round(score * 100) / 100,
    likely,
    similar: score >= SIMILAR,
    reasons,
    parts: { text: text.score, signatures: sig.score, component, recency: rec },
  };
}

/**
 * Rank candidates and keep the ones worth showing.
 * @returns {{key: string, score: number, likely: boolean, reasons: string[]}[]} best first, at most `limit`
 */
export function rankPastBugs(current, candidates, { limit = 3, now = Date.now(), lookbackDays = 730 } = {}) {
  const currentSignatures = extractSignatures(`${current.summary}\n${current.description || ''}`);
  return candidates
    .filter((c) => c.key !== current.key)
    .map((c) => ({ key: c.key, ...scorePastBug(current, c, { now, lookbackDays, currentSignatures }) }))
    .filter((r) => r.similar)
    .sort((a, b) => Number(b.likely) - Number(a.likely) || b.score - a.score)
    .slice(0, limit)
    .map(({ key, score, likely, reasons }) => ({ key, score, likely, reasons }));
}

