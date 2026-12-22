import { describe, expect, it } from 'vitest';
import { parseDecisionSentence, parseRejectedList, titleFor } from '../src/engine/parseDecision.js';
import { adfToText, extractDecisionItems, extractDecisionsFromPage, mapStatus } from '../src/engine/adf.js';
import { buildIndex, checkText } from '../src/engine/matcher.js';

// --- tiny ADF builders -------------------------------------------------------
const t = (text) => ({ type: 'text', text });
const p = (...c) => ({ type: 'paragraph', content: c.map((x) => (typeof x === 'string' ? t(x) : x)) });
const h = (level, text) => ({ type: 'heading', attrs: { level }, content: [t(text)] });
const ul = (...items) => ({ type: 'bulletList', content: items.map((i) => ({ type: 'listItem', content: [p(i)] })) });
const cell = (text, header = false) => ({ type: header ? 'tableHeader' : 'tableCell', content: [p(text)] });
const table = (...rows) => ({
  type: 'table',
  content: rows.map((r, i) => ({ type: 'tableRow', content: r.map((c) => cell(c, i === 0)) })),
});
const decision = (localId, text) => ({
  type: 'decisionList',
  content: [{ type: 'decisionItem', attrs: { localId, state: 'DECIDED' }, content: [t(text)] }],
});
const doc = (...content) => ({ type: 'doc', version: 1, content });

describe('parseDecisionSentence', () => {
  it('parses use X instead of Y because Z', () => {
    const r = parseDecisionSentence('We will use Keycloak for SSO instead of Firebase Auth because we need on-prem installs');
    expect(r.chosen).toBe('Keycloak');
    expect(r.rejected.map((x) => x.option)).toEqual(['Firebase Auth']);
    expect(r.rationale).toBe('we need on-prem installs');
  });

  it('parses drop X in favour of Y', () => {
    const r = parseDecisionSentence('Drop MongoDB in favour of PostgreSQL since we need transactions');
    expect(r.chosen).toBe('PostgreSQL');
    expect(r.rejected.map((x) => x.option)).toEqual(['MongoDB']);
  });

  it('parses lists of rejected options', () => {
    const r = parseDecisionSentence('Standardize on Kafka rather than RabbitMQ or direct HTTP calls');
    expect(r.chosen).toBe('Kafka');
    expect(r.rejected.map((x) => x.option)).toEqual(['RabbitMQ', 'direct HTTP calls']);
  });

  it('parses migrate from X to Y', () => {
    const r = parseDecisionSentence('Migrate from Jenkins to GitHub Actions');
    expect(r.chosen).toBe('GitHub Actions');
    expect(r.rejected.map((x) => x.option)).toEqual(['Jenkins']);
  });

  it('parses negative decisions', () => {
    const r = parseDecisionSentence("We won't use LaunchDarkly; flags must work offline");
    expect(r.rejected.map((x) => x.option)).toContain('LaunchDarkly');
  });

  it('builds a short title', () => {
    expect(titleFor(parseDecisionSentence('We will use Keycloak for single sign-on instead of Auth0'))).toBe('Use Keycloak for single sign-on instead of Auth0'.slice(0, 31));
  });
});

describe('parseRejectedList', () => {
  it('splits option: reason lines', () => {
    expect(parseRejectedList('Auth0: too expensive\nFirebase Auth - no on-prem')).toEqual([
      { option: 'Auth0', reason: 'too expensive' },
      { option: 'Firebase Auth', reason: 'no on-prem' },
    ]);
  });
});

describe('ADF readers', () => {
  it('flattens ADF to text', () => {
    expect(adfToText(doc(p('Hello ', 'world'), ul('a', 'b')))).toContain('Hello world');
  });

  it('finds decision items', () => {
    const items = extractDecisionItems(doc(p('Notes'), decision('d1', 'Use Kafka instead of RabbitMQ because we need replay')));
    expect(items).toEqual([{ localId: 'd1', state: 'DECIDED', text: 'Use Kafka instead of RabbitMQ because we need replay' }]);
  });

  it('extracts an ADR (MADR layout)', () => {
    const page = doc(
      h(2, 'Status'),
      p('Accepted'),
      h(2, 'Context'),
      p('Checkout needs transactions across orders and payments.'),
      h(2, 'Considered options'),
      ul('PostgreSQL - transactional, runs on-prem', 'MongoDB - flexible schema', 'DynamoDB - managed, AWS only'),
      h(2, 'Decision outcome'),
      p('Chosen option: "PostgreSQL", because it is the only option with multi-row transactions that also runs on-prem.')
    );
    const [d] = extractDecisionsFromPage(page, { title: 'ADR-012: Database for checkout', labels: ['adr'] });
    expect(d.kind).toBe('adr');
    expect(d.title).toBe('Database for checkout');
    expect(d.chosen).toBe('PostgreSQL');
    expect(d.rejected.map((r) => r.option)).toEqual(['MongoDB', 'DynamoDB']);
    expect(d.rejected[0].reason).toBe('flexible schema');
    expect(d.status).toBe('active');
  });

  it("extracts Atlassian's Decision template (property + options tables)", () => {
    const page = doc(
      table(['Status', 'DECIDED'], ['Impact', 'HIGH'], ['Outcome', 'We go with Unleash because flags must work on-prem']),
      h(2, 'Options considered'),
      table(['', 'Option 1: Unleash', 'Option 2: LaunchDarkly'], ['Description', 'Self-hosted', 'SaaS'])
    );
    const [d] = extractDecisionsFromPage(page, { title: 'Feature flag provider' });
    expect(d.chosen).toBe('Unleash');
    expect(d.rejected.map((r) => r.option)).toEqual(['LaunchDarkly']);
    expect(d.status).toBe('active');
  });

  it('reads superseded status', () => {
    const page = doc(h(2, 'Status'), p('Superseded by ADR-14'), h(2, 'Decision'), p('Use MongoDB for the catalogue instead of MySQL'));
    const [d] = extractDecisionsFromPage(page, { title: 'ADR-3 Catalogue store', labels: ['adr'] });
    expect(d.status).toBe('superseded');
    expect(d.supersededByRef).toBe('ADR-14');
  });

  it('extracts inline decisions from ordinary meeting notes', () => {
    const page = doc(h(1, 'Weekly sync'), p('Discussed flags.'), decision('x9', 'Use Kafka instead of RabbitMQ because analytics needs replay'));
    const out = extractDecisionsFromPage(page, { title: 'Weekly sync 2026-11-30' });
    expect(out).toHaveLength(1);
    expect(out[0].kind).toBe('item');
    expect(out[0].chosen).toBe('Kafka');
    expect(out[0].title).toBe('Use Kafka');
  });

  it('gives /decision items a short title', () => {
    const page = doc(decision('p1', 'Use Playwright instead of Cypress for end-to-end tests because we need WebKit coverage for Safari'));
    const [d] = extractDecisionsFromPage(page, { title: 'Frontend guild sync' });
    expect(d.title).toBe('Use Playwright for end-to-end tests');
    expect(d.rejected.map((r) => r.option)).toEqual(['Cypress']);
  });

  it('maps statuses', () => {
    expect(mapStatus('IN PROGRESS')).toBe('proposed');
    expect(mapStatus('Accepted')).toBe('active');
    expect(mapStatus('Deprecated')).toBe('deprecated');
  });
});

describe('also known as', () => {
  it('splits aliases from an option name', async () => {
    const { splitAka } = await import('../src/engine/parseDecision.js');
    expect(splitAka('Keycloak (aka Red Hat SSO, RH-SSO)')).toEqual({ name: 'Keycloak', aliases: ['Red Hat SSO', 'RH-SSO'] });
    expect(splitAka('Firebase Auth, also known as Google Identity Platform')).toEqual({ name: 'Firebase Auth', aliases: ['Google Identity Platform'] });
    expect(splitAka('PostgreSQL')).toEqual({ name: 'PostgreSQL', aliases: [] });
  });

  it('keeps aliases in rejected lists', () => {
    expect(parseRejectedList('Mixpanel (aka MP) - sends device IDs; Segment: another processor')).toEqual([
      { option: 'Mixpanel', reason: 'sends device IDs', aliases: ['MP'] },
      { option: 'Segment', reason: 'another processor' },
    ]);
  });

  it('matches a decision by an alias of its chosen option', async () => {
    const { normalizeDecisionInput } = await import('../src/services/decisions.js');
    const d = normalizeDecisionInput({ title: 'Keycloak for SSO and login', chosen: 'Keycloak (aka Identity Hub)', rejected: 'Auth0 - cost', tags: 'sso, login, identity' });
    expect(d.chosen).toBe('Keycloak');
    expect(d.chosenAliases).toEqual(['Identity Hub']);
    const index = buildIndex([{ ...d, id: 'DEC-1' }]);
    const f = checkText('Decommission the Identity Hub and move SSO login to Okta', index).findings[0];
    expect(f).toMatchObject({ verdict: 'conflict', signal: { kind: 'removes-chosen' } });
  });
});

describe('what is not a rejected option', () => {
  it('ignores how and how long after "over"', () => {
    expect(parseDecisionSentence('Use GraphQL over HTTP for the partner API').rejected).toEqual([]);
    expect(parseDecisionSentence('Use Kafka for events, rolled out over two weeks').rejected).toEqual([]);
    expect(parseDecisionSentence('Use Kafka over RabbitMQ for events').rejected.map((r) => r.option)).toEqual(['RabbitMQ']);
  });

  it('keeps a reason whole: one option per line, and semicolons inside a reason', () => {
    expect(parseRejectedList('Mixpanel - sends device IDs to a third party; failed two reviews\nSegment - one more processor')).toEqual([
      { option: 'Mixpanel', reason: 'sends device IDs to a third party; failed two reviews' },
      { option: 'Segment', reason: 'one more processor' },
    ]);
    expect(parseRejectedList('Mixpanel - sends device IDs to a third party; failed two reviews; Segment - one more processor').map((r) => r.option)).toEqual(['Mixpanel', 'Segment']);
    expect(parseRejectedList('Auth0; Okta; Cognito').map((r) => r.option)).toEqual(['Auth0', 'Okta', 'Cognito']);
    expect(parseRejectedList('Mongo - too slow (see INC-1)')).toEqual([{ option: 'Mongo', reason: 'too slow (see INC-1)' }]);
    expect(parseRejectedList('Mongo (because it lost writes)')).toEqual([{ option: 'Mongo', reason: 'it lost writes' }]);
  });

  it('does not read a page’s properties table as options', () => {
    const doc = { type: 'doc', content: [table(['Status', 'Decided'], ['Impact', 'High'], ['Driver', 'Priya'], ['Approver', 'Sam']), h(2, 'Decision'), p('Use Stripe because the team knows it.')] };
    expect(extractDecisionsFromPage(doc, { title: 'Payments', labels: ['decision'] })[0]).toMatchObject({ chosen: 'Stripe', rejected: [] });
  });

  it('tells "none of these" from "not decided yet"', () => {
    const page = (decision) => ({ type: 'doc', content: [h(2, 'Status'), p('Accepted'), h(2, 'Considered options'), ul('Mixpanel - device IDs', 'Segment - another processor'), h(2, 'Decision'), p(decision)] });
    const options = (decision) => extractDecisionsFromPage(page(decision), { title: 'Analytics' })[0].rejected.map((r) => r.option);
    expect(options('We will add no third-party analytics SDK.')).toEqual(['Mixpanel', 'Segment']);
    expect(options('To be decided at the next review.')).toEqual([]);
  });
});
