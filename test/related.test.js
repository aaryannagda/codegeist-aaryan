// Related work: Gate 2 (overlap pairs) and the searches it writes.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RELATED, overlapBetween, rankRelated, relatedSearchTerms } from '../src/engine/overlap.js';
import { pairKeys } from '../src/engine/similarity.js';
import { relatedQueries } from '../src/services/relatedWork.js';

const { pairs } = JSON.parse(readFileSync(new URL('./fixtures/overlap-pairs.json', import.meta.url), 'utf8'));
const pool = pairs.map((p) => p.b);

describe('Gate 2: same work or a near miss', () => {
  it('never calls a near miss related', () => {
    const wrong = pairs.filter((p) => !p.related && overlapBetween(p.a, p.b).related);
    expect(wrong.map((p) => p.id)).toEqual([]);
  });

  it('finds every piece of duplicated work, with nothing wrong in the top 3', () => {
    let found = 0;
    let wrong = 0;
    for (const p of pairs.filter((x) => x.related)) {
      const top = rankRelated(p.a, pool);
      if (top.some((t) => t.key === p.b.key)) found++;
      wrong += top.filter((t) => t.key !== p.b.key).length;
    }
    expect(found).toBe(20);
    expect(wrong).toBe(0);
  });

  it('needs a shared word pair, not just similar words', () => {
    const o = overlapBetween({ title: 'Build currency conversion service for invoices' }, { title: 'Fix currency display bug on invoice PDF' });
    expect(o.sharedPairs).toEqual([]);
    expect(o.related).toBe(false);
    expect(RELATED).toBeGreaterThan(0.4);
  });

  it('reads word pairs in any order, skipping stopwords', () => {
    const a = pairKeys('Bulk shipment CSV import');
    const b = pairKeys('Import shipments in bulk from CSV files');
    expect([...a.keys()].some((k) => b.has(k))).toBe(true);
  });

  it('honours "Not related"', () => {
    const p = pairs[0];
    expect(rankRelated(p.a, pool, { dismissed: new Set([p.b.key]) }).map((t) => t.key)).not.toContain(p.b.key);
  });
});

describe('related-work searches', () => {
  const item = { kind: 'issue', key: 'PAY-7', projectKey: 'PAY', title: 'Build currency conversion service for invoices', text: 'Convert invoice totals between currencies.' };

  it('looks for open work in other projects, recently updated', () => {
    const { jira } = relatedQueries(item, { lookbackDays: 60 });
    expect(jira).toMatch(/^project != "PAY" AND key != "PAY-7" AND statusCategory != Done AND updated >= -60d AND \(/);
    expect(jira).toMatch(/\(text ~ "currency" AND text ~ "conversion"\)/);
  });

  it('leaves out the page’s own space and excluded spaces, never assuming a project key is a space key', () => {
    const page = { kind: 'page', pageId: '77', spaceId: '9001', title: 'RFC: currency conversion service', text: 'Convert invoice totals.' };
    const { confluence } = relatedQueries(page, { excludedSpaces: ['ARCHIVE'] });
    expect(confluence).toMatch(/id != 77 AND space\.id != 9001 AND space not in \("ARCHIVE"\)/);
    expect(relatedQueries(item, {}).confluence).not.toMatch(/space/);
  });

  it('explains a match in words people use, not word stems', () => {
    const o = overlapBetween({ title: 'Mobile app authentication for shoppers' }, { title: 'Mobile authentication for repeat shoppers' });
    expect(o.reasons.at(-1)).toBe('shared words: mobile, authentication, shoppers');
  });

  it('searches with the most distinctive pairs first', () => {
    expect(relatedSearchTerms(item).pairs[0]).toBe('currency conversion');
  });
});
