// Text similarity for "Fixed before?" (past bugs) and "Related work" (overlapping epics and
// pages): distinctive terms, distinctive phrases and two-way overlap. Pure and dependency-free,
// like all of src/engine.

import { BOUNDARY, STOPWORDS, stem, tokenize } from './text.js';

// Words every ticket in a software team uses. They say nothing about *which* work it is,
// so they never count as distinctive and never go into a search query.
export const SE_STOPWORDS = new Set(
  (
    'service services system systems api apis app apps application backend frontend team teams issue issues update ' +
    'updates updated implement implementing implementation add adding added change changes changed support client ' +
    'clients server servers feature features story task tasks ticket tickets bug bugs fix fixes fixed fixing work ' +
    'working works user users customer customers page pages screen screens button new old use using used make need ' +
    'needs want should would could also currently still just like via etc please thanks todo tbd wip spike epic ' +
    'improve improvement improvements enable allow allows create creating created remove removing removed handle ' +
    'handling check checks test tests testing code release releases version versions data flow flows process ' +
    'step steps item items thing things way ways time times day days week weeks part parts area areas level ' +
    'better best good bad able unable correctly properly sometimes always never right wrong instead ' +
    'fail fails failed failing failure failures error errors broken crash crashes crashed problem problems happen happens'
  ).split(/\s+/)
);

const isTermToken = (t) => t && t !== BOUNDARY && t.length > 1 && !STOPWORDS.has(t) && !SE_STOPWORDS.has(t) && !/^\d+$/.test(t);

/**
 * Content terms of a text, stemmed, with stopwords and generic software words removed.
 * @param {string} text
 * @returns {string[]}
 */
export function terms(text) {
  return tokenize(text).filter(isTermToken).map(stem);
}

/** The word a text uses for each of its stems, for showing matches: "authentica" -> "authentication". */
export function wordsByStem(text) {
  const out = new Map();
  for (const t of tokenize(text)) if (isTermToken(t) && !out.has(stem(t))) out.set(stem(t), t);
  return out;
}

/**
 * A term's weight without a corpus: identifiers, error codes and long words are rarer than
 * ordinary vocabulary. Used where an IDF over a small, pre-filtered candidate pool would collapse
 * (every candidate already shares the query words, so they would all look common).
 */
export function staticWeight(term) {
  let w = 1;
  if (/\d/.test(term) || /[_.#+]/.test(term)) w += 1;
  if (term.length >= 8) w += 0.5;
  return w;
}

/**
 * Distinctive surface words of a text, best first: words as written (lowercased), so they can go
 * straight into a Jira or Confluence text search, which does its own stemming.
 * @param {string} text
 * @param {{limit?: number}} [opts]
 * @returns {{word: string, stem: string, weight: number}[]}
 */
export function extractDistinctiveTerms(text, { limit = 6 } = {}) {
  const counts = new Map();
  // identifiers like ERR_SESSION_401 lose their underscores in tokenize(): keep them whole
  const identifiers = String(text || '').match(/\b[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+\b/g) || [];
  for (const tok of [...identifiers.map((i) => i.toLowerCase()), ...tokenize(text)]) {
    if (!isTermToken(tok) || tok.length < 3) continue;
    const s = stem(tok);
    const slot = counts.get(s) || { word: tok, stem: s, tf: 0, first: counts.size };
    slot.tf += 1;
    counts.set(s, slot);
  }
  return [...counts.values()]
    .map((c) => ({ word: c.word, stem: c.stem, weight: staticWeight(c.word) * (1 + Math.log(c.tf)), first: c.first }))
    .sort((a, b) => b.weight - a.weight || a.first - b.first)
    .slice(0, limit)
    .map(({ first, ...rest }) => rest);
}

/**
 * Distinctive two-word phrases ("currency conversion", "token refresh"): adjacent content words
 * in the same clause, neither of them a stopword or a generic software word.
 * @param {string} text
 * @param {{limit?: number}} [opts]
 * @returns {{phrase: string, key: string}[]} phrase as written (lowercased) and a stemmed key
 */
export function extractDistinctiveBigrams(text, { limit = 6 } = {}) {
  const toks = tokenize(text);
  const seen = new Map();
  for (let i = 0; i + 1 < toks.length; i++) {
    const a = toks[i];
    const b = toks[i + 1];
    if (!isTermToken(a) || !isTermToken(b) || a.length < 3 || b.length < 3) continue;
    const key = `${stem(a)} ${stem(b)}`;
    const slot = seen.get(key) || { phrase: `${a} ${b}`, key, tf: 0, first: seen.size };
    slot.tf += 1;
    seen.set(key, slot);
  }
  return [...seen.values()]
    .sort((x, y) => y.tf - x.tf || x.first - y.first)
    .slice(0, limit)
    .map(({ phrase, key }) => ({ phrase, key }));
}

/**
 * Weighted term profile: each term keeps its highest static weight times the factor of the part
 * it appears in (a title can count double).
 * @param {{text: string, factor?: number}[]} parts
 * @param {Set<string>} [extraStop] more words to ignore
 * @returns {Map<string, number>}
 */
export function weightedProfile(parts, extraStop = new Set()) {
  const weights = new Map();
  for (const { text, factor = 1 } of parts) {
    for (const t of terms(text)) {
      if (extraStop.has(t)) continue;
      weights.set(t, Math.max(weights.get(t) || 0, staticWeight(t) * factor));
    }
  }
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
 * Two-way overlap: the F1 of each profile's weight found in the other. Counting what the other
 * text says that this one does not keeps "currency conversion" apart from "currency display".
 * Independent of any candidate pool, so one threshold holds everywhere.
 */
export function twoWayOverlap(a, b) {
  const recall = coverageOf(a, b);
  const precision = coverageOf(b, a);
  const score = recall + precision ? (2 * recall * precision) / (recall + precision) : 0;
  return { score, shared: [...a.keys()].filter((t) => b.has(t)) };
}

/**
 * Distinctive word pairs: neighbouring content words within a clause, stopwords skipped and order
 * ignored, so "bulk shipment CSV import" and "import shipments in bulk from CSV" share
 * {bulk, shipment}. Keys are stems; values are the words as written in this text.
 * @param {string} text
 * @param {Set<string>} [extraStop]
 * @returns {Map<string, string>} "bulk|shipment" -> "bulk shipment"
 */
export function pairKeys(text, extraStop = new Set()) {
  const out = new Map();
  let prev = null;
  for (const tok of tokenize(text)) {
    if (tok === BOUNDARY) {
      prev = null;
      continue;
    }
    if (!isTermToken(tok) || tok.length < 3 || extraStop.has(stem(tok))) continue;
    const s = stem(tok);
    if (prev && prev.s !== s) {
      const key = [prev.s, s].sort().join('|');
      if (!out.has(key)) out.set(key, `${prev.w} ${tok}`);
    }
    prev = { s, w: tok };
  }
  return out;
}
