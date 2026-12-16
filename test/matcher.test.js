import { describe, expect, it } from 'vitest';
import { buildIndex, checkText, detectIntent } from '../src/engine/matcher.js';
import { tokenize } from '../src/engine/text.js';
import { SAMPLE_DECISIONS } from '../src/engine/samples.js';

const decisions = SAMPLE_DECISIONS.map((d, i) => ({ ...d, id: `DEC-${i + 1}` }));
const index = buildIndex(decisions);
const NOW = new Date('2026-12-05');

function top(text, opts = {}) {
  return checkText(text, index, { now: NOW, ...opts }).findings[0];
}
function verdictFor(text, id, opts = {}) {
  return checkText(text, index, { now: NOW, ...opts }).findings.find((f) => f.decisionId === id)?.verdict;
}

function intentOf(text, word) {
  const tokens = tokenize(text);
  const i = tokens.indexOf(word);
  return detectIntent(tokens, i, i).intent;
}

describe('intent detection', () => {
  it.each([
    ['migrate login to firebase', 'firebase', 'adopt'],
    ['we should not use firebase here', 'firebase', 'avoid'],
    ['use keycloak instead of firebase', 'firebase', 'avoid'],
    ['use firebase instead', 'firebase', 'adopt'],
    ['remove kafka from the checkout path', 'kafka', 'remove'],
    ['move away from kafka', 'kafka', 'remove'],
    ['migrate off kafka next quarter', 'kafka', 'remove'],
    ['replace keycloak with okta', 'keycloak', 'remove'],
    ['replace keycloak with okta', 'okta', 'adopt'],
    ['swap unleash for launchdarkly before the launch', 'launchdarkly', 'adopt'],
    ['trade the custom flags for launchdarkly', 'launchdarkly', 'adopt'],
    ['budget for launchdarkly next year', 'launchdarkly', 'mention'],
    ['we no longer use keycloak', 'keycloak', 'avoid'],
    ['prefer keycloak over firebase', 'firebase', 'avoid'],
    ['expose tracking over graphql', 'graphql', 'adopt'],
    ['benchmark kafka vs rabbitmq', 'rabbitmq', 'mention'],
    ['the firebase console is slow. we use keycloak', 'firebase', 'mention'],
  ])('%s -> %s is %s', (text, word, expected) => {
    expect(intentOf(text, word)).toBe(expected);
  });
});

describe('checkText against the sample ledger', () => {
  it('flags adopting a rejected option as a conflict', () => {
    const f = top('Migrate customer login to Firebase Auth so mobile can ship social login faster');
    expect(f.decisionId).toBe('DEC-1');
    expect(f.verdict).toBe('conflict');
    expect(f.signal.kind).toBe('adopts-rejected');
    expect(f.signal.option).toBe('Firebase Auth');
    expect(f.explanation).toMatch(/rejected/);
    expect(f.snippet).toMatch(/Firebase Auth/);
  });

  it('flags evaluating a rejected database', () => {
    expect(verdictFor('Spike: evaluate MongoDB for the new returns service', 'DEC-2')).toBe('conflict');
  });

  it('flags swapping the chosen option for a rejected one', () => {
    expect(verdictFor('Swap Unleash for LaunchDarkly before the spring launch', 'DEC-7')).toBe('conflict');
  });

  it('flags removing the chosen option', () => {
    const f = top('Remove Kafka from the checkout path and call inventory over HTTP to cut latency');
    expect(f.decisionId).toBe('DEC-3');
    expect(f.verdict).toBe('conflict');
    expect(f.signal.kind).toBe('removes-chosen');
  });

  it('understands aliases (postgres -> PostgreSQL, k8s etc.)', () => {
    const f = checkText('Tune the Postgres connection pool for billing', index, { now: NOW }).findings.find((x) => x.decisionId === 'DEC-2');
    expect(f.verdict).toBe('aligned');
  });

  it('treats following the decision as aligned, not a conflict', () => {
    const res = checkText('Set up Keycloak realm for the partner portal so partners use SSO', index, { now: NOW });
    expect(res.counts.conflict).toBe(0);
    expect(res.findings[0].decisionId).toBe('DEC-1');
    expect(res.findings[0].verdict).toBe('aligned');
  });

  it('does not flag text that rejects the rejected option', () => {
    expect(verdictFor('Use Keycloak instead of Firebase Auth for the partner portal login', 'DEC-1')).toBe('aligned');
  });

  it('marks overdue decisions as due for review', () => {
    const f = top('Expose shipment tracking to partners over GraphQL');
    expect(f.decisionId).toBe('DEC-5');
    expect(f.verdict).toBe('conflict');
    expect(f.reviewDue).toBe(true);
    expect(f.explanation).toMatch(/review date/);
  });

  it('ignores superseded decisions', () => {
    const ids = checkText('Store catalogue SKUs in MySQL', index, { now: NOW }).findings.map((f) => f.decisionId);
    expect(ids).not.toContain('DEC-8');
  });

  it('downgrades conflicts with proposed decisions to possible', () => {
    expect(verdictFor('Roll out Datadog APM for tracing across services', 'DEC-9')).toBe('possible');
  });

  it('keeps unrelated Firebase usage below a conflict', () => {
    const v = verdictFor('Use Firebase Cloud Messaging for driver push notifications', 'DEC-1');
    expect(v).not.toBe('conflict');
  });

  it('treats "set up X" as following the decision', () => {
    const f = checkText('Set up Keycloak realm for the partner portal', index, { now: NOW }).findings.find((x) => x.decisionId === 'DEC-1');
    expect(f.signal.kind).toBe('implements-chosen');
  });

  it('asks rather than accuses when the rest of the text is off-topic', () => {
    expect(verdictFor('Add GraphQL playground link to internal docs', 'DEC-5')).toBe('possible');
  });

  it('does not accuse when the option only qualifies another noun', () => {
    expect(verdictFor('Remove Kafka consumer group for the retired analytics topic', 'DEC-3')).not.toBe('conflict');
  });

  it('does not read a common word as a vendor product', () => {
    // Atlassian's own "Explore Confluence Features" page: "analytics" alone is not Google Analytics
    expect(verdictFor('Space analytics. Track user activity, product usage, and security. Watch how to use analytics and insights', 'DEC-4')).not.toBe('conflict');
    expect(verdictFor('Add Google Analytics to the driver app', 'DEC-4')).toBe('conflict');
  });

  it('still matches a vendor product by its product name alone', () => {
    const own = buildIndex([
      { id: 'DEC-1', title: 'BullMQ for background jobs', chosen: 'BullMQ', rejected: [{ option: 'Amazon SQS', reason: 'Must run on-prem' }], tags: ['jobs'], status: 'active' },
    ]);
    const f = checkText('Move order export jobs to SQS', own, { now: NOW }).findings.find((x) => x.decisionId === 'DEC-1');
    expect(f?.verdict).toBe('conflict');
  });

  it('returns nothing for unrelated work', () => {
    expect(checkText('Fix typo in the README', index, { now: NOW }).findings).toHaveLength(0);
  });

  it('excludes decisions on request (e.g. the page they came from)', () => {
    const res = checkText('Migrate login to Firebase Auth', index, { excludeDecisionIds: ['DEC-1'], now: NOW });
    expect(res.findings.find((f) => f.decisionId === 'DEC-1')).toBeUndefined();
  });

  it('uses labels/components to boost relevance', () => {
    const plain = checkText('Add Mixpanel to the onboarding funnel', index, { now: NOW }).findings.find((f) => f.decisionId === 'DEC-4');
    const tagged = checkText('Add Mixpanel to the onboarding funnel', index, { now: NOW, tags: ['mobile', 'analytics'] }).findings.find((f) => f.decisionId === 'DEC-4');
    expect(tagged.score).toBeGreaterThanOrEqual(plain.score);
    expect(tagged.verdict).toBe('conflict');
  });

  it('respects sensitivity', () => {
    const text = 'Compare Keycloak and Firebase Auth pricing';
    const eager = verdictFor(text, 'DEC-1', { sensitivity: 'eager' });
    const strict = verdictFor(text, 'DEC-1', { sensitivity: 'strict' });
    expect(['conflict', 'possible']).toContain(eager);
    expect(strict).not.toBe('conflict');
  });
});
