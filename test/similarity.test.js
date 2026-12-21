import { describe, expect, it } from 'vitest';
import {
  bigramKeys,
  bm25Similarity,
  bm25Stats,
  extractDistinctiveBigrams,
  extractDistinctiveTerms,
  scoreBM25,
  terms,
} from '../src/engine/similarity.js';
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
    expect(bigramKeys('currency conversion for invoices').has('currency conversion')).toBe(true);
  });
});

describe('BM25', () => {
  const docs = [terms('currency conversion service for invoices'), terms('currency display bug on the invoice page'), terms('driver onboarding funnel analytics')];
  const stats = bm25Stats(docs);

  it('ranks the document that shares the rare terms first', () => {
    const q = terms('currency conversion rates');
    const scores = docs.map((d) => scoreBM25(q, d, stats));
    expect(scores[0]).toBeGreaterThan(scores[1]);
    expect(scores[2]).toBe(0);
  });

  it('normalises long documents', () => {
    const q = terms('currency conversion');
    const short = terms('currency conversion service');
    const long = terms(`currency conversion service ${'shipment routing warehouse capacity planning '.repeat(20)}`);
    const s = bm25Stats([short, long]);
    expect(bm25Similarity(q, short, s)).toBeGreaterThan(bm25Similarity(q, long, s));
    expect(bm25Similarity(q, q, bm25Stats([q]))).toBeCloseTo(1, 5);
  });

  it('BM25 relevance does not grow with every extra word a long page uses', () => {
    const decisions = SAMPLE_DECISIONS.map(({ supersededByIndex, ...d }, i) => ({ ...d, id: `DEC-${i + 1}` }));
    const index = buildIndex(decisions);
    const page = `Partner API notes. ${'We reviewed partner onboarding, cacheable endpoints, versioned specs, SDK generation and public partner API rate limits. '.repeat(6)}`;
    const rel = (relevance) => checkText(page, index, { relevance }).findings.find((f) => f.decisionId === 'DEC-5')?.relevance ?? 0;
    expect(rel('bm25')).toBeLessThanOrEqual(rel('tfidf'));
  });
});
