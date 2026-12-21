// Text similarity for Precedent: BM25 scoring, distinctive terms and distinctive phrases.
// Used by the decision matcher (topic relevance), "Fixed before?" (past bugs) and
// "Related work" (overlapping epics and pages). Pure and dependency-free, like all of src/engine.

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

/** Stemmed bigram keys of a text, for overlap tests. */
export function bigramKeys(text) {
  return new Set(extractDistinctiveBigrams(text, { limit: 1000 }).map((b) => b.key));
}

/**
 * Corpus statistics for BM25.
 * @param {string[][]} docs term lists
 */
export function bm25Stats(docs) {
  const df = new Map();
  let total = 0;
  for (const doc of docs) {
    total += doc.length;
    for (const t of new Set(doc)) df.set(t, (df.get(t) || 0) + 1);
  }
  const n = docs.length;
  return { n, avgdl: n ? total / n : 0, df };
}

/** BM25 IDF (the +1 variant, never negative). */
export function bm25Idf(term, stats) {
  const df = stats.df.get(term) || 0;
  return Math.log(1 + (stats.n - df + 0.5) / (df + 0.5));
}

/**
 * Okapi BM25 of a document for a query.
 * @param {string[]} queryTerms
 * @param {string[]} docTerms
 * @param {{n: number, avgdl: number, df: Map<string, number>}} stats
 * @param {{k1?: number, b?: number, idf?: (t: string) => number}} [opts] idf overrides the corpus IDF
 */
export function scoreBM25(queryTerms, docTerms, stats, { k1 = 1.2, b = 0.75, idf } = {}) {
  if (!queryTerms.length || !docTerms.length) return 0;
  const tf = new Map();
  for (const t of docTerms) tf.set(t, (tf.get(t) || 0) + 1);
  const avgdl = stats.avgdl || docTerms.length;
  const norm = k1 * (1 - b + (b * docTerms.length) / avgdl);
  let score = 0;
  for (const q of new Set(queryTerms)) {
    const f = tf.get(q);
    if (!f) continue;
    const w = idf ? idf(q) : bm25Idf(q, stats);
    score += (w * (f * (k1 + 1))) / (f + norm);
  }
  return score;
}

/**
 * BM25 of b for a's terms, divided by what a would score against itself: about 1 when b covers
 * everything distinctive in a, about 0 when it covers nothing. Length-normalised on b, so a long
 * page does not look relevant just because it uses many words.
 */
export function bm25Similarity(aTerms, bTerms, stats, opts = {}) {
  const self = scoreBM25(aTerms, aTerms, { ...stats, avgdl: stats.avgdl || aTerms.length }, opts);
  if (!self) return 0;
  return Math.min(1, scoreBM25(aTerms, bTerms, stats, opts) / self);
}
