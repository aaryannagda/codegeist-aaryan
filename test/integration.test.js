// End-to-end test of the service layer with in-memory fakes for Forge storage and the
// Jira/Confluence REST APIs: load samples -> issue event -> comment -> acknowledge ->
// propose change -> accept -> ledger view, plus Rovo actions and Confluence ingestion.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map();
const comments = [];
const commentUpdates = [];
const issues = new Map();
const pages = new Map();

vi.mock('@forge/kvs', () => ({
  WhereConditions: { beginsWith: (value) => ({ condition: 'BEGINS_WITH', value }) },
  MetadataField: { CREATED_AT: 'CREATED_AT', UPDATED_AT: 'UPDATED_AT', EXPIRE_TIME: 'EXPIRE_TIME' },
  kvs: {
    get: async (k, opts) => {
      if (!store.has(k)) return undefined;
      return opts ? { key: k, value: structuredClone(store.get(k)) } : structuredClone(store.get(k));
    },
    set: async (k, v, opts) => {
      if (opts?.keyPolicy === 'FAIL_IF_EXISTS' && store.has(k)) throw new Error('KEY_ALREADY_EXISTS');
      store.set(k, structuredClone(v));
    },
    delete: async (k) => void store.delete(k),
    transact: () => {
      const ops = [];
      const tx = {
        set: (k, v) => (ops.push(['set', k, structuredClone(v)]), tx),
        delete: (k) => (ops.push(['delete', k]), tx),
        check: () => tx,
        execute: async () => {
          for (const [op, k, v] of ops) op === 'set' ? store.set(k, v) : store.delete(k);
        },
      };
      return tx;
    },
    query: () => {
      const q = { prefix: '', n: 10, start: 0 };
      const api = {
        where: (_f, c) => ((q.prefix = c.value), api),
        limit: (n) => ((q.n = n), api),
        cursor: (c) => ((q.start = Number(c)), api),
        getMany: async () => {
          const keys = [...store.keys()].filter((k) => k.startsWith(q.prefix)).sort();
          const slice = keys.slice(q.start, q.start + q.n);
          const next = q.start + q.n < keys.length ? String(q.start + q.n) : undefined;
          return { results: slice.map((key) => ({ key, value: structuredClone(store.get(key)) })), nextCursor: next };
        },
      };
      return api;
    },
  },
}));

function response(body, status = 200) {
  return { ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) };
}

function adfText(text) {
  return { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] };
}

let adminUser = true;

async function jira(path, opts = {}) {
  if (path.startsWith('/rest/api/3/serverInfo')) return response({ baseUrl: 'https://example.atlassian.net' });
  if (path.startsWith('/rest/api/3/mypermissions'))
    return response({ permissions: { ADMINISTER: { havePermission: adminUser }, ADMINISTER_PROJECTS: { havePermission: false } } });
  let m = /^\/rest\/api\/3\/issue\/([A-Z]+-\d+)\/comment\/(\d+)/.exec(path);
  if (m && opts.method === 'PUT') {
    commentUpdates.push({ key: m[1], id: m[2], body: JSON.parse(opts.body).body });
    return response({ id: m[2] });
  }
  m = /^\/rest\/api\/3\/issue\/([A-Z]+-\d+)\/comment/.exec(path);
  if (m) {
    comments.push({ key: m[1], body: JSON.parse(opts.body).body });
    return response({ id: String(comments.length) }, 201);
  }
  m = /^\/rest\/api\/3\/issue\/([A-Z]+-\d+)/.exec(path);
  if (m) return issues.has(m[1]) ? response(issues.get(m[1])) : response({}, 404);
  if (path.startsWith('/rest/api/3/search/jql')) return response({ issues: [...issues.values()] });
  return response({ error: 'unmocked ' + path }, 500);
}

let confluenceInstalled = true;

async function confluence(path) {
  if (path.startsWith('/wiki/api/v2/pages?')) return confluenceInstalled ? response({ results: [] }) : response({ message: 'Unauthorized' }, 401);
  let m = /^\/wiki\/api\/v2\/pages\/(\d+)/.exec(path);
  if (m) return pages.has(m[1]) ? response(pages.get(m[1])) : response({}, 404);
  if (path.startsWith('/wiki/rest/api/content/search')) return response({ results: [...pages.values()].map((p) => ({ id: p.id, title: p.title })) });
  return response({ error: 'unmocked ' + path }, 500);
}

vi.mock('@forge/api', () => {
  const requester = {
    requestJira: (path, opts) => jira(String(path), opts),
    requestConfluence: (path, opts) => confluence(String(path), opts),
    requestTeamworkGraph: async (query) => {
      if (query.includes('LinkedExternalPullRequests'))
        return response({ data: { jiraWorkItemLinkedExternalPullRequests: { edges: [{ node: { __typename: 'ExternalPullRequest', title: 'Add Firebase SDK', url: 'https://git.example/pr/7', status: 'OPEN' } }] } } });
      return response({ data: { owners: { edges: [{ node: { __typename: 'AtlassianUser', accountId: 'u1', name: 'Priya Shah' } }] }, contributors: { edges: [] } } });
    },
  };
  const route = (strings, ...values) => strings.reduce((acc, s, i) => acc + s + (i < values.length ? String(values[i]) : ''), '');
  return { default: { asApp: () => requester, asUser: () => requester }, route, getAppContext: () => ({ appAri: 'ari:cloud:ecosystem::app/abc-123' }) };
});

vi.mock('@forge/resolver', () => ({
  default: class {
    constructor() {
      this.defs = {};
    }
    define(name, fn) {
      this.defs[name] = fn;
    }
    getDefinitions() {
      return this.defs;
    }
  },
}));

const mod = await import('../src/index.js');
const { resetConfluenceProbe } = await import('../src/services/atlassian.js');
const storeMod = await import('../src/store/index.js');
const { resetPermissionCache } = await import('../src/services/permissions.js');
const resolvers = mod.handler;
const call = (name, payload = {}, context = {}) => resolvers[name]({ payload, context: { accountId: 'acc-1', cloudId: 'cloud-1', ...context } });

function addIssue(key, summary, description, extra = {}) {
  issues.set(key, {
    id: String(10000 + issues.size),
    key,
    fields: { summary, description: adfText(description), labels: extra.labels || [], components: [], issuetype: { name: 'Story' }, project: { key: key.split('-')[0] }, status: { name: 'To Do', statusCategory: { key: 'new' } } },
  });
}

beforeEach(() => {
  store.clear();
  comments.length = 0;
  commentUpdates.length = 0;
  issues.clear();
  pages.clear();
  confluenceInstalled = true;
  adminUser = true;
  resetConfluenceProbe();
  resetPermissionCache();
});

describe('Precedent service flow', () => {
  it('loads samples once and wires supersession', async () => {
    expect((await call('loadSamples')).created).toBe(9);
    expect((await call('loadSamples')).created).toBe(0);
    const ledger = await call('getLedger');
    expect(ledger.stats.total).toBe(9);
    expect(ledger.stats.superseded).toBe(1);
    expect(ledger.stats.reviewDue).toBe(1);
    expect(ledger.appId).toBe('abc-123');
    const old = ledger.decisions.find((d) => d.title.startsWith('Use MongoDB'));
    expect(old.supersededBy).toBeTruthy();
  });

  it('checks an issue on create, comments once, and shows it in the panel', async () => {
    await call('loadSamples');
    addIssue('LOG-1', 'Migrate customer login to Firebase Auth', 'Proposal: move the login flow to Firebase Auth.');
    await mod.onIssueEvent({ eventType: 'avi:jira:created:issue', issue: { key: 'LOG-1' } });
    expect(comments).toHaveLength(1);
    expect(JSON.stringify(comments[0].body)).toContain('may contradict');

    // a second event with unchanged text must not comment again
    await mod.onIssueEvent({ eventType: 'avi:jira:updated:issue', issue: { key: 'LOG-1' }, changelog: { items: [{ field: 'summary' }] } });
    expect(comments).toHaveLength(1);

    // created + updated events racing each other must still produce one comment
    addIssue('LOG-7', 'Rewrite the driver app in Flutter', 'Flutter would be faster.');
    await Promise.all([
      mod.onIssueEvent({ eventType: 'avi:jira:created:issue', issue: { key: 'LOG-7' } }),
      mod.onIssueEvent({ eventType: 'avi:jira:updated:issue', issue: { key: 'LOG-7' }, changelog: { items: [{ field: 'description' }] } }),
    ]);
    expect(comments.filter((c) => c.key === 'LOG-7')).toHaveLength(1);

    // irrelevant field changes are ignored
    await mod.onIssueEvent({ eventType: 'avi:jira:updated:issue', issue: { key: 'LOG-1' }, changelog: { items: [{ field: 'assignee' }] } });

    const view = await call('getIssueView', {}, { extension: { issue: { key: 'LOG-1' } } });
    const f = view.check.findings[0];
    expect(f.verdict).toBe('conflict');
    expect(f.decision.chosen).toBe('Keycloak');
    expect(view.prs.items[0].title).toBe('Add Firebase SDK');

    const status = await mod.issueContextStatus({ extension: { issue: { key: 'LOG-1' } } });
    expect(status.status.value.label).toBe('1 conflict');
  });

  it('acknowledges, proposes a change and accepts it', async () => {
    await call('loadSamples');
    addIssue('LOG-2', 'Spike: evaluate MongoDB for the returns service', 'Document store might be simpler.');
    const view = await call('getIssueView', {}, { extension: { issue: { key: 'LOG-2' } } });
    const decisionId = view.check.findings[0].decisionId;

    await call('acknowledgeFinding', { kind: 'issue', id: 'LOG-2', decisionId, note: 'Spike only' });
    expect((await mod.issueContextStatus({ extension: { issue: { key: 'LOG-2' } } })).status.value.label).toBe('Exception noted');
    await call('unacknowledgeFinding', { kind: 'issue', id: 'LOG-2', decisionId });

    const proposal = await call('proposeChange', { decisionId, issueKey: 'LOG-2', chosen: 'MongoDB', rationale: 'transactions now supported' });
    expect(proposal.ok).toBe(true);
    expect(proposal.decision.status).toBe('proposed');

    // the issue that proposed the change must not be flagged against its own proposal
    const recheck = await call('getIssueView', { force: true }, { extension: { issue: { key: 'LOG-2' } } });
    expect(recheck.check.findings.map((f) => f.decisionId)).not.toContain(proposal.decision.id);

    const accepted = await call('acceptProposal', { id: proposal.decision.id });
    expect(accepted.decision.status).toBe('active');
    expect(accepted.decision.title).toBe('Use MongoDB');
    const detail = await call('getDecisionDetail', { id: decisionId });
    expect(detail.decision.status).toBe('superseded');
    expect(detail.successor.id).toBe(proposal.decision.id);
  });

  it('scans the backlog', async () => {
    await call('loadSamples');
    addIssue('LOG-3', 'Add Mixpanel to the driver app onboarding funnel', 'Growth wants funnel analytics.', { labels: ['mobile'] });
    addIssue('LOG-4', 'Fix typo in README', 'Small fix.');
    const res = await call('scanBacklog');
    expect(res.scanned).toBe(2);
    expect(res.conflicts).toBe(1);
    expect(res.issues[0].key).toBe('LOG-3');
    expect(comments).toHaveLength(0); // scans never comment
  });

  it('ingests an ADR page from Confluence and checks pages against the ledger', async () => {
    pages.set('501', {
      id: '501',
      title: 'ADR-012: Feature flag provider',
      status: 'current',
      version: { number: 3 },
      labels: { results: [{ name: 'adr' }, { name: 'release' }] },
      _links: { base: 'https://example.atlassian.net/wiki', webui: '/spaces/ENG/pages/501' },
      body: {
        atlas_doc_format: {
          value: JSON.stringify({
            type: 'doc',
            version: 1,
            content: [
              { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Status' }] },
              { type: 'paragraph', content: [{ type: 'text', text: 'Accepted' }] },
              { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Considered options' }] },
              { type: 'bulletList', content: ['Unleash - self-hosted', 'LaunchDarkly - SaaS only'].map((t) => ({ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] })) },
              { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Decision' }] },
              { type: 'paragraph', content: [{ type: 'text', text: 'Chosen option: "Unleash", because flags must work on-prem.' }] },
            ],
          }),
        },
      },
    });
    const res = await call('importConfluence');
    expect(res.created).toBe(1);
    const again = await call('importConfluence');
    expect(again.created).toBe(0);

    const ledger = await call('getLedger');
    const d = ledger.decisions[0];
    expect(d.chosen).toBe('Unleash');
    expect(d.source.url).toBe('https://example.atlassian.net/wiki/spaces/ENG/pages/501');
    expect(d.tags).toContain('release');

    const detail = await call('getDecisionDetail', { id: d.id });
    expect(detail.people.owners[0].name).toBe('Priya Shah');

    // the ADR page itself must not conflict with its own decision
    const pageView = await call('getPageView', { pageId: '501' });
    expect(pageView.own).toHaveLength(1);
    expect(pageView.check.findings.find((f) => f.decisionId === d.id)).toBeUndefined();
  });

  it('serves the Rovo / MCP actions', async () => {
    await call('loadSamples');
    const search = await mod.searchDecisionsAction({ query: 'graphql' });
    expect(search.decisions[0].title).toMatch(/REST/);

    const check = await mod.checkAgainstDecisionsAction({ text: 'Rewrite the driver app in Flutter' });
    expect(check.summary).toMatch(/^Conflicts with/);
    expect(check.findings[0].rejectionReason).toMatch(/Dart/);

    const rec = await mod.recordDecisionAction({ statement: 'Use Terraform instead of Pulumi because the SRE team already knows HCL', tags: 'infra' });
    expect(rec.summary).toMatch(/^Recorded DEC-/);
    expect(rec.decision.chosen).toBe('Terraform');

    const after = await mod.checkAgainstDecisionsAction({ text: 'Port the networking stack to Pulumi' });
    expect(after.findings[0].decisionId).toBe(rec.decision.id);

    const got = await mod.getDecisionAction({ decisionId: rec.decision.id.toLowerCase() });
    expect(got.decision.rejected[0].option).toBe('Pulumi');

    addIssue('LOG-9', 'Expose shipment tracking to partners over GraphQL', 'Partners want flexible queries.');
    const byIssue = await mod.checkAgainstDecisionsAction({ issueKey: 'LOG-9' });
    expect(byIssue.findings[0].reviewDue).toBe(true);
    const conflicts = await mod.listConflictsAction({});
    expect(conflicts.issues.map((i) => i.issueKey)).toContain('LOG-9');

    const sup = await mod.supersedeDecisionAction({ decisionId: rec.decision.id, statement: 'Use Pulumi instead of Terraform because we standardised on TypeScript' });
    expect(sup.summary).toMatch(/superseded by/);
  });

  it('tells the Jira ledger when Confluence is not connected', async () => {
    const jiraLedger = { extension: { type: 'jira:globalPage' }, moduleKey: 'precedent-ledger' };
    expect((await call('getLedger', {}, jiraLedger)).confluence.connected).toBe(true);

    resetConfluenceProbe();
    confluenceInstalled = false;
    expect((await call('getLedger', {}, jiraLedger)).confluence.connected).toBe(false);
    // the Confluence ledger never asks: it is running in Confluence
    const confluenceLedger = { extension: { type: 'confluence:globalPage' }, moduleKey: 'precedent-ledger-confluence' };
    expect((await call('getLedger', {}, confluenceLedger)).confluence.connected).toBe(true);
  });

  it('gives coding agents a digest and machine-actionable findings', async () => {
    await call('loadSamples');
    const digest = await mod.searchDecisionsAction({});
    expect(digest.digest.length).toBeGreaterThan(5);
    expect(digest.digest.find((l) => l.startsWith('DEC-4 '))).toMatch(/rejected: .*Mixpanel/);
    expect(digest.digest.some((l) => /superseded/.test(l))).toBe(false);

    const stop = await mod.checkAgainstDecisionsAction({ text: 'Rewrite the driver app in Flutter' });
    expect(stop.agentInstruction).toBe('STOP_AND_CONFIRM_WITH_USER');
    const f = stop.findings[0];
    expect(f.rejectedOption).toBe('Flutter');
    expect(f.chosenOption).toBe('React Native');
    expect(f.readAs).toBeNull();

    const typo = await mod.checkAgainstDecisionsAction({ text: 'Rewrite the driver app in Fluter' });
    expect(typo.agentInstruction).toBe('SUGGEST_REVIEW_FIRST');
    expect(typo.findings[0].readAs).toEqual({ written: 'Fluter', option: 'Flutter' });

    const fine = await mod.checkAgainstDecisionsAction({ text: 'Fix typo in the README' });
    expect(fine.agentInstruction).toBe('PROCEED');
  });

  it('rejects empty decisions with a useful message', async () => {
    const res = await mod.recordDecisionAction({ title: 'Something' });
    expect(res.summary).toMatch(/Not recorded/);
  });
});

describe('Phase 1: storage, comments and governance', () => {
  const store$ = () => store;
  const { loadMatcherIndex, nextDecisionId, shardEntries, recentActivity, logActivity } = storeMod;

  it('never hands two concurrent creates the same DEC number', async () => {
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => call('createDecision', { chosen: `Option${i}`, rejected: `Other${i} - reason` })));
    const ids = results.map((r) => r.decision.id);
    expect(new Set(ids).size).toBe(6);
    // a ledger from before seq slots: numbers that already hold a decision are skipped
    store$().set('meta:counter', 0);
    expect(await nextDecisionId()).toBe('DEC-7');
  });

  it('keeps a compact index of the decisions in force and rebuilds it when the ledger changes', async () => {
    await call('loadSamples');
    const first = await loadMatcherIndex();
    expect(first.entries).toHaveLength(8); // 9 samples, one superseded
    expect(first.entries.every((e) => !('createdBy' in e))).toBe(true);
    const before = store$().get('meta:ledger').version;
    await call('createDecision', { chosen: 'Temporal', rejected: 'Airflow - DAGs only', title: 'Temporal for workflows' });
    expect(store$().get('meta:ledger').version).not.toBe(before);
    const second = await loadMatcherIndex();
    expect(second.entries).toHaveLength(9);
    expect(second.version).toBe(store$().get('meta:ledger').version);
  });

  it('shards a large index', () => {
    const entries = Array.from({ length: 50 }, (_, i) => ({ id: `DEC-${i}`, title: 'x'.repeat(100) }));
    const shards = shardEntries(entries, 1000);
    expect(shards.length).toBeGreaterThan(1);
    expect(shards.flat()).toHaveLength(50);
    expect(shards.every((s) => JSON.stringify(s).length <= 1000)).toBe(true);
  });

  it('supersedes in one step: replacement active, old superseded, both linked', async () => {
    await call('loadSamples');
    const ledger = await call('getLedger');
    const kafka = ledger.decisions.find((d) => d.chosen === 'Kafka');
    const res = await call('supersedeDecision', { id: kafka.id, replacement: { chosen: 'Redpanda', rejected: 'Kafka - ops cost', rationale: 'Kafka API without the JVM' } });
    expect(res.ok).toBe(true);
    const detail = await call('getDecisionDetail', { id: kafka.id });
    expect(detail.decision.status).toBe('superseded');
    expect(detail.successor.id).toBe(res.decision.id);
    expect((await loadMatcherIndex()).entries.map((e) => e.id)).not.toContain(kafka.id);
  });

  it('rewrites its own comment when the conflict is resolved, and restores it if it comes back', async () => {
    await call('loadSamples');
    addIssue('LOG-20', 'Migrate customer login to Firebase Auth', 'Move the login flow to Firebase Auth.');
    await mod.onIssueEvent({ eventType: 'avi:jira:created:issue', issue: { key: 'LOG-20' } });
    expect(comments).toHaveLength(1);
    const decisionId = store$().get('check:issue:LOG-20').findings[0].decisionId;
    const claim = store$().get(`claim:${issues.get('LOG-20').id}:${decisionId}`);
    expect(claim).toMatchObject({ commentId: '1', verdict: 'conflict' });

    await call('acknowledgeFinding', { kind: 'issue', id: 'LOG-20', decisionId, note: 'Partner pilot only' });
    expect(commentUpdates).toHaveLength(1);
    expect(JSON.stringify(commentUpdates[0].body)).toContain('Precedent: resolved');
    expect(JSON.stringify(commentUpdates[0].body)).toContain('Partner pilot only');

    await call('unacknowledgeFinding', { kind: 'issue', id: 'LOG-20', decisionId });
    expect(commentUpdates).toHaveLength(2);
    expect(JSON.stringify(commentUpdates[1].body)).toContain('may contradict');

    // the issue is rewritten to follow the decision: the comment says so, and no new comment appears
    addIssue('LOG-20', 'Set up Keycloak realm for customer login', 'Customer login goes through Keycloak SSO.');
    await mod.onIssueEvent({ eventType: 'avi:jira:updated:issue', issue: { key: 'LOG-20' }, changelog: { items: [{ field: 'summary' }] } });
    expect(comments).toHaveLength(1);
    expect(JSON.stringify(commentUpdates.at(-1).body)).toContain('resolved');
  });

  it('drops activity entries past their expiry even before Forge purges them', async () => {
    await logActivity({ type: 'samples-loaded', count: 1 });
    store$().set('log:0000000000001:zzz', { type: 'samples-loaded', count: 99, at: '2020-01-01T00:00:00Z', expiresAt: '2020-01-31T00:00:00Z' });
    const feed = await recentActivity(10);
    expect(feed.map((a) => a.count)).toEqual([1]);
    expect(feed[0]).not.toHaveProperty('expiresAt');
  });

  it('applies a scoped decision only to its own projects', async () => {
    await call('createDecision', { title: 'No Mixpanel in mobile', chosen: 'Snowplow', rejected: 'Mixpanel - privacy', tags: 'analytics, mobile', scope: { projectKeys: 'MOB' } });
    addIssue('MOB-1', 'Add Mixpanel to the onboarding funnel', 'Funnel analytics for onboarding.');
    addIssue('WEB-1', 'Add Mixpanel to the onboarding funnel', 'Funnel analytics for onboarding.');
    const mob = await call('getIssueView', {}, { extension: { issue: { key: 'MOB-1' } } });
    const web = await call('getIssueView', {}, { extension: { issue: { key: 'WEB-1' } } });
    expect(mob.check.findings.some((f) => f.verdict === 'conflict')).toBe(true);
    expect(web.check.findings).toHaveLength(0);
  });
});

describe('Phase 1: governance', () => {
  it('lets everyone edit in open mode', async () => {
    adminUser = false;
    await call('loadSamples');
    const ledger = await call('getLedger');
    expect(ledger.permissions).toMatchObject({ mode: 'open', canManage: true });
    const d = ledger.decisions[0];
    expect((await call('updateDecision', { id: d.id, patch: { tags: 'x' } })).ok).toBe(true);
  });

  it('in admins-only mode, others propose while admins edit, accept and delete', async () => {
    await call('loadSamples');
    expect(await call('saveSettings', { governanceMode: 'admins-only' })).toMatchObject({ governanceMode: 'admins-only' });
    const d = (await call('getLedger')).decisions.find((x) => x.status === 'active');

    resetPermissionCache();
    adminUser = false;
    const ledger = await call('getLedger');
    expect(ledger.permissions).toMatchObject({ mode: 'admins-only', canManage: false });
    expect(await call('updateDecision', { id: d.id, patch: { tags: 'x' } })).toMatchObject({ ok: false, forbidden: true });
    expect(await call('deleteDecision', { id: d.id })).toMatchObject({ ok: false, forbidden: true });
    expect(await call('saveSettings', { governanceMode: 'open' })).toMatchObject({ ok: false, forbidden: true });
    const created = await call('createDecision', { chosen: 'Temporal', rejected: 'Airflow - DAGs only' });
    expect(created).toMatchObject({ ok: true, proposedOnly: true, decision: { status: 'proposed' } });

    // Rovo: recording proposes, superseding proposes a change instead
    const rec = await mod.recordDecisionAction({ statement: 'Use Temporal instead of Airflow because workflows are long-running' }, { principal: { accountId: 'acc-2' } });
    expect(rec.decision.status).toBe('proposed');
    expect(rec.summary).toMatch(/administrator accepts/);
    const sup = await mod.supersedeDecisionAction({ decisionId: d.id, chosen: 'Something else', rationale: 'changed' }, { principal: { accountId: 'acc-2' } });
    expect(sup.summary).toMatch(/Proposed DEC-\d+ to supersede/);
    expect((await call('getDecisionDetail', { id: d.id })).decision.status).toBe('active');

    // an admin accepts the proposal
    resetPermissionCache();
    adminUser = true;
    const accepted = await call('acceptProposal', { id: sup.decision.id });
    expect(accepted.ok).toBe(true);
    expect((await call('getDecisionDetail', { id: d.id })).decision.status).toBe('superseded');
  });
});
