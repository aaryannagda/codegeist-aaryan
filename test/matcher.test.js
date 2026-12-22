import { describe, expect, it } from 'vitest';
import { buildIndex, checkText, detectIntent } from '../src/engine/matcher.js';
import { normalize, tokenize } from '../src/engine/text.js';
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

describe('split words and misspellings', () => {
  it.each([
    ['Migrate customer login to Fire base auth', 'DEC-1'],
    ['We want to add Mix panel to the driver app', 'DEC-4'],
    ['Build the partner API in Graph-QL', 'DEC-5'],
    ['Use Launch-Darkly for feature flags', 'DEC-7'],
  ])('joins a split option name: %s', (text, id) => {
    // the same name written in two pieces still counts in full
    expect(verdictFor(text, id)).toBe('conflict');
  });

  it.each([
    ['Migrate customer login to Firebsae Auth', 'DEC-1', 'Firebsae'],
    ['Migrate customer login to Firbase Auth', 'DEC-1', 'Firbase'],
    ['We want to add Mixpannel to the driver app', 'DEC-4', 'Mixpannel'],
    ['Rebuild the customer app in Fluter', 'DEC-6', 'Fluter'],
    ['Move order events to Rabit MQ', 'DEC-3', 'Rabit MQ'],
    ['Build the partner API in GrapQL', 'DEC-5', 'GrapQL'],
    ['Use LaunchDarkley for feature flags', 'DEC-7', 'LaunchDarkley'],
    ['Store the new billing service data in MangoDB', 'DEC-2', 'MangoDB'],
  ])('asks, never accuses, on a misspelling: %s', (text, id, written) => {
    const f = checkText(text, index, { now: NOW }).findings.find((x) => x.decisionId === id);
    expect(f?.verdict).toBe('possible');
    expect(f.signal.fuzzy).toBe(true);
    expect(f.signal.matchedText).toBe(written);
    expect(f.explanation).toContain(`Reading “${written}” as`);
    expect(f.snippet).toContain(written);
  });

  it('reads a misspelled chosen option as following the decision', () => {
    expect(verdictFor('Use Keycloack for the admin portal', 'DEC-1')).toBe('aligned');
  });

  it.each([
    'Reduce clutter in the customer app',
    'Flatter navigation for the customer app',
    'We need to reach more drivers this quarter',
    'Mango smoothie promo banner for the customer app',
    'Kafkaesque approval process for refunds',
    'Improve the confg file loader',
    'Unleashed potential: quarterly planning notes',
  ])('leaves ordinary words alone: %s', (text) => {
    const flagged = checkText(text, index, { now: NOW }).findings.filter((f) => f.verdict === 'conflict' || f.verdict === 'possible' || f.signal?.fuzzy);
    expect(flagged).toHaveLength(0);
  });

  it('only repairs to option names of decisions still in force', () => {
    // a superseded decision's words are not a repair target
    const own = buildIndex([
      { id: 'DEC-1', title: 'Old choice', chosen: 'Couchbase', rejected: [], tags: [], status: 'superseded' },
    ]);
    const f = checkText('Move sessions to Couchbsae', own, { now: NOW }).findings;
    expect(f).toHaveLength(0);
  });
});

describe('punctuation-collapsed names', () => {
  it.each([
    ['Expose it over Graph-QL', 'graphql'],
    ['Store orders in Mongo-DB', 'mongodb'],
    ['Push updates over web-sockets', 'websocket'],
    ['Gate it behind Launch-Darkly', 'launchdarkly'],
    ['Run it on Node.js', 'nodejs'],
  ])('%s -> %s', (text, canonical) => {
    expect(normalize(text).split(' ')).toContain(canonical);
  });

  it('leaves unknown dotted and dashed words alone', () => {
    expect(normalize('Bump to v1.2.3 and keep the co-located cache')).toBe('bump to v1.2.3 and keep the co located cache');
  });

  it('says how each option name was found', () => {
    expect(top('Migrate customer login to Firebase Auth').signal.matchQuality).toBe('exact');
    expect(top('Add Mix panel to the onboarding funnel').signal.matchQuality).toBe('joined');
    expect(top('Add Mixpannel to the onboarding funnel').signal.matchQuality).toBe('fuzzy');
  });
});

describe('swaps, clauses and someone else’s choices', () => {
  it.each([
    ['Swap Unleash for LaunchDarkly', 'DEC-7', 'conflict'],
    ['Trade RabbitMQ for Kafka in the notifications service', 'DEC-3', 'aligned'],
    ['Ditch Snowplow for Mixpanel in the driver app', 'DEC-4', 'conflict'],
    ['Drop PostgreSQL in favour of MongoDB for the returns service', 'DEC-2', 'conflict'],
    ['Migrate the catalogue from MongoDB to PostgreSQL', 'DEC-2', 'aligned'],
    ['Migrate the billing service off PostgreSQL', 'DEC-2', 'conflict'],
    ["Don't remove Kafka, but add a RabbitMQ queue for emails", 'DEC-3', 'conflict'],
    ['Keycloak is being replaced by Auth0 for the partner portal', 'DEC-1', 'conflict'],
  ])('%s', (text, id, verdict) => {
    expect(verdictFor(text, id)).toBe(verdict);
  });

  it('does not accuse the team of what a partner or competitor did', () => {
    expect(verdictFor('A partner said they use GraphQL internally; no action for us', 'DEC-5')).not.toBe('conflict');
    expect(verdictFor('Our competitor moved their app to Flutter last year', 'DEC-6')).not.toBe('conflict');
  });

  it('never calls a bare mention a conflict, even in eager mode', () => {
    const f = checkText('Historical note: years ago the team looked at Flutter but decided against it.', index, { now: NOW, sensitivity: 'eager' }).findings;
    expect(f.find((x) => x.decisionId === 'DEC-6')?.verdict).not.toBe('conflict');
  });

  it('does not read an ordinary lowercase word as a misspelled option', () => {
    expect(verdictFor('Reduce clutter in the onboarding flow', 'DEC-6')).toBeUndefined();
    expect(verdictFor('Clutter in the onboarding flow is the top complaint', 'DEC-6')).toBeUndefined();
  });
});

describe('categories and alternatives', () => {
  it('asks about a category the decision rejected options from', () => {
    const f = top('Store returns as documents in a document database');
    expect(f).toMatchObject({ decisionId: 'DEC-2', verdict: 'possible' });
    expect(f.signal).toMatchObject({ kind: 'adopts-category', category: 'document database', matchQuality: 'category' });
    expect(f.explanation).toMatch(/rejected MongoDB and DynamoDB/);
  });

  it('asks about a product that competes with the decision', () => {
    const f = top('Evaluate Amplitude for driver funnels');
    expect(f).toMatchObject({ decisionId: 'DEC-4', verdict: 'possible' });
    expect(f.signal).toMatchObject({ kind: 'adopts-alternative', option: 'Amplitude', alternativeTo: 'Snowplow' });
    expect(verdictFor('Add Okta SSO for the admin console', 'DEC-1')).toBe('possible');
  });

  it('never makes a category match a conflict', () => {
    const f = checkText('Use Cassandra for the shipment ledger', index, { now: NOW, sensitivity: 'eager' }).findings.find((x) => x.decisionId === 'DEC-2');
    expect(f.verdict).toBe('possible');
  });

  it('leaves categories the chosen option belongs to alone', () => {
    expect(verdictFor('Use an identity provider for partner SSO', 'DEC-1')).not.toBe('possible');
    expect(verdictFor('Use Redis to cache partner API responses', 'DEC-2')).toBeUndefined();
  });

  it('needs a capital letter before an ordinary word counts as a product', () => {
    expect(verdictFor('We need to split the monolith and segment users by plan', 'DEC-4')).toBeUndefined();
  });
});

describe('decision scope', () => {
  const scoped = buildIndex([
    { id: 'DEC-1', title: 'Snowplow only in the mobile apps', chosen: 'Snowplow', rejected: [{ option: 'Mixpanel', reason: 'privacy' }], status: 'active', scope: { global: false, projectKeys: ['MOB'], components: [], labels: ['mobile'] } },
  ]);
  const check = (context) => checkText('Add Mixpanel to the onboarding funnel', scoped, { now: NOW, context }).findings.length;

  it('applies a scoped decision only to its projects and labels', () => {
    expect(check({ projectKey: 'MOB' })).toBe(1);
    expect(check({ projectKey: 'WEB', labels: ['mobile'] })).toBe(1);
    expect(check({ projectKey: 'WEB', labels: ['web'] })).toBe(0);
  });

  it('checks text with no context against every decision', () => {
    expect(check(undefined)).toBe(1);
  });
});

describe('forks are not the product they came from', () => {
  const ledger = (chosen, rejected) => buildIndex([{ id: 'DEC-1', title: `${chosen} for new work`, status: 'active', chosen, rejected: [{ option: rejected, reason: 'licence' }], tags: [] }]);
  it.each([
    ['OpenSearch', 'Elasticsearch'],
    ['MariaDB', 'MySQL'],
  ])('%s instead of %s', (chosen, rejected) => {
    const verdict = (text) => checkText(text, ledger(chosen, rejected), { now: NOW }).findings[0]?.verdict;
    expect(verdict(`Migrate the product catalogue to ${chosen}`)).toBe('aligned');
    expect(verdict(`Migrate the product catalogue to ${rejected}`)).toBe('conflict');
  });
});

describe('long pages', () => {
  it('checks a 200 KB page well inside a trigger’s time limit', () => {
    const page = 'The Checkout Team will review Kafka consumers and Warehouse capacity planning documents before migration. '.repeat(2000);
    const started = Date.now();
    checkText(page, index, { now: NOW });
    expect(Date.now() - started).toBeLessThan(2500);
  });
});

describe('review dates', () => {
  it('a review is late the day after its date, not on it', () => {
    const due = buildIndex([{ id: 'DEC-1', title: 'REST for partners', status: 'active', chosen: 'REST API', rejected: [{ option: 'GraphQL', reason: 'caching' }], tags: [], reviewBy: '2026-12-05' }]);
    const late = (now) => checkText('Expose tracking over GraphQL', due, { now: new Date(now) }).findings[0].reviewDue;
    expect(late('2026-12-05T18:00:00Z')).toBe(false);
    expect(late('2026-12-06T01:00:00Z')).toBe(true);
  });
});
