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

function response(body, status = 200, headers = {}) {
  return { ok: status < 400, status, headers: { get: (h) => headers[h.toLowerCase()] ?? null }, json: async () => body, text: async () => JSON.stringify(body) };
}

// @forge/events: pushed events wait here until a test delivers them to the worker
const queued = [];
let rateLimitSearchOnce = false;
let rejectIssueType = null;
vi.mock('@forge/events', () => ({
  Queue: class {
    constructor({ key }) {
      this.key = key;
    }
    async push(events) {
      for (const e of [].concat(events)) queued.push({ queueName: this.key, ...e });
      return { jobId: 'q' };
    }
  },
  InvocationErrorCode: { FUNCTION_RETRY_REQUEST: 'FUNCTION_RETRY_REQUEST' },
  InvocationError: class {
    constructor(retryOptions) {
      this.retryOptions = retryOptions;
    }
  },
}));

function adfText(text) {
  return { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] };
}

let adminUser = true;
const changelogs = new Map();
const hiddenFromUser = new Set();
const prsByIssueId = new Map();
let twgFails = false;
const createdLinks = [];

// A tiny JQL evaluator for the clauses Precedent writes.
function splitTop(jql, sep) {
  const parts = [];
  let depth = 0;
  let quote = false;
  let cur = '';
  for (let i = 0; i < jql.length; i++) {
    const ch = jql[i];
    if (ch === '\\') {
      cur += ch + jql[++i];
      continue;
    }
    if (ch === '"') quote = !quote;
    if (!quote && ch === '(') depth++;
    if (!quote && ch === ')') depth--;
    if (!quote && depth === 0 && jql.slice(i, i + sep.length) === sep) {
      parts.push(cur.trim());
      cur = '';
      i += sep.length - 1;
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}
const unq = (v) => v.trim().replace(/^"|"$/g, '').replace(/\\"/g, '"');
function matchClause(issue, clause) {
  const f = issue.fields;
  let c = clause.trim();
  if (c.startsWith('(') && c.endsWith(')')) c = c.slice(1, -1);
  const ors = splitTop(c, ' OR ');
  if (ors.length > 1) return ors.some((o) => matchClause(issue, o));
  let m;
  if ((m = /^key in \((.*)\)$/.exec(c))) return m[1].split(',').map(unq).includes(issue.key);
  if ((m = /^key != (.*)$/.exec(c))) return issue.key !== unq(m[1]);
  if ((m = /^project != (.*)$/.exec(c))) return f.project.key !== unq(m[1]);
  if ((m = /^statusCategory (=|!=) Done$/i.exec(c))) return (f.status.statusCategory.key === 'done') === (m[1] === '=');
  if ((m = /^issuetype in \((.*)\)$/.exec(c))) return m[1].split(',').map(unq).includes(f.issuetype.name);
  if ((m = /^parent = (.*)$/.exec(c))) return f.parent?.key === unq(m[1]);
  if ((m = /^text ~ (.*)$/.exec(c))) {
    const needle = unq(m[1]).replace(/^"|"$/g, '').toLowerCase();
    const hay = `${f.summary} ${JSON.stringify(f.description)}`.toLowerCase();
    return needle.split(/\s+/).every((w) => hay.includes(w));
  }
  return true; // dates and anything else: not filtered
}
function runJql(jql) {
  const where = jql.split(/ ORDER BY /i)[0];
  return [...issues.values()].filter((i) => splitTop(where, ' AND ').every((c) => matchClause(i, c)));
}

async function jira(path, opts = {}, asUser = false) {
  if (path.startsWith('/rest/api/3/status')) return response([{ id: '1', name: 'To Do', statusCategory: { key: 'new' } }, { id: '3', name: 'Done', statusCategory: { key: 'done' } }, { id: '4', name: 'Reopened', statusCategory: { key: 'new' } }]);
  if (path.startsWith('/rest/api/3/field')) return response([{ id: 'customfield_10001', name: 'Team', custom: true, schema: { custom: 'com.atlassian.jira.plugin.system.customfieldtypes:atlassian-team' } }]);
  if (path.startsWith('/rest/api/3/issueLink')) {
    createdLinks.push(JSON.parse(opts.body));
    return response({}, 201);
  }
  let cl = /^\/rest\/api\/3\/issue\/([A-Z]+-\d+)\/changelog/.exec(path);
  if (cl) return response({ values: changelogs.get(cl[1]) || [] });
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
  if (m) return issues.has(m[1]) && !(asUser && hiddenFromUser.has(m[1])) ? response(issues.get(m[1])) : response({}, 404);
  if (path.startsWith('/rest/api/3/search/approximate-count')) return response({ count: runJql(JSON.parse(opts.body).jql).length });
  if (path.startsWith('/rest/api/3/search/jql')) {
    if (rateLimitSearchOnce) {
      rateLimitSearchOnce = false;
      return response({ errorMessages: ['Rate limit exceeded'] }, 429, { 'retry-after': '3' });
    }
    const params = new URLSearchParams(path.split('?')[1]);
    if (rejectIssueType && (params.get('jql') || '').includes(`"${rejectIssueType}"`))
      return response({ errorMessages: [`The value '${rejectIssueType}' does not exist for the field 'issuetype'.`] }, 400);
    const found = runJql(params.get('jql') || '').filter((i) => !(asUser && hiddenFromUser.has(i.key)));
    const start = Number(params.get('nextPageToken') || 0);
    const max = Number(params.get('maxResults')) || 50;
    return response({ issues: found.slice(start, start + max), nextPageToken: start + max < found.length ? String(start + max) : undefined });
  }
  return response({ error: 'unmocked ' + path }, 500);
}

let confluenceInstalled = true;
const searchablePages = [];
const hiddenPagesFromUser = new Set();

async function confluence(path, opts = {}, asUser = false) {
  if (path.startsWith('/wiki/api/v2/pages?')) return confluenceInstalled ? response({ results: [] }) : response({ message: 'Unauthorized' }, 401);
  if (path.startsWith('/wiki/rest/api/search')) {
    const cql = new URLSearchParams(path.split('?')[1]).get('cql') || '';
    const ids = /id in \(([^)]*)\)/.exec(cql)?.[1]?.split(',').map((x) => x.trim());
    const notId = /id != (\d+)/.exec(cql)?.[1];
    const found = searchablePages
      .filter((p) => (ids ? ids.includes(p.id) : true) && p.id !== notId)
      .filter((p) => !(asUser && hiddenPagesFromUser.has(p.id)));
    return response({
      results: found.map((p) => ({ content: { id: p.id, type: 'page', title: p.title, space: { key: p.spaceKey, name: p.spaceName } }, excerpt: p.excerpt, url: `/spaces/${p.spaceKey}/pages/${p.id}`, lastModified: '2026-12-01' })),
      _links: { base: 'https://example.atlassian.net/wiki' },
    });
  }
  let m = /^\/wiki\/api\/v2\/pages\/(\d+)/.exec(path);
  if (m) return pages.has(m[1]) ? response(pages.get(m[1])) : response({}, 404);
  if (path.startsWith('/wiki/rest/api/content/search')) return response({ results: [...pages.values()].map((p) => ({ id: p.id, title: p.title })) });
  return response({ error: 'unmocked ' + path }, 500);
}

vi.mock('@forge/api', () => {
  const make = (asUser) => ({
    requestJira: (path, opts) => jira(String(path), opts, asUser),
    requestConfluence: (path, opts) => confluence(String(path), opts, asUser),
    requestTeamworkGraph: async (query, variables) => {
      if (twgFails) throw new Error('User is not permitted to query this organization');
      if (query.includes('LinkedExternalPullRequests')) {
        const issueId = String(variables?.id || '').split('/').pop();
        const prs = prsByIssueId.get(issueId) || [{ title: 'Add Firebase SDK', url: 'https://git.example/pr/7', status: 'OPEN' }];
        return response({ data: { jiraWorkItemLinkedExternalPullRequests: { edges: prs.map((p) => ({ node: { __typename: 'ExternalPullRequest', ...p } })) } } });
      }
      if (query.includes('jiraWorkItemHierarchy')) return response({ data: { jiraWorkItemHierarchy: { edges: [] } } });
      return response({ data: { owners: { edges: [{ node: { __typename: 'AtlassianUser', accountId: 'u1', name: 'Priya Shah' } }] }, contributors: { edges: [] } } });
    },
  });
  const app = make(false);
  const user = make(true);
  const route = (strings, ...values) => strings.reduce((acc, s, i) => acc + s + (i < values.length ? String(values[i]) : ''), '');
  return { default: { asApp: () => app, asUser: () => user }, route, getAppContext: () => ({ appAri: 'ari:cloud:ecosystem::app/abc-123' }) };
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
  const done = extra.done === true;
  issues.set(key, {
    id: issues.get(key)?.id || String(10000 + issues.size),
    key,
    fields: {
      summary,
      description: adfText(description),
      labels: extra.labels || [],
      components: (extra.components || []).map((name) => ({ name })),
      issuetype: { name: extra.type || 'Story' },
      project: { key: key.split('-')[0], name: `${key.split('-')[0]} project` },
      status: done ? { id: '3', name: 'Done', statusCategory: { key: 'done' } } : { id: '1', name: 'To Do', statusCategory: { key: 'new' } },
      created: extra.created || '2026-12-01T10:00:00.000+0000',
      updated: extra.updated || '2026-12-01T10:00:00.000+0000',
      ...(done ? { resolutiondate: extra.resolved || '2026-09-01T10:00:00.000+0000', resolution: { name: 'Done' } } : {}),
      assignee: extra.assignee ? { accountId: extra.assignee.toLowerCase(), displayName: extra.assignee } : null,
      reporter: { accountId: 'rep', displayName: 'Reporter' },
      issuelinks: extra.links || [],
      ...(extra.parent ? { parent: { key: extra.parent } } : {}),
      ...(extra.team ? { customfield_10001: { id: 't1', name: extra.team, title: extra.team } } : {}),
    },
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
  changelogs.clear();
  hiddenFromUser.clear();
  prsByIssueId.clear();
  twgFails = false;
  createdLinks.length = 0;
  searchablePages.length = 0;
  hiddenPagesFromUser.clear();
  queued.length = 0;
  rateLimitSearchOnce = false;
  rejectIssueType = null;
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

describe('Phase 2: Fixed before?', () => {
  function seedPastBugs() {
    addIssue('APP-1', 'Session expires early in driver app', 'TokenExpiredError thrown in refreshToken (auth.ts) when the access token refresh races with a request.', {
      type: 'Bug', done: true, components: ['auth'], assignee: 'Dana Lee', resolved: '2026-09-01T10:00:00.000+0000',
    });
    addIssue('APP-2', 'Checkout returns 500 for Amex cards', 'Payment step returns HTTP 500 when an Amex card is used.', { type: 'Bug', done: true, components: ['checkout'] });
    addIssue('SEC-3', 'Admin console idle timeout too short', 'Admin console shows TokenExpiredError after 30 minutes idle; the idle timeout should be 8 hours.', { type: 'Bug', done: true, components: ['admin'] });
    // the APP-1 fix was reverted, and the bug was reopened once
    prsByIssueId.set(issues.get('APP-1').id, [
      { title: 'Fix token refresh race', url: 'https://git.example/pr/41', status: 'MERGED' },
      { title: 'Revert "Fix token refresh race"', url: 'https://git.example/pr/44', status: 'MERGED' },
    ]);
    changelogs.set('APP-1', [
      { created: '2026-08-01T10:00:00.000+0000', items: [{ field: 'status', fromString: 'To Do', toString: 'Done', from: '1', to: '3' }] },
      { created: '2026-08-20T10:00:00.000+0000', items: [{ field: 'status', fromString: 'Done', toString: 'Reopened', from: '3', to: '4' }] },
    ]);
  }

  it('finds the same bug fixed before, as keys only, and shows it to the viewer with its outcome', async () => {
    seedPastBugs();
    addIssue('APP-9', 'Users logged out every few minutes on mobile', 'After the 4.2 release the driver app logs users out. TokenExpiredError from auth.ts refreshToken.', { type: 'Bug', components: ['auth'] });
    await mod.onIssueEvent({ eventType: 'avi:jira:created:issue', issue: { key: 'APP-9' } });

    const stored = store.get('fixes:APP-9');
    expect(stored.matches[0]).toMatchObject({ key: 'APP-1', likely: true });
    expect(JSON.stringify(stored)).not.toContain('Session expires'); // no content stored, keys and scores only
    expect(stored.expiresAt).toBeTruthy();
    expect(comments).toHaveLength(0); // the revert comment is off by default

    const view = await call('getPastFixes', {}, { extension: { issue: { key: 'APP-9' } } });
    const top = view.matches[0];
    expect(top).toMatchObject({ key: 'APP-1', likely: true, fixedBy: 'Dana Lee', sameProject: true });
    expect(top.outcome.state).toBe('reverted');
    expect(top.outcome.revertPrs[0].url).toBe('https://git.example/pr/44');
    expect(top.outcome.evidence.join(' ')).toMatch(/Reopened 2026-08-20/);

    const status = await mod.issueContextStatus({ extension: { issue: { key: 'APP-9' } } });
    expect(status.status.value.label).toBe('Fix was reverted');
  });

  it('never shows a past bug the viewer cannot open, not even as a lozenge', async () => {
    seedPastBugs();
    hiddenFromUser.add('APP-1');
    hiddenFromUser.add('SEC-3');
    addIssue('APP-10', 'Users logged out every few minutes on mobile', 'TokenExpiredError from auth.ts refreshToken.', { type: 'Bug', components: ['auth'] });
    await mod.onIssueEvent({ eventType: 'avi:jira:created:issue', issue: { key: 'APP-10' } });
    expect(store.get('fixes:APP-10').matches.length).toBeGreaterThan(0);
    const view = await call('getPastFixes', {}, { extension: { issue: { key: 'APP-10' } } });
    expect(view.matches.map((m) => m.key)).not.toContain('APP-1');
    expect(JSON.stringify(view)).not.toMatch(/APP-1\b|SEC-3/);
    const status = await mod.issueContextStatus({ extension: { issue: { key: 'APP-10' } } });
    expect(status.status.value.label).not.toMatch(/Fix/);
  });

  it('still returns past bugs and reopen history when Teamwork Graph refuses', async () => {
    seedPastBugs();
    twgFails = true;
    addIssue('APP-11', 'Users logged out every few minutes', 'TokenExpiredError from auth.ts refreshToken.', { type: 'Bug', components: ['auth'] });
    const res = await mod.findPastFixesAction({ issueKey: 'APP-11' }, { cloudId: 'cloud-1', principal: { accountId: 'acc-1' } });
    expect(res.matches[0]).toMatchObject({ key: 'APP-1', likelySameBug: true, outcome: 'reopened' });
    expect(res.agentInstruction).toBe('READ_WHY_THE_FIX_DID_NOT_HOLD');
    expect(res.summary).toMatch(/did not hold/);
  });

  it('answers coding agents from free text, as the user', async () => {
    seedPastBugs();
    const res = await mod.findPastFixesAction({ text: 'Driver app session expires: TokenExpiredError in refreshToken (auth.ts)' }, { cloudId: 'cloud-1' });
    expect(res.matches[0].key).toBe('APP-1');
    expect(res.agentInstruction).toBe('INSPECT_REVERT_BEFORE_REAPPLYING');
    expect(res.matches[0].revertPullRequests[0].title).toMatch(/^Revert/);
  });

  it('comments on a new bug only for a same-project fix that did not hold, and only when turned on', async () => {
    seedPastBugs();
    await call('saveSettings', { revertComment: true });
    addIssue('APP-12', 'Users logged out every few minutes on mobile', 'TokenExpiredError from auth.ts refreshToken after the release.', { type: 'Bug', components: ['auth'] });
    await mod.onIssueEvent({ eventType: 'avi:jira:created:issue', issue: { key: 'APP-12' } });
    const mine = comments.filter((c) => c.key === 'APP-12');
    expect(mine).toHaveLength(1);
    expect(JSON.stringify(mine[0].body)).toMatch(/fixed before/);
    // a second event never comments twice
    await mod.onIssueEvent({ eventType: 'avi:jira:created:issue', issue: { key: 'APP-12' } });
    expect(comments.filter((c) => c.key === 'APP-12')).toHaveLength(1);

    // a bug in another project whose best match is APP-1 stays panel-only
    addIssue('OPS-1', 'Users logged out every few minutes on mobile', 'TokenExpiredError from auth.ts refreshToken after the release.', { type: 'Bug', components: ['auth'] });
    await mod.onIssueEvent({ eventType: 'avi:jira:created:issue', issue: { key: 'OPS-1' } });
    expect(comments.filter((c) => c.key === 'OPS-1')).toHaveLength(0);
  });

  it('still searches when a configured bug type does not exist on the site', async () => {
    seedPastBugs();
    await call('saveSettings', { bugTypes: 'Bug, Defect' });
    rejectIssueType = 'Defect';
    addIssue('APP-14', 'Users logged out every few minutes on mobile', 'TokenExpiredError from auth.ts refreshToken.', { type: 'Bug', components: ['auth'] });
    await mod.onIssueEvent({ eventType: 'avi:jira:created:issue', issue: { key: 'APP-14' } });
    expect(store.get('fixes:APP-14').matches[0]?.key).toBe('APP-1');
  });

  it('leaves stories alone', async () => {
    seedPastBugs();
    addIssue('APP-13', 'Users logged out every few minutes on mobile', 'TokenExpiredError from auth.ts refreshToken.', { type: 'Story' });
    await mod.onIssueEvent({ eventType: 'avi:jira:created:issue', issue: { key: 'APP-13' } });
    expect(store.has('fixes:APP-13')).toBe(false);
  });
});

describe('Phase 3: Related work', () => {
  function seedOtherTeams() {
    addIssue('FIN-4', 'Multi-currency conversion API for checkout pricing', 'Currency conversion for prices at checkout, daily exchange rates.', { type: 'Epic', assignee: 'Mo Khan', team: 'Payments Core' });
    addIssue('FIN-5', 'Convert prices to local currency', 'Child of the currency conversion epic.', { parent: 'FIN-4', done: true });
    addIssue('FIN-6', 'Exchange rate cache', 'Child of the currency conversion epic.', { parent: 'FIN-4' });
    addIssue('MKT-1', 'Fix currency display bug on invoice PDF', 'Currency symbol shows on the wrong side on invoice PDFs.');
    searchablePages.push({ id: '901', title: 'RFC: currency conversion service', excerpt: 'Currency conversion for invoices and checkout prices using daily rates.', spaceKey: 'FIN', spaceName: 'Finance Engineering' });
  }

  it('finds the same work in another team, stores ids only, and shows owner, team and progress', async () => {
    seedOtherTeams();
    addIssue('PAY-7', 'Build currency conversion service for invoices', 'Convert invoice totals between currencies using daily rates.', { type: 'Epic' });
    await mod.onIssueEvent({ eventType: 'avi:jira:created:issue', issue: { key: 'PAY-7' } });

    const stored = store.get('overlap:issue:PAY-7');
    expect(stored.matches.map((m) => m.key || m.id)).toEqual(expect.arrayContaining(['FIN-4', '901']));
    expect(stored.matches.map((m) => m.key)).not.toContain('MKT-1');
    expect(JSON.stringify(stored)).not.toMatch(/Multi-currency|Payments Core/);

    const view = await call('getRelatedWork', { kind: 'issue', id: 'PAY-7' });
    const epic = view.matches.find((m) => m.key === 'FIN-4');
    expect(epic).toMatchObject({ team: 'Payments Core', owner: { name: 'Mo Khan', role: 'assignee' }, progress: { done: 1, total: 2 } });
    const page = view.matches.find((m) => m.kind === 'page');
    expect(page).toMatchObject({ id: '901', team: 'Finance Engineering', owner: { name: 'Priya Shah', role: 'page owner' } });

    const status = await mod.issueContextStatus({ extension: { issue: { key: 'PAY-7' } } });
    expect(status.status.value.label).toBe('Related work');
  });

  it('two users: someone without access to the other project sees neither the item nor the lozenge', async () => {
    seedOtherTeams();
    addIssue('PAY-8', 'Build currency conversion service for invoices', 'Convert invoice totals between currencies using daily rates.', { type: 'Epic' });
    await mod.onIssueEvent({ eventType: 'avi:jira:created:issue', issue: { key: 'PAY-8' } });
    expect((await call('getRelatedWork', { kind: 'issue', id: 'PAY-8' })).matches.some((m) => m.key === 'FIN-4')).toBe(true);

    // user B cannot open FIN issues or the FIN page
    hiddenFromUser.add('FIN-4');
    hiddenPagesFromUser.add('901');
    const view = await call('getRelatedWork', { kind: 'issue', id: 'PAY-8' }, { accountId: 'acc-b' });
    expect(view.matches).toEqual([]);
    expect(JSON.stringify(view)).not.toMatch(/FIN-4|901|currency conversion API/);
    const status = await mod.issueContextStatus({ extension: { issue: { key: 'PAY-8' } } });
    expect(status.status.value.label).not.toBe('Related work');
  });

  it('links, mentions the owner only on a click, and never shows a dismissed pair again', async () => {
    seedOtherTeams();
    addIssue('PAY-9', 'Build currency conversion service for invoices', 'Convert invoice totals between currencies using daily rates.', { type: 'Epic' });
    await mod.onIssueEvent({ eventType: 'avi:jira:created:issue', issue: { key: 'PAY-9' } });
    expect(comments).toHaveLength(0); // nothing is posted automatically

    expect(await call('linkRelated', { issueKey: 'PAY-9', otherKey: 'FIN-4' })).toEqual({ ok: true });
    expect(createdLinks[0]).toMatchObject({ type: { name: 'Relates' }, inwardIssue: { key: 'PAY-9' }, outwardIssue: { key: 'FIN-4' } });

    const view = await call('getRelatedWork', { kind: 'issue', id: 'PAY-9' });
    const epic = view.matches.find((m) => m.key === 'FIN-4');
    await call('mentionOwner', { issueKey: 'PAY-9', owner: epic.owner, title: epic.title, url: epic.url });
    expect(comments).toHaveLength(1);
    expect(comments[0].body.content[0].content[0]).toMatchObject({ type: 'mention', attrs: { id: 'mo khan' } });

    await call('dismissRelated', { kind: 'issue', id: 'PAY-9', otherId: 'FIN-4' });
    const again = await call('getRelatedWork', { kind: 'issue', id: 'PAY-9', force: true });
    expect(again.matches.map((m) => m.key)).not.toContain('FIN-4');
  });

  it('checks plan pages from Confluence and answers agents', async () => {
    seedOtherTeams();
    pages.set('950', {
      id: '950',
      title: 'Plan: currency conversion service for invoices',
      status: 'current',
      spaceId: '42',
      version: { number: 1 },
      labels: { results: [{ name: 'plan' }] },
      _links: { base: 'https://example.atlassian.net/wiki', webui: '/spaces/PAY/pages/950' },
      body: { atlas_doc_format: { value: JSON.stringify(adfText('Convert invoice totals between currencies using daily rates.')) } },
    });
    await mod.onPageEvent({ content: { id: '950', type: 'page' } });
    expect(store.get('overlap:page:950').matches.map((m) => m.key || m.id)).toContain('FIN-4');

    const res = await mod.findRelatedWorkAction({ text: 'Currency conversion service for invoices. Convert invoice totals between currencies with daily exchange rates.' }, { cloudId: 'cloud-1' });
    expect(res.agentInstruction).toBe('TALK_TO_OWNERS_FIRST');
    expect(res.matches.find((m) => m.key === 'FIN-4')).toMatchObject({ owner: 'Mo Khan', team: 'Payments Core' });
  });
});

describe('Phase 4: queued scans and the Repeats & overlaps view', () => {
  /** Deliver queued events to the worker the way Forge does, retrying when it asks to. */
  async function drain(limit = 1000) {
    const calls = [];
    while (queued.length && calls.length < limit) {
      const event = queued.shift();
      const res = await mod.scanWorker(event);
      calls.push({ event, res });
      if (res?.retryOptions) queued.unshift({ ...event, retryContext: { retryCount: 1, retryReason: res.retryOptions.retryReason, retryData: res.retryOptions.retryData } });
    }
    return calls;
  }

  it('scans 500 open issues in batches of 25 with live progress, surviving a 429', async () => {
    await call('loadSamples');
    for (let i = 1; i <= 500; i++) {
      if (i % 50 === 0) addIssue(`BIG-${i}`, 'Add Mixpanel to the driver app onboarding funnel', 'Growth wants funnel analytics.', { labels: ['mobile'] });
      else addIssue(`BIG-${i}`, `Routine chore number ${i}`, 'Tidy up.');
    }
    const { job } = await call('startBacklogScan');
    expect(job).toMatchObject({ status: 'queued', total: 500 });

    // the first batch runs, then Jira rate limits the second
    await mod.scanWorker(queued.shift());
    expect((await call('getJob', { jobId: job.id })).job).toMatchObject({ status: 'running', scanned: 25 });
    rateLimitSearchOnce = true;
    const calls = await drain();
    expect(calls.some((c) => c.res?.retryOptions?.retryAfter === 3)).toBe(true);

    const done = (await call('getJob', { jobId: job.id })).job;
    expect(done).toMatchObject({ status: 'done', scanned: 500, conflicts: 10, errors: 0, retries: 1 });
    expect(calls.length).toBe(20); // 19 more batches + 1 retried batch
    expect(comments).toHaveLength(0); // scans never comment
    expect(store.get('check:issue:BIG-250').counts.conflict).toBe(1);
  });

  it('imports Confluence pages through the queue', async () => {
    pages.set('801', {
      id: '801',
      title: 'Payment provider decision',
      status: 'current',
      version: { number: 1 },
      labels: { results: [{ name: 'decision' }] },
      _links: { base: 'https://example.atlassian.net/wiki', webui: '/spaces/ENG/pages/801' },
      body: {
        atlas_doc_format: {
          value: JSON.stringify({
            type: 'doc',
            version: 1,
            content: [{ type: 'decisionList', content: [{ type: 'decisionItem', attrs: { state: 'DECIDED' }, content: [{ type: 'text', text: 'Use Stripe instead of Adyen because the team already integrated it' }] }] }],
          }),
        },
      },
    });
    const { job } = await call('startConfluenceImport');
    await drain();
    expect((await call('getJob', { jobId: job.id })).job).toMatchObject({ status: 'done', scanned: 1, created: 1 });
  });

  it('lists repeats and overlaps the viewer can see on both sides', async () => {
    store.set('fixes:APP-50', { checkedAt: '2026-12-02', matches: [{ key: 'APP-40', score: 0.8, likely: true }], outcomes: { 'APP-40': 'reverted' } });
    store.set('overlap:issue:PAY-50', { checkedAt: '2026-12-03', matches: [{ kind: 'issue', key: 'FIN-50', score: 0.7 }] });
    addIssue('APP-50', 'Logged out again', 'x', { type: 'Bug' });
    addIssue('APP-40', 'Logged out', 'x', { type: 'Bug', done: true });
    addIssue('PAY-50', 'Currency conversion', 'x', { type: 'Epic' });
    addIssue('FIN-50', 'Currency conversion API', 'x', { type: 'Epic' });
    let res = await call('getRepeatsAndOverlaps');
    expect(res.rows.map((r) => r.type)).toEqual(['overlap', 'repeat']);
    expect(res.rows[1]).toMatchObject({ from: { key: 'APP-50' }, to: { key: 'APP-40' }, outcome: 'reverted' });
    hiddenFromUser.add('FIN-50');
    res = await call('getRepeatsAndOverlaps');
    expect(res.rows.map((r) => r.type)).toEqual(['repeat']);
  });
});
