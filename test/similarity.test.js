import { describe, expect, it } from 'vitest';
import { extractDistinctiveBigrams, extractDistinctiveTerms, terms } from '../src/engine/similarity.js';
import { buildIndex, checkText } from '../src/engine/matcher.js';
import { SAMPLE_DECISIONS } from '../src/engine/samples.js';

describe('terms and phrases', () => {
  it('drops generic software words', () => {
    expect(terms('Fix the bug in the checkout service API')).toEqual(['checkout']);
  });

  it('ranks identifiers and error codes first', () => {
    const top = extractDistinctiveTerms('Login fails with TokenExpiredError ERR_SESSION_401 after the token refresh').map((t) => t.word);
    expect(top.slice(0, 2)).toEqual(expect.arrayContaining(['err_session_401', 'tokenexpirederror']));
    expect(top).not.toContain('fails');
  });

  it('finds distinctive two-word phrases within a clause', () => {
    const phrases = extractDistinctiveBigrams('Build a currency conversion service. Conversion rates come from the ECB.').map((b) => b.phrase);
    expect(phrases).toContain('currency conversion');
    expect(phrases).not.toContain('conversion conversion');
  });
});

describe('topic relevance', () => {
  it('BM25 relevance does not grow with every extra word a long page uses', () => {
    const decisions = SAMPLE_DECISIONS.map(({ supersededByIndex, ...d }, i) => ({ ...d, id: `DEC-${i + 1}` }));
    const index = buildIndex(decisions);
    const page = `Partner API notes. ${'We reviewed partner onboarding, cacheable endpoints, versioned specs, SDK generation and public partner API rate limits. '.repeat(6)}`;
    const rel = (relevance) => checkText(page, index, { relevance }).findings.find((f) => f.decisionId === 'DEC-5')?.relevance ?? 0;
    expect(rel('bm25')).toBeLessThanOrEqual(rel('tfidf'));
  });
});
