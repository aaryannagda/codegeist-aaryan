// The Precedent matcher: given some proposed work (an issue, a page, a plan from a coding
// agent) and the team's decision ledger, find which decisions it conflicts with, implements
// or is merely related to, and explain why in plain language.
//
// Design goals:
//  - deterministic and explainable: every finding carries the exact option, the cue word
//    that set the intent ("migrate ... to", "instead of", "remove") and a text snippet;
//  - cheap enough to run on every issue/page event with no LLM call;
//  - LLM layers (the Rovo agent, an MCP client) reason on top of these findings.

import {
  BOUNDARY,
  GENERIC,
  STOPWORDS,
  cosine,
  isContentWord,
  snippetAround,
  stem,
  surfaceForms,
  termFreq,
  tokenize,
  normalize,
} from './text.js';
import { closestTerm } from './fuzzy.js';

export const VERDICT_ORDER = { conflict: 0, possible: 1, aligned: 2, related: 3 };

export const DEFAULT_THRESHOLDS = {
  conflict: 0.6,
  possible: 0.45,
  aligned: 0.45,
  relatedCosine: 0.16,
};

export const SENSITIVITY = {
  strict: { conflict: 0.7, possible: 0.55, aligned: 0.5, relatedCosine: 0.2 },
  balanced: DEFAULT_THRESHOLDS,
  eager: { conflict: 0.5, possible: 0.35, aligned: 0.4, relatedCosine: 0.12 },
};

// ---------------------------------------------------------------------------
// Intent cues
// ---------------------------------------------------------------------------

const NEGATIONS = new Set([
  'not', 'no', 'never', 'dont', 'wont', 'cant', 'cannot', 'shouldnt', 'wouldnt', 'mustnt', 'avoid', 'avoiding',
  'without', 'against', 'nor', 'ban', 'banned', 'forbid', 'forbidden', 'prohibit', 'disallow', 'reject', 'rejected',
  'rejecting', 'unlike',
]);

const ADOPT_VERBS = new Set([
  'use', 'using', 'uses', 'used', 'adopt', 'adopting', 'adopted', 'introduce', 'introducing', 'add', 'adding',
  'integrate', 'integrating', 'implement', 'implementing', 'try', 'trying', 'trial', 'trialing', 'trialling',
  'evaluate', 'evaluating', 'pilot', 'piloting', 'prototype', 'prototyping', 'spike', 'poc', 'enable', 'enabling',
  'deploy', 'deploying', 'onboard', 'onboarding', 'leverage', 'leveraging', 'choose', 'choosing', 'pick', 'picking',
  'select', 'selecting', 'standardize', 'standardise', 'standardizing', 'standardising', 'build', 'building',
  'rebuild', 'rebuilding', 'rewrite', 'rewriting', 'setup', 'configure', 'configuring', 'install', 'installing',
  'embrace', 'embracing', 'support', 'supporting', 'bring', 'bringing', 'buy', 'buying', 'license', 'licensing',
  'subscribe', 'host', 'hosting', 'run', 'running', 'store', 'storing', 'persist', 'persisting', 'wire', 'wiring',
  'expose', 'exposing', 'ship', 'shipping', 'launch', 'launching', 'roll', 'rolling', 'start', 'starting',
  'consider', 'considering', 'explore', 'exploring', 'experiment', 'experimenting', 'replatform', 'replatforming',
]);

const DIRECTIONAL_VERBS = new Set([
  'migrate', 'migrating', 'migrated', 'migration', 'move', 'moving', 'moved', 'switch', 'switching', 'switched',
  'transition', 'transitioning', 'port', 'porting', 'upgrade', 'upgrading', 'convert', 'converting', 'change',
  'changing', 'go', 'going', 'shift', 'shifting', 'replatform', 'rewrite', 'rewriting', 'consolidate',
  'consolidating', 'standardize', 'standardise', 'standardizing', 'standardising', 'lift',
]);

const REMOVE_VERBS = new Set([
  'remove', 'removing', 'removed', 'drop', 'dropping', 'dropped', 'deprecate', 'deprecating', 'deprecated', 'sunset',
  'sunsetting', 'decommission', 'decommissioning', 'retire', 'retiring', 'kill', 'killing', 'eliminate',
  'eliminating', 'ditch', 'ditching', 'abandon', 'abandoning', 'replace', 'replacing', 'uninstall', 'uninstalling',
  'disable', 'disabling', 'delete', 'deleting', 'unwind', 'unwinding', 'offboard', 'offboarding', 'rollback',
]);

const REPLACE_VERBS = new Set(['replace', 'replacing', 'replaced', 'swap', 'swapping', 'swapped', 'substitute']);

// "swap Unleash for LaunchDarkly", "trade X for Y": the option after "for" is the one being adopted.
const SWAP_VERBS = new Set(['swap', 'swapping', 'swapped', 'trade', 'trading', 'traded', 'exchange', 'exchanging']);

const PREFERENCE_VERBS = new Set([
  'prefer', 'prefers', 'preferred', 'preferring', 'chose', 'choose', 'chosen', 'picked', 'pick', 'selected', 'select',
  'favor', 'favour', 'favored', 'favoured', 'recommend', 'recommended', 'prioritize', 'prioritise',
]);

const COMPARE_WORDS =new Set(['vs', 'versus', 'compare', 'comparing', 'comparison', 'benchmark', 'benchmarking', 'or']);

const AFTER_ADOPT = new Set([
  'instead', 'adoption', 'rollout', 'integration', 'poc', 'spike', 'pilot', 'setup', 'implementation', 'onboarding',
  'support', 'trial', 'prototype',
]);
const AFTER_REMOVE = new Set(['removal', 'deprecation', 'decommission', 'sunset', 'retirement', 'teardown', 'exit']);

// Adoption cues that often describe something incidental ("add a link", "support a customer").
export const WEAK_CUES = new Set([
  'add', 'adding', 'support', 'supporting', 'store', 'storing', 'run', 'running', 'host', 'hosting', 'ship', 'shipping',
  'start', 'starting', 'roll', 'rolling', 'bring', 'bringing', 'wire', 'wiring', 'expose', 'exposing', 'consider',
  'considering', 'explore', 'exploring', 'build', 'building', 'configure', 'configuring', 'install', 'installing',
  'enable', 'enabling', 'deploy', 'deploying', 'launch', 'launching', 'used', 'uses', 'persist', 'persisting',
]);

// Nouns that, right after an option name, still mean "the option itself" ("Mixpanel SDK", "Kafka cluster").
const ADOPTION_NOUNS = new Set([
  'sdk', 'tracking', 'events', 'event', 'integration', 'support', 'library', 'plugin', 'adapter', 'connector',
  'driver', 'instance', 'cluster', 'account', 'license', 'licence', 'setup', 'migration', 'poc', 'spike', 'pilot',
  'rollout', 'adoption', 'implementation', 'deployment', 'subscription', 'trial', 'tenant', 'project', 'workspace',
]);

/** "Kafka consumer lag", "GraphQL playground link": the option only qualifies another noun. */
export function isModifierUse(tokens, end) {
  const next = tokens[end + 1];
  if (!next || next === BOUNDARY || STOPWORDS.has(next) || !isContentWord(next)) return false;
  return !GENERIC.has(next) && !ADOPTION_NOUNS.has(next);
}

const WINDOW_BEFORE = 7;
const WINDOW_AFTER = 3;

function precededByNegation(tokens, k) {
  for (let j = k - 1; j >= Math.max(0, k - 3); j--) {
    if (tokens[j] === BOUNDARY) return false;
    if (NEGATIONS.has(tokens[j])) return true;
  }
  return false;
}

function verbWithin(tokens, k, set, span = 4) {
  for (let j = k - 1; j >= Math.max(0, k - span); j--) {
    if (tokens[j] === BOUNDARY) return -1;
    if (set.has(tokens[j])) return j;
  }
  return -1;
}

/**
 * Work out what the text is *doing* with an option mentioned at tokens[start..end].
 * Returns { intent: 'adopt' | 'remove' | 'avoid' | 'mention', cue: string }.
 */
export function detectIntent(tokens, start, end) {
  for (let k = start - 1; k >= Math.max(0, start - WINDOW_BEFORE); k--) {
    const t = tokens[k];
    if (t === BOUNDARY) break;

    if (t === 'of') {
      if (tokens[k - 1] === 'instead') return { intent: 'avoid', cue: 'instead of' };
      if (tokens[k - 1] === 'rid') return { intent: 'remove', cue: 'get rid of' };
      if (['removal', 'deprecation', 'decommissioning', 'sunsetting', 'retirement'].includes(tokens[k - 1]))
        return { intent: 'remove', cue: `${tokens[k - 1]} of` };
      if (['adoption', 'use', 'usage', 'introduction', 'rollout'].includes(tokens[k - 1]))
        return { intent: 'adopt', cue: `${tokens[k - 1]} of` };
      continue;
    }
    if (t === 'than' && tokens[k - 1] === 'rather') return { intent: 'avoid', cue: 'rather than' };
    if (t === 'over') {
      // "prefer Keycloak over Firebase" rejects Firebase; "expose X over GraphQL" uses GraphQL.
      const pref = verbWithin(tokens, k, PREFERENCE_VERBS, 4);
      if (pref >= 0) return { intent: 'avoid', cue: `${tokens[pref]} … over` };
      continue;
    }
    if (t === 'favor' || t === 'favour') {
      // "in favour of X" handled by 'of'; "X in favour of Y" -> X removed (looked at from Y side above)
      continue;
    }
    if (t === 'from') {
      if (tokens[k - 1] === 'away') return { intent: 'remove', cue: 'away from' };
      const v = verbWithin(tokens, k, DIRECTIONAL_VERBS);
      if (v >= 0) return { intent: 'remove', cue: `${tokens[v]} from` };
      continue;
    }
    if (t === 'off') {
      const v = verbWithin(tokens, k, DIRECTIONAL_VERBS, 2);
      if (v >= 0) return { intent: 'remove', cue: `${tokens[v]} off` };
      continue;
    }
    if (t === 'out' && ['rip', 'ripping', 'phase', 'phasing', 'pull', 'pulling', 'move', 'moving'].includes(tokens[k - 1]))
      return { intent: 'remove', cue: `${tokens[k - 1]} out` };
    if (t === 'using' && ['stop', 'stopping', 'quit'].includes(tokens[k - 1])) return { intent: 'remove', cue: 'stop using' };
    if (t === 'up' && ['set', 'setting', 'spin', 'spinning', 'stand', 'standing', 'hook', 'hooking'].includes(tokens[k - 1])) {
      if (precededByNegation(tokens, k - 1)) return { intent: 'avoid', cue: `not ${tokens[k - 1]} up` };
      return { intent: 'adopt', cue: `${tokens[k - 1]} up` };
    }
    if (t === 'to' || t === 'onto' || t === 'into' || t === 'on') {
      const v = verbWithin(tokens, k, DIRECTIONAL_VERBS);
      if (v >= 0) {
        if (precededByNegation(tokens, v)) return { intent: 'avoid', cue: `not ${tokens[v]} ${t}` };
        return { intent: 'adopt', cue: `${tokens[v]} ${t}` };
      }
      if (t === 'on' && ['built', 'build', 'building', 'based', 'rely', 'relying', 'depend', 'depending'].includes(tokens[k - 1]))
        return { intent: 'adopt', cue: `${tokens[k - 1]} on` };
      continue;
    }
    if (t === 'for') {
      const v = verbWithin(tokens, k, SWAP_VERBS, 6);
      if (v >= 0) return { intent: 'adopt', cue: `${tokens[v]} … for` };
    }
    if (t === 'with') {
      const v = verbWithin(tokens, k, REPLACE_VERBS, 6);
      if (v >= 0) return { intent: 'adopt', cue: `${tokens[v]} … with` };
      if (['go', 'going', 'stick', 'sticking', 'stay', 'staying'].includes(tokens[k - 1]))
        return { intent: 'adopt', cue: `${tokens[k - 1]} with` };
      continue;
    }
    if (NEGATIONS.has(t)) return { intent: 'avoid', cue: t };
    if (REMOVE_VERBS.has(t)) {
      if (precededByNegation(tokens, k)) return { intent: 'mention', cue: `not ${t}` };
      return { intent: 'remove', cue: t };
    }
    if (ADOPT_VERBS.has(t)) {
      if (precededByNegation(tokens, k)) return { intent: 'avoid', cue: `not ${t}` };
      return { intent: 'adopt', cue: t };
    }
    if (COMPARE_WORDS.has(t)) return { intent: 'mention', cue: t };
  }

  for (let k = end + 1; k <= Math.min(tokens.length - 1, end + WINDOW_AFTER); k++) {
    const t = tokens[k];
    if (t === BOUNDARY) break;
    if (t === 'instead' && tokens[k + 1] !== 'of') return { intent: 'adopt', cue: 'instead' };
    if (AFTER_REMOVE.has(t)) return { intent: 'remove', cue: t };
    if (AFTER_ADOPT.has(t) && t !== 'instead') return { intent: 'adopt', cue: t };
  }
  return { intent: 'mention', cue: '' };
}

// ---------------------------------------------------------------------------
// Option matching
// ---------------------------------------------------------------------------

// Vendor names are generic on their own ("Amazon SQS" should match "SQS"), but what is left after removing
// them is only safe to match alone when it looks like a product name: "Google Analytics" must not match
// every "analytics", nor "Microsoft Teams" every "teams".
const VENDOR_WORDS = new Set(['google', 'amazon', 'microsoft', 'hashicorp', 'atlassian', 'red', 'hat', 'ibm', 'oracle', 'meta']);
const looksLikeProductName = (raw) => /\d/.test(raw) || (raw.length >= 2 && raw === raw.toUpperCase()) || /[a-z][A-Z]/.test(raw);

export function optionPattern(option, aliases = []) {
  const variants = [option, ...(aliases || [])]
    .filter(Boolean)
    .map((v) => {
      const toks = tokenize(v).filter((t) => t !== BOUNDARY && !STOPWORDS.has(t));
      const stems = toks.map(stem);
      const distinctive = stems.filter((s, i) => !GENERIC.has(toks[i]));
      const rawWords = new Map(String(v).split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => [w.toLowerCase(), w]));
      const partialOk =
        !toks.some((t) => VENDOR_WORDS.has(t)) || toks.every((t) => GENERIC.has(t) || looksLikeProductName(rawWords.get(t) || t));
      // distinctive words as tokenize() spells them: the vocabulary for spelling repair
      const words = toks.filter((t) => !GENERIC.has(t) && /^[a-z][a-z0-9]{2,}$/.test(t));
      return { stems, distinctive: distinctive.length ? distinctive : stems, partialOk, words };
    })
    .filter((v) => v.stems.length);
  return { label: option, variants };
}

/** Find occurrences of an option in the stemmed text. Returns [{start, end, quality}] */
export function findOption(pattern, stems) {
  const hits = [];
  for (const v of pattern.variants) {
    const first = v.distinctive[0];
    const window = v.stems.length + 3;
    for (let i = 0; i < stems.length; i++) {
      if (stems[i] !== first) continue;
      // contiguous full phrase?
      const fullStart = i - v.stems.indexOf(first);
      let full = fullStart >= 0;
      if (full) {
        for (let j = 0; j < v.stems.length; j++) {
          if (stems[fullStart + j] !== v.stems[j]) {
            full = false;
            break;
          }
        }
      }
      if (full) {
        hits.push({ start: fullStart, end: fullStart + v.stems.length - 1, quality: 1 });
        continue;
      }
      if (v.partialOk === false) continue;
      // all distinctive tokens nearby?
      let lo = i;
      let hi = i;
      let ok = true;
      for (const d of v.distinctive.slice(1)) {
        let found = -1;
        for (let j = Math.max(0, i - window); j <= Math.min(stems.length - 1, i + window); j++) {
          if (stems[j] === d) {
            found = j;
            break;
          }
        }
        if (found < 0) {
          ok = false;
          break;
        }
        lo = Math.min(lo, found);
        hi = Math.max(hi, found);
      }
      if (!ok) continue;
      const quality = v.distinctive.length === v.stems.length ? 0.9 : 0.75;
      hits.push({ start: lo, end: hi, quality });
    }
  }
  // de-duplicate overlapping hits, keep best quality
  hits.sort((a, b) => a.start - b.start || b.quality - a.quality);
  const out = [];
  for (const h of hits) {
    const prev = out[out.length - 1];
    if (prev && h.start <= prev.end) {
      if (h.quality > prev.quality) out[out.length - 1] = h;
      continue;
    }
    out.push(h);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Decision index
// ---------------------------------------------------------------------------

function decisionDocument(d) {
  // Weighted bag of words describing what the decision is *about*.
  const tf = new Map();
  const add = (text, w) => termFreq(tokenize(text).filter(isContentWord).map(stem), w, tf);
  add(d.title, 2);
  add(d.chosen, 2);
  add(d.summary, 1);
  add(d.rationale, 1);
  (d.rejected || []).forEach((r) => {
    add(r.option, 2);
    add(r.reason, 0.75);
  });
  add((d.tags || []).join(' '), 3);
  return tf;
}

export function buildIndex(decisions) {
  const docs = decisions.map((d) => ({ decision: d, tf: decisionDocument(d) }));
  const df = new Map();
  for (const { tf } of docs) for (const k of tf.keys()) df.set(k, (df.get(k) || 0) + 1);
  const n = Math.max(docs.length, 1);
  const idf = (term) => Math.log((n + 1) / ((df.get(term) || 0) + 0.5)) + 1;
  for (const doc of docs) {
    doc.vec = new Map([...doc.tf].map(([k, v]) => [k, (1 + Math.log(v)) * idf(k)]));
    doc.chosenPattern = doc.decision.chosen ? optionPattern(doc.decision.chosen, doc.decision.chosenAliases) : null;
    doc.rejectedPatterns = (doc.decision.rejected || [])
      .filter((r) => r && r.option)
      .map((r) => ({ rejection: r, pattern: optionPattern(r.option, r.aliases) }));
    doc.tagSet = new Set((doc.decision.tags || []).map((t) => normalize(t)));
  }
  // Option words of the decisions still in force: the only words a misspelling is repaired to.
  const vocab = new Set();
  for (const doc of docs) {
    if (doc.decision.status === 'superseded' || doc.decision.status === 'deprecated') continue;
    const patterns = [doc.chosenPattern, ...doc.rejectedPatterns.map((r) => r.pattern)].filter(Boolean);
    for (const p of patterns) for (const v of p.variants) v.words.forEach((w) => vocab.add(w));
  }
  const vocabStems = new Set([...vocab].map(stem));
  return { docs, idf, vocab, vocabStems };
}

// ---------------------------------------------------------------------------
// Spelling repair
// ---------------------------------------------------------------------------

// Words that carry the sentence's meaning: never "repaired" into an option name.
const NEVER_REPAIR = new Set([
  ...STOPWORDS, ...GENERIC, ...ADOPT_VERBS, ...DIRECTIONAL_VERBS, ...REMOVE_VERBS, ...REPLACE_VERBS, ...SWAP_VERBS,
  ...PREFERENCE_VERBS, ...NEGATIONS, ...COMPARE_WORDS, ...AFTER_ADOPT, ...AFTER_REMOVE, ...ADOPTION_NOUNS,
]);

const joinable = (t) => t && t !== BOUNDARY && !STOPWORDS.has(t) && /^[a-z0-9]+$/.test(t);

/**
 * Repair option names the text splits or misspells, against the ledger's own option words.
 *  - Split words ("Fire base", "Graph-QL", "Mix panel") are joined when the join is exactly an
 *    option word. That is the same name, so the match counts in full.
 *  - Near misses ("Firebsae", "MangoDB", "Rabit MQ") are rewritten to the closest option word
 *    within a small edit distance and marked fuzzy: a fuzzy match can ask, never accuse.
 * Words of 4-5 letters are only repaired when the text capitalises them, so "reach" never
 * becomes "React".
 * @param {string[]} tokens from tokenize()
 * @param {{vocab?: Set<string>, vocabStems?: Set<string>}} index
 * @param {Set<string>} [capitalized] lowercased words the original text wrote with a capital
 * @returns {{tokens: string[], notes: Map<number, {kind: 'join'|'fuzzy', from: string[]}>}}
 */
export function repairTokens(tokens, index, capitalized = new Set()) {
  const vocab = index.vocab;
  const notes = new Map();
  if (!vocab || !vocab.size) return { tokens, notes };
  const vocabStems = index.vocabStems || new Set();
  const known = (t) => vocab.has(t) || vocabStems.has(stem(t));
  const out = [];
  for (let i = 0; i < tokens.length; i++) {
    const a = tokens[i];
    const b = tokens[i + 1];
    if (joinable(a) && joinable(b) && !known(a) && !known(b)) {
      const ab = a + b;
      if (vocab.has(ab)) {
        notes.set(out.length, { kind: 'join', from: [a, b] });
        out.push(ab);
        i++;
        continue;
      }
      // "Rabit MQ", "Mango DB": a short suffix split off a misspelled name
      if (b.length <= 3 && ab.length >= 6 && !NEVER_REPAIR.has(a)) {
        const term = closestTerm(ab, vocab, 1);
        if (term) {
          notes.set(out.length, { kind: 'fuzzy', from: [a, b] });
          out.push(term);
          i++;
          continue;
        }
      }
    }
    if (
      a !== BOUNDARY &&
      a.length >= 4 &&
      /^[a-z][a-z0-9]*$/.test(a) &&
      !NEVER_REPAIR.has(a) &&
      !known(a) &&
      (a.length >= 6 || capitalized.has(a))
    ) {
      const term = closestTerm(a, vocab);
      if (term) {
        notes.set(out.length, { kind: 'fuzzy', from: [a] });
        out.push(term);
        continue;
      }
    }
    out.push(a);
  }
  return { tokens: out, notes };
}

/** Lowercased words the text writes with a capital letter ("Redsi", "MangoDB"). */
function capitalizedWords(text) {
  return new Set((String(text || '').match(/[A-Za-z][A-Za-z0-9]*/g) || []).filter((w) => /[A-Z]/.test(w)).map((w) => w.toLowerCase()));
}

/** The text's own spelling of the words a repair replaced, for snippets and explanations. */
function repairedFrom(notes, start, end) {
  const out = [];
  let fuzzy = false;
  for (let i = start; i <= end; i++) {
    const n = notes.get(i);
    if (!n) continue;
    if (n.kind === 'fuzzy') fuzzy = true;
    out.push(n.from);
  }
  return { fuzzy, from: out };
}

function originalSpelling(text, from) {
  const lower = String(text || '').toLowerCase();
  for (const parts of from) {
    for (const form of [parts.join(' '), parts.join('-'), parts.join('')]) {
      const at = lower.indexOf(form);
      if (at >= 0) return String(text).slice(at, at + form.length);
    }
  }
  return from.length ? from[0].join(' ') : '';
}

function queryVector(stems, idf) {
  const tf = termFreq(stems.filter((s) => isContentWord(s)));
  return new Map([...tf].map(([k, v]) => [k, (1 + Math.log(v)) * idf(k)]));
}

function coverage(docVec, queryVec) {
  let hit = 0;
  let total = 0;
  for (const [k, w] of docVec) {
    total += w;
    if (queryVec.has(k)) hit += w;
  }
  return total ? hit / total : 0;
}

/**
 * How the option name was found: 'exact' (as written), 'joined' (split words put back together,
 * still the same name), 'fuzzy' (a guessed misspelling, capped at "possible") or 'partial'
 * (only the distinctive part of a longer name, e.g. "Firebase" for "Firebase Auth").
 */
function matchQualityOf(hit) {
  if (hit.fuzzy) return 'fuzzy';
  if (hit.from) return hit.full ? 'joined' : 'partial';
  return hit.quality === 1 ? 'exact' : 'partial';
}

const clamp01 = (x) => Math.max(0, Math.min(1, x));
const round2 = (x) => Math.round(x * 100) / 100;

// ---------------------------------------------------------------------------
// The check
// ---------------------------------------------------------------------------

/**
 * Check a piece of text against the decision index.
 * @param {string} text
 * @param {{docs, idf}} index from buildIndex
 * @param {object} [opts]
 * @param {string[]} [opts.tags] labels/components of the item being checked
 * @param {string[]} [opts.excludeDecisionIds] e.g. decisions that came from this very page
 * @param {'strict'|'balanced'|'eager'} [opts.sensitivity]
 * @param {number} [opts.limit]
 * @param {Date} [opts.now]
 */
export function checkText(text, index, opts = {}) {
  const thresholds = SENSITIVITY[opts.sensitivity] || DEFAULT_THRESHOLDS;
  const { tokens, notes } = repairTokens(tokenize(text), index, capitalizedWords(text));
  const stems = tokens.map((t) => (t === BOUNDARY ? t : stem(t)));
  // Topic relevance reads the words as written: a guessed correction may name an option,
  // but it must not also make the text look more on-topic than it is.
  const topicStems = [];
  tokens.forEach((t, i) => {
    const n = notes.get(i);
    if (n && n.kind === 'fuzzy') n.from.forEach((f) => topicStems.push(stem(f)));
    else topicStems.push(t === BOUNDARY ? t : stem(t));
  });
  const qVec = queryVector(topicStems, index.idf);
  const ctxTags = new Set((opts.tags || []).map((t) => normalize(t)));
  const exclude = new Set(opts.excludeDecisionIds || []);
  const now = opts.now || new Date();
  const findings = [];

  for (const doc of index.docs) {
    const d = doc.decision;
    if (exclude.has(d.id)) continue;
    if (d.status === 'superseded' || d.status === 'deprecated') continue;

    const cos = cosine(doc.vec, qVec);
    const cov = coverage(doc.vec, qVec);
    const tagHits = [...doc.tagSet].filter((t) => ctxTags.has(t) || qVec.has(stem(t)));
    const relFactor = clamp01(Math.max(cos / 0.25, cov / 0.35) + 0.2 * tagHits.length);

    const signals = [];
    const hitsFor = (pattern) =>
      findOption(pattern, stems).map((hit) => {
        const repaired = repairedFrom(notes, hit.start, hit.end);
        if (!repaired.from.length) return hit;
        // a guessed spelling counts for less than the name itself
        return { ...hit, full: hit.quality === 1, quality: repaired.fuzzy ? hit.quality * 0.85 : hit.quality, fuzzy: repaired.fuzzy, from: repaired.from };
      });
    for (const { rejection, pattern } of doc.rejectedPatterns) {
      for (const hit of hitsFor(pattern)) {
        const { intent, cue } = detectIntent(tokens, hit.start, hit.end);
        if (intent === 'adopt') signals.push({ kind: 'adopts-rejected', base: 1, hit, cue, option: rejection.option, reason: rejection.reason });
        else if (intent === 'mention') signals.push({ kind: 'mentions-rejected', base: 0.55, hit, cue, option: rejection.option, reason: rejection.reason });
        else signals.push({ kind: 'avoids-rejected', base: 0, align: 0.8, hit, cue, option: rejection.option, reason: rejection.reason });
      }
    }
    if (doc.chosenPattern) {
      for (const hit of hitsFor(doc.chosenPattern)) {
        const { intent, cue } = detectIntent(tokens, hit.start, hit.end);
        if (intent === 'remove' || intent === 'avoid') signals.push({ kind: 'removes-chosen', base: 0.9, hit, cue, option: d.chosen });
        else signals.push({ kind: intent === 'adopt' ? 'implements-chosen' : 'mentions-chosen', base: 0, align: intent === 'adopt' ? 1 : 0.7, hit, cue, option: d.chosen });
      }
    }

    let best = null;
    for (const s of signals) {
      // An exact, distinctive option name is strong evidence on its own; a partial match
      // ("Firebase" for "Firebase Auth") needs the surrounding topic to agree.
      const fullName = s.hit.full ?? s.hit.quality === 1;
      const relevanceWeight = fullName ? 0.55 + 0.45 * relFactor : 0.3 + 0.7 * relFactor;
      const quality = s.hit.quality * (isModifierUse(tokens, s.hit.end) ? 0.75 : 1);
      s.score = s.base > 0 ? s.base * quality * relevanceWeight : (s.align || 0) * quality * relevanceWeight;
      s.isConflict = s.base > 0;
      if (!best || (s.isConflict && !best.isConflict) || (s.isConflict === best.isConflict && s.score > best.score)) best = s;
    }

    let verdict = null;
    let score = 0;
    if (best && best.isConflict) {
      score = best.score;
      if (score >= thresholds.conflict) verdict = 'conflict';
      else if (score >= thresholds.possible) verdict = 'possible';
      // Named the option with a weak verb and the rest of the text is about something else: ask, don't accuse.
      if (verdict === 'conflict' && relFactor < 0.35 && (best.kind !== 'adopts-rejected' || WEAK_CUES.has(best.cue))) verdict = 'possible';
    }
    if (!verdict && best && !best.isConflict && best.score >= thresholds.aligned) {
      verdict = 'aligned';
      score = best.score;
    }
    if (!verdict && (cos >= thresholds.relatedCosine || (tagHits.length && cos >= thresholds.relatedCosine / 2))) {
      verdict = 'related';
      score = relFactor;
      best = null;
    }
    if (!verdict) continue;

    if (d.status === 'proposed' && verdict === 'conflict') verdict = 'possible';
    // A misspelling we guessed at can raise a question, never a conflict (and so never a comment).
    if (best && best.hit.fuzzy && verdict === 'conflict') verdict = 'possible';
    if (best && best.hit.from) best.matchedText = originalSpelling(text, best.hit.from);

    const reviewDue = d.reviewBy && new Date(d.reviewBy) < now;
    findings.push({
      decisionId: d.id,
      decisionTitle: d.title,
      decisionStatus: d.status || 'active',
      verdict,
      score: round2(score),
      relevance: round2(relFactor),
      signal: best
        ? {
            kind: best.kind,
            option: best.option,
            cue: best.cue,
            reason: best.reason || null,
            quality: round2(best.hit.quality),
            matchQuality: matchQualityOf(best.hit),
            ...(best.hit.from ? { fuzzy: Boolean(best.hit.fuzzy), matchedText: best.matchedText } : {}),
          }
        : null,
      matchedTags: tagHits,
      snippet: best ? snippetAround(text, [...surfaceForms(best.option), ...(best.matchedText ? [best.matchedText] : [])]) : null,
      reviewDue: Boolean(reviewDue),
      explanation: explain(verdict, d, best, reviewDue),
    });
  }

  findings.sort((a, b) => VERDICT_ORDER[a.verdict] - VERDICT_ORDER[b.verdict] || b.score - a.score);
  const limited = opts.limit ? findings.slice(0, opts.limit) : findings;
  return {
    findings: limited,
    counts: countVerdicts(findings),
    checkedDecisions: index.docs.length,
  };
}

export function countVerdicts(findings) {
  const counts = { conflict: 0, possible: 0, aligned: 0, related: 0 };
  for (const f of findings) counts[f.verdict] += 1;
  return counts;
}

function quote(s) {
  return s ? `“${String(s).trim().replace(/[.\s]+$/, '')}”` : '';
}

export function explain(verdict, d, signal, reviewDue) {
  const id = d.id;
  let msg;
  if (!signal) {
    msg = `Touches the same topic as ${id} (${d.title}). Worth a read before you commit to an approach.`;
  } else {
    switch (signal.kind) {
      case 'adopts-rejected':
        msg = `Looks like it adopts ${signal.option}${signal.cue ? ` (“${signal.cue}”)` : ''}, which ${id} rejected${signal.reason ? `: ${quote(signal.reason)}` : '.'}`;
        break;
      case 'mentions-rejected':
        msg = `Mentions ${signal.option}, an option ${id} rejected${signal.reason ? ` (${quote(signal.reason)})` : ''}. Check whether this reopens that decision.`;
        break;
      case 'removes-chosen':
        msg = `Moves away from ${signal.option}${signal.cue ? ` (“${signal.cue}”)` : ''}, which ${id} chose${d.rationale ? ` because ${quote(d.rationale)}` : '.'}`;
        break;
      case 'implements-chosen':
        msg = `Follows ${id}: uses ${signal.option}, the option the team chose.`;
        break;
      case 'mentions-chosen':
        msg = `Builds on ${id} (${signal.option}).`;
        break;
      case 'avoids-rejected':
        msg = `Consistent with ${id}: steers clear of ${signal.option}.`;
        break;
      default:
        msg = `Related to ${id}.`;
    }
  }
  // "Firebsae" read as Firebase Auth: say so, so nobody wonders why their word matched
  if (signal && signal.matchedText && (signal.fuzzy || signal.hit?.fuzzy)) msg = `Reading “${signal.matchedText}” as ${signal.option}. ${msg}`;
  if (verdict === 'possible' && d.status === 'proposed') msg += ' (That decision is still only proposed.)';
  if (reviewDue && (verdict === 'conflict' || verdict === 'possible'))
    msg += ` ${id} is past its review date, so this may be the moment to revisit it rather than work around it.`;
  return msg;
}
