// Fixed before?: signatures, revert detection and Gate 1 (bug pairs).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { LIKELY, rankPastBugs, scorePastBug } from '../src/engine/bugMatch.js';
import { classifyPullRequest, fixOutcome, lastReopen, regressionLinks } from '../src/engine/reverts.js';
import { extractSignatures, jqlPhrase, jqlTerm, sanitizeForJql, signatureOverlap } from '../src/engine/signatures.js';
import { pastFixQueries } from '../src/services/pastFixes.js';

const { pairs } = JSON.parse(readFileSync(new URL('./fixtures/bug-pairs.json', import.meta.url), 'utf8'));
const NOW = Date.parse('2026-12-01');

describe('error signatures', () => {
  it('pulls exception names, codes, HTTP statuses and frames out of a report', () => {
    const s = extractSignatures(
      'Login fails with TokenExpiredError (ERR_SESSION_401). Gateway returns HTTP 503, ECONNRESET in logs.\n  at AuthService.refreshToken (auth.ts:88)'
    );
    expect(s.exceptions).toEqual(['TokenExpiredError']);
    expect(s.codes).toEqual(expect.arrayContaining(['ECONNRESET', 'ERR_SESSION_401']));
    expect(s.http).toEqual(['HTTP 503']);
    expect(s.frames).toEqual(expect.arrayContaining(['auth.ts', 'AuthService.refreshToken']));
  });

  it('ignores names that say nothing about which bug it is', () => {
    expect(extractSignatures('Error: something went wrong, TypeError thrown').exceptions).toEqual([]);
  });

  it('counts a shared 500 for little and a shared exception for a lot', () => {
    const a = extractSignatures('NullPointerException at checkout, HTTP 500');
    expect(signatureOverlap(a, extractSignatures('HTTP 500 on checkout')).strong).toBe(false);
    expect(signatureOverlap(a, extractSignatures('NullPointerException again')).strong).toBe(true);
  });

  it('makes terms safe for JQL', () => {
    expect(sanitizeForJql('auth.ts:88 "quoted" (x) AND y*')).toBe('auth.ts 88 quoted x y');
    expect(jqlPhrase('token refresh')).toBe('text ~ "\\"token refresh\\""');
    expect(jqlTerm('mixpanel')).toBe('text ~ "mixpanel"');
  });
});

describe('did the fix hold?', () => {
  it('reads revert pull requests', () => {
    expect(classifyPullRequest({ title: 'Revert "Fix token refresh race"' }, ['Fix token refresh race'])).toBe('reverted');
    expect(classifyPullRequest({ title: 'Revert "Something else"' }, ['Fix token refresh race'])).toBe('possible_revert');
    expect(classifyPullRequest({ title: 'Roll back session change' })).toBe('possible_revert');
    expect(classifyPullRequest({ title: 'Fix token refresh race' })).toBeNull();
  });

  it('recognises the titles Bitbucket and GitHub really write', () => {
    const fix = 'PLAT-33513 Refresh expired card tokens before charging';
    expect(classifyPullRequest({ title: `Revert "${fix} (pull request #4)"`, status: 'MERGED' }, [fix])).toBe('reverted');
    expect(classifyPullRequest({ title: `Revert "${fix} (#4)"`, status: 'MERGED' }, [`${fix} (#4)`])).toBe('reverted');
    expect(classifyPullRequest({ title: 'Revert "Something else (pull request #4)"', status: 'MERGED' }, [fix])).toBe('possible_revert');
  });

  it('does not say a fix was reverted before the revert is merged', () => {
    const fix = { title: 'Fix token refresh race', status: 'MERGED' };
    const revert = (status) => fixOutcome({ prs: [fix, { title: 'Revert "Fix token refresh race"', status }] }).state;
    expect(revert('MERGED')).toBe('reverted');
    expect(revert('OPEN')).toBe('possible_revert');
    expect(revert('DECLINED')).toBe('no_revert_detected');
    expect(revert(undefined)).toBe('reverted'); // a tool that does not report a status
  });

  it('finds a reopening in the status history', () => {
    const transitions = [
      { at: '2026-05-01', from: 'To Do', to: 'Done', fromId: '1', toId: '3' },
      { at: '2026-06-10', from: 'Done', to: 'Reopened', fromId: '3', toId: '4' },
    ];
    expect(lastReopen(transitions, { 1: 'new', 3: 'done', 4: 'new' })).toMatchObject({ at: '2026-06-10', to: 'Reopened' });
    expect(lastReopen(transitions.slice(0, 1), {})).toBeNull();
  });

  it('finds regression links', () => {
    expect(regressionLinks([{ label: 'is caused by', key: 'BUG-9' }, { label: 'relates to', key: 'BUG-2' }])).toEqual([{ key: 'BUG-9', label: 'is caused by' }]);
  });

  it('says "No revert detected", never that the fix held', () => {
    const o = fixOutcome({ prs: [{ title: 'Fix token refresh race' }] });
    expect(o).toMatchObject({ state: 'no_revert_detected', label: 'No revert detected' });
    const r = fixOutcome({ prs: [{ title: 'Fix token refresh race' }, { title: 'Revert "Fix token refresh race"', url: 'https://git/pr/9' }] });
    expect(r.state).toBe('reverted');
    expect(r.revertPrs[0].url).toBe('https://git/pr/9');
  });
});

describe('Gate 1: same bug or not', () => {
  it.each([[0, 'fixed today'], [1, 'fixed 1 day ago'], [3, 'fixed 3 days ago']])('says when a fix from %i days ago landed', (days, text) => {
    const bug = { summary: 'Checkout crashes with CardTokenExpiredError' };
    const { reasons } = scorePastBug(bug, { ...bug, resolved: new Date(NOW - days * 86400e3).toISOString() }, { now: NOW });
    expect(reasons).toContain(text);
  });

  const scored = pairs.map((p) => ({ ...p, r: scorePastBug(p.current, p.candidate, { now: NOW }) }));

  it('never calls a hard negative likely the same bug', () => {
    const falseLikely = scored.filter((p) => !p.same && p.r.likely);
    expect(falseLikely.map((p) => p.id)).toEqual([]);
  });

  it('calls at least 18 of the 20 true pairs likely, and every one at least similar', () => {
    const pos = scored.filter((p) => p.same);
    expect(pos).toHaveLength(20);
    expect(pos.filter((p) => p.r.likely).length).toBeGreaterThanOrEqual(18);
    expect(pos.every((p) => p.r.similar)).toBe(true);
  });

  it('explains a match', () => {
    const r = scored.find((p) => p.id === 1).r;
    expect(r.reasons[0]).toMatch(/same error: tokenexpirederror/);
    expect(r.score).toBeGreaterThanOrEqual(LIKELY);
  });

  it('ranks the likely match first and drops weak ones', () => {
    const current = pairs[0].current;
    const ranked = rankPastBugs(current, [pairs[21].candidate, pairs[0].candidate, { key: 'X-1', summary: 'Unrelated typo in footer', description: '' }], { now: NOW });
    expect(ranked[0].key).toBe(pairs[0].candidate.key);
    expect(ranked.map((r) => r.key)).not.toContain('X-1');
  });
});

describe('past-fix queries', () => {
  it('writes a precise and a broad JQL search, and one for open duplicates', () => {
    const q = pastFixQueries(
      { key: 'BUG-7', issueType: 'Bug', summary: 'Session expires early in driver app', description: 'TokenExpiredError thrown in refreshToken' },
      { bugTypes: ['Bug', 'Defect'], lookbackDays: 365 }
    );
    expect(q.a).toMatch(/^issuetype in \("Bug", "Defect"\) AND statusCategory = Done AND key != "BUG-7" AND \(text ~ "\\"TokenExpiredError\\""/);
    expect(q.b).toMatch(/resolved >= -365d/);
    expect(q.c).toMatch(/statusCategory != Done/);
  });
});
