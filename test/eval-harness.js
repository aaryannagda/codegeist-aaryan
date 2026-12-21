// Scores the matcher against the labelled cases in test/fixtures/golden-eval.json.
// Shared by test/eval.test.js (the gate) and scripts/eval.mjs (`npm run eval`, the report).

import { readFileSync } from 'node:fs';
import { buildIndex, checkText } from '../src/engine/matcher.js';
import { SAMPLE_DECISIONS } from '../src/engine/samples.js';

export const GOLDEN = JSON.parse(readFileSync(new URL('./fixtures/golden-eval.json', import.meta.url), 'utf8'));
export const MODES = ['strict', 'balanced', 'eager'];
const NOW = new Date('2026-12-05');

const FLAGGED = new Set(['conflict', 'possible']);
const GOLD_FLAG = new Set(['conflict', 'possible', 'flag']);

export function sampleLedger() {
  return SAMPLE_DECISIONS.map(({ supersededByIndex, ...d }, i) => ({ ...d, id: `DEC-${i + 1}` }));
}

/** Does a predicted verdict satisfy a gold label? */
export function satisfies(gold, predicted) {
  switch (gold) {
    case 'conflict':
      return predicted === 'conflict';
    case 'possible':
      return predicted === 'possible';
    case 'flag':
      return FLAGGED.has(predicted);
    case 'aligned':
      return predicted === 'aligned';
    case 'none':
      return !FLAGGED.has(predicted);
    default: // notConflict, and every decision a case does not list
      return predicted !== 'conflict';
  }
}

const ratio = (num, den) => (den ? num / den : 1);

/**
 * @param {'strict'|'balanced'|'eager'} sensitivity
 * @param {Array<object>} [decisions]
 */
export function evaluate(sensitivity = 'balanced', decisions = sampleLedger(), relevance = 'bm25') {
  const index = buildIndex(decisions);
  const ids = decisions.map((d) => d.id);
  const c = { conflictTp: 0, conflictFp: 0, conflictFn: 0, flagTp: 0, flagFp: 0, flagFn: 0, alignedHit: 0, alignedTotal: 0 };
  const failures = [];
  let casesPassed = 0;
  for (const kase of GOLDEN.cases) {
    const res = checkText(kase.text, index, { now: NOW, sensitivity, relevance });
    const verdictOf = (id) => res.findings.find((f) => f.decisionId === id)?.verdict || 'none';
    let ok = true;
    for (const id of ids) {
      const gold = kase.expect[id] || 'unlisted';
      const predicted = verdictOf(id);
      if (predicted === 'conflict') (gold === 'conflict' || gold === 'flag' ? c.conflictTp++ : c.conflictFp++);
      else if (gold === 'conflict') c.conflictFn++;
      if (FLAGGED.has(predicted)) {
        if (GOLD_FLAG.has(gold)) c.flagTp++;
        else if (gold !== 'notConflict') c.flagFp++;
      } else if (GOLD_FLAG.has(gold)) c.flagFn++;
      if (gold === 'aligned') {
        c.alignedTotal++;
        if (predicted === 'aligned') c.alignedHit++;
      }
      if (!satisfies(gold, predicted)) {
        ok = false;
        failures.push({ id: kase.id, group: kase.group, decision: id, gold, predicted, text: kase.text });
      }
    }
    if (ok) casesPassed++;
  }
  const precision = ratio(c.conflictTp, c.conflictTp + c.conflictFp);
  const recall = ratio(c.conflictTp, c.conflictTp + c.conflictFn);
  const flagPrecision = ratio(c.flagTp, c.flagTp + c.flagFp);
  const flagRecall = ratio(c.flagTp, c.flagTp + c.flagFn);
  const f1 = (p, r) => (p + r ? (2 * p * r) / (p + r) : 0);
  return {
    sensitivity,
    relevance,
    cases: GOLDEN.cases.length,
    casesPassed,
    conflict: { precision, recall, f1: f1(precision, recall), tp: c.conflictTp, fp: c.conflictFp, fn: c.conflictFn },
    flag: { precision: flagPrecision, recall: flagRecall, f1: f1(flagPrecision, flagRecall), tp: c.flagTp, fp: c.flagFp, fn: c.flagFn },
    aligned: { accuracy: ratio(c.alignedHit, c.alignedTotal), hit: c.alignedHit, total: c.alignedTotal },
    failures,
  };
}
