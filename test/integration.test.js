// End-to-end test of the service layer with in-memory fakes for Forge storage and the
// Jira/Confluence REST APIs: load samples -> issue event -> comment -> acknowledge ->
// propose change -> accept -> ledger view, plus Rovo actions and Confluence ingestion.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map();
const comments = [];
const commentUpdates = [];
const issues = new Map();
const pages = new Map();
const secrets = new Map();

// @forge/llm: the reply is set per test; every request is kept
const llmCalls = [];
let llmReply = null;
vi.mock('@forge/llm', () => ({
  chat: async (req) => {
    llmCalls.push(req);
    const text = typeof llmReply === 'function' ? llmReply(req) : llmReply;
    if (text instanceof Error) throw text;
    return { choices: [{ message: { role: 'assistant', content: text ?? '{"verdict":"unrelated","reason":"n/a"}' } }], usage: { input_tokens: 120, output_tokens: 30 } };
  },
}));

// @forge/teamwork-graph: an in-memory graph
const graphObjects = new Map();
const graphCalls = [];
vi.mock('@forge/teamwork-graph', () => ({
  graph: {
    setObjects: async (req) => {
      graphCalls.push(['set', req]);
      for (const o of req.objects) graphObjects.set(o.id, o);
      return { success: true, results: { accepted: req.objects.map((o) => ({ entityType: 'atlassian:document', entityId: { id: o.id } })) } };
    },
    deleteObjectsByExternalId: async (req) => {
      graphCalls.push(['delete', req]);
      for (const id of req.externalIds) graphObjects.delete(id);
      return { success: true };
    },
  },
}));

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
    getSecret: async (k) => structuredClone(secrets.get(k)),
    setSecret: async (k, v) => void secrets.set(k, structuredClone(v)),
    deleteSecret: async (k) => void secrets.delete(k),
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

// What Jira really answers to a property write or a new issue link: success, and no body at all
function emptyResponse(status = 201) {
  return { ...response(null, status), json: async () => JSON.parse(''), text: async () => '' };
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
let failCommentOnce = false;
const createdLinks = [];
const issueProperties = new Map();
const propertyWrites = [];
const createdIssues = [];
const teamsBySpace = new Map();
const goalsByIssueId = new Map();
const goalUpdates = new Map();
const devByIssueId = new Map();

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
  let p = /^\/rest\/api\/3\/issue\/([\w-]+)\/properties\/([\w.-]+)/.exec(path);
  if (p && opts.method === 'PUT') {
    propertyWrites.push({ issue: p[1], key: p[2], value: JSON.parse(opts.body) });
    issueProperties.set(`${p[1]}:${p[2]}`, JSON.parse(opts.body));
    return emptyResponse(201);
  }
  if (/^\/rest\/api\/3\/issue\/createmeta\/[\w-]+\/issuetypes/.test(path)) return response({ issueTypes: [{ id: '10002', name: 'Sub-task', subtask: true }, { id: '10001', name: 'Task', subtask: false }] });
  if (path === '/rest/api/3/issue' && opts.method === 'POST') {
    const { fields } = JSON.parse(opts.body);
    const key = `${fields.project.key}-${100 + createdIssues.length}`;
    createdIssues.push({ key, fields });
    return response({ id: String(90000 + createdIssues.length), key }, 201);
  }
  if (path.startsWith('/rest/api/3/status')) return response([{ id: '1', name: 'To Do', statusCategory: { key: 'new' } }, { id: '3', name: 'Done', statusCategory: { key: 'done' } }, { id: '4', name: 'Reopened', statusCategory: { key: 'new' } }]);
  if (path.startsWith('/rest/api/3/field')) return response([{ id: 'customfield_10001', name: 'Team', custom: true, schema: { custom: 'com.atlassian.jira.plugin.system.customfieldtypes:atlassian-team' } }]);
  if (path.startsWith('/rest/api/3/issueLink')) {
    createdLinks.push(JSON.parse(opts.body));
    return emptyResponse(201);
  }
  let cl = /^\/rest\/api\/3\/issue\/([A-Z]+-\d+)\/changelog/.exec(path);
  if (cl) {
    // like Jira: oldest first, at most 100 a page
    const all = changelogs.get(cl[1]) || [];
    const at = Number(new URLSearchParams(path.split('?')[1]).get('startAt') || 0);
    const values = all.slice(at, at + 100);
    return response({ startAt: at, maxResults: 100, total: all.length, isLast: at + values.length >= all.length, values });
  }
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
    if (failCommentOnce) {
      failCommentOnce = false;
      return response({ errorMessages: ['Service unavailable'] }, 503);
    }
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
      const edges = (items, typename) => ({ edges: items.map((n) => ({ node: { __typename: typename, ...n } })) });
      if (query.includes('atlassianTeamsBySpace')) return response({ data: { atlassianTeamsBySpace: edges(teamsBySpace.get(variables.id) || [], 'AtlassianTeam') } });
      if (query.includes('jiraWorkItemGoals')) return response({ data: { jiraWorkItemGoals: edges(goalsByIssueId.get(String(variables.id).split('/').pop()) || [], 'AtlassianGoal') } });
      if (query.includes('atlassianGoalUpdates')) {
        const data = {};
        for (const [name, goalId] of Object.entries(variables)) data[`u${name.slice(1)}`] = edges(goalUpdates.get(goalId) || [], 'AtlassianGoalUpdate');
        return response({ data });
      }
      if (query.includes('jiraWorkItemDevelopmentArtifacts')) {
        // the two types give `state` different types, so the real graph rejects a query that asks for both unaliased
        if ((query.match(/(?<!: )\bstate\b/g) || []).length > 1)
          return response({ data: null, errors: [{ message: "Validation error (FieldsConflict) : 'jiraWorkItemDevelopmentArtifacts/edges/node/state' : returns different types 'ExternalDeploymentState' and 'String'" }] });
        const deps = devByIssueId.get(String(variables.id).split('/').pop()) || [];
        return response({ data: { jiraWorkItemDevelopmentArtifacts: edges(deps.map(({ state, ...d }) => ({ ...d, deploymentState: state })), 'ExternalDeployment') } });
      }
      return response({ data: { owners: { edges: [{ node: { __typename: 'AtlassianUser', accountId: 'u1', name: 'Priya Shah' } }] }, contributors: { edges: [] } } });
    },
  });
  const app = make(false);
  const user = make(true);
  const route = (strings, ...values) => strings.reduce((acc, s, i) => acc + s + (i < values.length ? String(values[i]) : ''), '');
  return {
    default: { asApp: () => app, asUser: () => user },
    route,
    getAppContext: () => ({ appAri: 'ari:cloud:ecosystem::app/abc-123', environmentAri: 'ari:cloud:ecosystem::environment/abc-123/env-9' }),
    webTrigger: { getUrl: async (key) => `https://abc123.hello.atlassian-dev.net/x1/${key}-token` },
  };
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
      project: { id: `${key.split('-')[0]}-id`, key: key.split('-')[0], name: `${key.split('-')[0]} project` },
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
  failCommentOnce = false;
  createdLinks.length = 0;
  searchablePages.length = 0;
  hiddenPagesFromUser.clear();
  queued.length = 0;
  rateLimitSearchOnce = false;
  rejectIssueType = null;
  secrets.clear();
  llmCalls.length = 0;
  llmReply = null;
  graphObjects.clear();
  graphCalls.length = 0;
  issueProperties.clear();
  propertyWrites.length = 0;
  createdIssues.length = 0;
  teamsBySpace.clear();
  goalsByIssueId.clear();
  goalUpdates.clear();
  devByIssueId.clear();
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
    const { job } = await call('startBacklogScan');
    await runQueue();
    expect((await call('getJob', { jobId: job.id })).job).toMatchObject({ status: 'done', scanned: 2, conflicts: 1 });
    expect((await call('getJob', { jobId: job.id })).job).not.toHaveProperty('conflictKeys');
    expect((await call('getLedger')).conflicts.map((c) => c.id)).toEqual(['LOG-3']);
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
    const importAll = async () => {
      const { job } = await call('startConfluenceImport');
      await runQueue();
      return (await call('getJob', { jobId: job.id })).job;
    };
    expect(await importAll()).toMatchObject({ created: 1, updated: 0 });
    expect(await importAll()).toMatchObject({ created: 0, updated: 0 });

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
    const res = await mod.supersedeDecisionAction({ decisionId: kafka.id, chosen: 'Redpanda', rejected: 'Kafka - ops cost', rationale: 'Kafka API without the JVM' }, {});
    expect(res.problems).toBeUndefined();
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

describe('Phase 5: v3 integrations', () => {
  const FRIDAY = {
    title: 'No production deploys on Fridays',
    statement: 'Production deploys happen Monday to Thursday only.',
    chosen: 'Monday to Thursday release windows',
    rejected: 'Friday deploys - weekend incidents with nobody on call',
    rationale: 'Friday deploys left incidents running over the weekend with nobody on call',
    tags: 'deploys, release, production',
  };

  it('asks the AI second opinion only when an admin turned it on, and trusts only verified quotes', async () => {
    const created = await call('createDecision', FRIDAY);
    const id = created.decision.id;
    addIssue('PAY-40', 'Ship the payments release to production on Friday evening', 'After the freeze, during the evening.');

    // off by default: the matcher alone, no model call
    let check = await mod.checkAgainstDecisionsAction({ issueKey: 'PAY-40' }, {});
    expect(llmCalls).toHaveLength(0);
    expect(check.findings.find((f) => f.decisionId === id)?.verdict).toBe('related');

    // only admins may switch on a billable feature
    adminUser = false;
    expect((await call('saveSettings', { aiSecondOpinion: true })).forbidden).toBe(true);
    adminUser = true;
    resetPermissionCache();
    await call('saveSettings', { aiSecondOpinion: true, aiModel: 'claude-sonnet-5-5' });

    llmReply = JSON.stringify({ verdict: 'contradicts', workQuote: 'to production on Friday evening', decisionQuote: 'No production deploys on Fridays', reason: 'It is a production deploy on a Friday.' });
    await mod.onIssueEvent({ eventType: 'avi:jira:updated:issue', issue: { key: 'PAY-40' }, changelog: { items: [{ field: 'summary' }] } });
    expect(llmCalls).toHaveLength(1);
    expect(llmCalls[0]).toMatchObject({ model: 'claude-sonnet-5-5' });
    expect('temperature' in llmCalls[0]).toBe(false); // the 5.x models reject it
    const stored = store.get('check:issue:PAY-40');
    const f = stored.findings.find((x) => x.decisionId === id);
    expect(f).toMatchObject({ verdict: 'possible', signal: { kind: 'ai-contradicts', matchQuality: 'ai' } });
    expect(comments.filter((c) => c.key === 'PAY-40')).toHaveLength(0); // possible never comments

    // agents see the quotes, and the panel lozenge asks for a look
    check = await mod.checkAgainstDecisionsAction({ issueKey: 'PAY-40' }, {});
    expect(check.findings[0].aiSecondOpinion).toMatchObject({ workQuote: 'to production on Friday evening', decisionQuote: 'No production deploys on Fridays' });
    expect((await mod.issueContextStatus({ extension: { issue: { key: 'PAY-40' } } })).status.value.label).toBe('Check decisions');

    // the same text and decision never pay twice
    await call('getIssueView', { force: true }, { extension: { issue: { key: 'PAY-40' } } });
    expect(llmCalls).toHaveLength(1);
    const usage = (await call('getIntegrations')).aiUsage;
    expect(usage).toMatchObject({ calls: 1, inputTokens: 120, outputTokens: 30 });
  });

  it('throws away an AI answer whose quote is not in the text', async () => {
    await call('createDecision', FRIDAY);
    await call('saveSettings', { aiSecondOpinion: true });
    llmReply = JSON.stringify({ verdict: 'contradicts', workQuote: 'deploy on a Friday night', decisionQuote: 'No production deploys on Fridays' });
    const res = await mod.checkAgainstDecisionsAction({ text: 'Ship the payments release to production on Friday evening' }, {});
    expect(llmCalls).toHaveLength(1);
    expect(res.findings[0]).toMatchObject({ verdict: 'related', aiSecondOpinion: null });
    // a model outage leaves the matcher's answer too
    llmReply = new Error('Forge LLMs unavailable');
    const again = await mod.checkAgainstDecisionsAction({ text: 'Release checkout to production on Friday afternoon' }, {});
    expect(again.findings[0].verdict).toBe('related');
  });

  it('writes the verdict to the precedent issue property only when it changes', async () => {
    await call('loadSamples');
    addIssue('MOB-50', 'Add Firebase Auth to the driver app', 'Use Firebase Auth for driver login.');
    await mod.onIssueEvent({ eventType: 'avi:jira:created:issue', issue: { key: 'MOB-50' } });
    const id = issues.get('MOB-50').id;
    const value = issueProperties.get(`${id}:precedent`);
    expect(value).toMatchObject({ verdict: 'conflict', conflicts: 1 });
    expect(value.decisions).toMatch(/DEC-\d+/);
    expect(value.changedAt).toBeTruthy();
    await call('getIssueView', { force: true }, { extension: { issue: { key: 'MOB-50' } } });
    expect(propertyWrites).toHaveLength(1); // unchanged: no write
    const dec = value.decisions.split(' ')[0];
    await call('acknowledgeFinding', { kind: 'issue', id: 'MOB-50', decisionId: dec, note: 'spike only' });
    expect(propertyWrites).toHaveLength(2);
    expect(issueProperties.get(`${id}:precedent`)).toMatchObject({ acknowledged: dec });
  });

  it('mirrors the ledger into the Teamwork Graph once an admin connects it', async () => {
    await call('loadSamples');
    expect(graphCalls).toHaveLength(0); // not connected: nothing sent
    const res = await mod.onGraphConnectionChange({ action: 'CREATED', connectionId: 'conn-1', name: 'Precedent' });
    expect(res.success).toBe(true);
    // the full sync runs on the queue
    const job = queued.shift();
    expect(job.body.kind).toBe('graph-sync');
    await mod.scanWorker({ body: job.body });
    expect(graphObjects.size).toBe(9);
    const doc = graphObjects.get('DEC-1');
    expect(doc.url).toBe('https://example.atlassian.net/jira/apps/abc-123/env-9#DEC-1');
    expect(doc['atlassian:document'].content.text).toMatch(/^DEC-1: /);
    expect(graphCalls[0][1]).toMatchObject({ connectionId: 'conn-1', operationType: 'BACKFILL' });

    // live: new and deleted decisions follow
    const created = await call('createDecision', { statement: 'Use Kafka instead of RabbitMQ because analytics needs replay' });
    expect(graphObjects.has(created.decision.id)).toBe(true);
    await call('deleteDecision', { id: created.decision.id });
    expect(graphObjects.has(created.decision.id)).toBe(false);
    expect((await call('getIntegrations')).graph).toMatchObject({ connected: true });

    // the payload may also arrive wrapped
    await mod.onGraphConnectionChange({ body: { action: 'DELETED', connectionId: 'conn-1' } });
    const before = graphCalls.length;
    await call('createDecision', { statement: 'Use Redis instead of Memcached because we need persistence' });
    expect(graphCalls.length).toBe(before);
  });

  it('opens one review task per decision coming up for review, assigned to its owner', async () => {
    const soon = new Date(Date.now() + 5 * 86400e3).toISOString().slice(0, 10);
    const later = new Date(Date.now() + 200 * 86400e3).toISOString().slice(0, 10);
    const a = await call('createDecision', { statement: 'Use Kafka instead of RabbitMQ because analytics needs replay', reviewBy: soon, ownerAccountId: 'acc-owner-1', owner: 'Dana Lee' });
    await call('createDecision', { statement: 'Use Redis instead of Memcached because we need persistence', reviewBy: later });

    // off until a project is picked
    expect((await call('runReviewRemindersNow')).created).toEqual([]);
    await call('saveSettings', { reviewTaskProject: 'ops' });
    const run = await call('runReviewRemindersNow');
    expect(run.created).toEqual(['OPS-100']);
    expect(createdIssues[0].fields).toMatchObject({ project: { key: 'OPS' }, issuetype: { id: '10001' }, assignee: { accountId: 'acc-owner-1' }, labels: ['precedent-review'], duedate: soon });
    expect(createdIssues[0].fields.summary).toBe(`Review decision ${a.decision.id}: ${a.decision.title}`);

    // never twice for the same date, and the ledger shows the task
    await mod.dailySync();
    expect(createdIssues).toHaveLength(1);
    const integ = await call('getIntegrations');
    expect(integ.reviews).toEqual([expect.objectContaining({ id: a.decision.id, state: 'due-soon', task: 'OPS-100', owner: 'Dana Lee' })]);
    // agents can ask what is due
    const due = await mod.searchDecisionsAction({ status: 'review' });
    expect(due.decisions.map((d) => d.id)).toEqual([a.decision.id]);
    expect(due.summary).toMatch(/1 decision\(s\) due for review/);
  });

  it('checks a Bitbucket pull request through the web trigger, with a key only admins can create', async () => {
    await call('loadSamples');
    const diff = 'diff --git a/package.json b/package.json\n--- a/package.json\n+++ b/package.json\n@@ -1,3 +1,3 @@\n-    "pg": "^8.11.0",\n+    "mongoose": "^8.1.0",\n';
    const request = (key, body) => ({ method: 'POST', headers: key ? { 'X-Precedent-Key': [key] } : {}, body: JSON.stringify(body) });
    const pr = { pullRequest: { id: 12, title: 'Store orders as documents', description: 'Moves the orders service to a document store.', url: 'https://bitbucket.org/acme/orders/pull-requests/12' }, repository: { name: 'orders' }, diff };

    expect((await mod.prCheckWebtrigger(request(null, pr))).statusCode).toBe(401);
    adminUser = false;
    expect((await call('createPrCheckKey')).forbidden).toBe(true);
    adminUser = true;
    resetPermissionCache();
    const { key, url } = await call('createPrCheckKey');
    expect(url).toBe('https://abc123.hello.atlassian-dev.net/x1/precedent-pr-check-token');
    expect(JSON.stringify([...secrets.values()])).not.toContain(key); // only a hash is kept

    expect((await mod.prCheckWebtrigger(request('prc_wrong', pr))).statusCode).toBe(401);
    expect(JSON.parse((await mod.prCheckWebtrigger(request(key, { ping: true }))).body)).toEqual({ ok: true, service: 'precedent' });
    const res = await mod.prCheckWebtrigger(request(key, pr));
    expect(res.statusCode).toBe(200);
    expect(res.headers['Content-Type']).toEqual(['application/json']);
    const body = JSON.parse(res.body);
    expect(body.dependencies.added[0]).toMatchObject({ product: 'MongoDB', packages: ['mongoose'] });
    expect(body.conflicts[0]).toMatchObject({ verdict: 'conflict', option: 'MongoDB' });
    expect(body.markdown).toContain(`**${body.conflicts[0].decisionId}:`);
    expect(body.markdown).toContain('(https://example.atlassian.net/jira/apps/abc-123/env-9)');
    expect((await call('getIntegrations')).prChecks).toMatchObject({ configured: true });

    expect((await mod.prCheckWebtrigger({ method: 'GET', headers: {}, body: '' })).statusCode).toBe(405);
    expect((await mod.prCheckWebtrigger({ method: 'POST', headers: { 'x-precedent-key': [key] }, body: 'not json' })).statusCode).toBe(400);
    await call('revokePrCheckKey');
    expect((await mod.prCheckWebtrigger(request(key, pr))).statusCode).toBe(401);
  });

  it('adds team, goals and deployments from the Teamwork Graph to related work and past fixes', async () => {
    addIssue('FIN-4', 'Multi-currency conversion API for checkout pricing', 'Currency conversion for prices at checkout, daily exchange rates.', { type: 'Epic', assignee: 'Mo Khan' });
    addIssue('PAY-7', 'Build currency conversion service for invoices', 'Convert invoice totals between currencies using daily rates.', { type: 'Epic' });
    const finId = issues.get('FIN-4').id;
    teamsBySpace.set('ari:cloud:jira:cloud-1:project/FIN-id', [{ id: 't-9', displayName: 'Payments Core', profileUrl: 'https://team/9' }]);
    goalsByIssueId.set(finId, [{ id: 'g-1', key: 'GOAL-3', name: 'Launch in the EU', url: 'https://goals/3', archived: false }]);
    goalUpdates.set('g-1', [
      { createdAt: '2026-11-01T00:00:00Z', newState: 'ON_TRACK', newScore: 70 },
      { createdAt: '2026-12-10T00:00:00Z', newState: 'AT_RISK', newScore: 40 },
    ]);
    devByIssueId.set(finId, [{ displayName: 'fx-service #88', state: 'SUCCESSFUL', lastUpdatedAt: '2026-12-15T00:00:00Z', environment: { displayName: 'Production', type: 'PRODUCTION' } }]);
    await mod.onIssueEvent({ eventType: 'avi:jira:created:issue', issue: { key: 'PAY-7' } });
    const view = await call('getRelatedWork', { kind: 'issue', id: 'PAY-7' });
    const epic = view.matches.find((m) => m.key === 'FIN-4');
    expect(epic.team).toBe('Payments Core');
    expect(epic.goals).toEqual([{ name: 'Launch in the EU', key: 'GOAL-3', url: 'https://goals/3', state: 'AT_RISK', atRisk: true }]);
    expect(epic.deployment).toMatchObject({ text: 'Deployed to Production', state: 'SUCCESSFUL' });
    const agent = await mod.findRelatedWorkAction({ issueKey: 'PAY-7' }, { cloudId: 'cloud-1' });
    expect(agent.matches.find((m) => m.key === 'FIN-4')).toMatchObject({ goals: ['Launch in the EU (at risk)'], deployment: 'Deployed to Production' });

    // a fix whose deployment was rolled back did not hold
    addIssue('APP-1', 'Session expires early in driver app', 'TokenExpiredError thrown in refreshToken (auth.ts) when the access token refresh races with a request.', { type: 'Bug', done: true, components: ['auth'] });
    prsByIssueId.set(issues.get('APP-1').id, [{ title: 'Fix token refresh race', url: 'https://git.example/pr/41', status: 'MERGED' }]);
    devByIssueId.set(issues.get('APP-1').id, [{ displayName: 'auth #12', state: 'ROLLED_BACK', lastUpdatedAt: '2026-09-03T00:00:00Z', environment: { displayName: 'Production', type: 'PRODUCTION' } }]);
    addIssue('APP-9', 'Users logged out every few minutes on mobile', 'After the 4.2 release the driver app logs users out. TokenExpiredError from auth.ts refreshToken.', { type: 'Bug', components: ['auth'] });
    await mod.onIssueEvent({ eventType: 'avi:jira:created:issue', issue: { key: 'APP-9' } });
    const fixes = await call('getPastFixes', {}, { extension: { issue: { key: 'APP-9' } } });
    expect(fixes.matches[0].outcome).toMatchObject({ state: 'rolled_back', label: 'Fix deployment was rolled back' });
    expect((await mod.issueContextStatus({ extension: { issue: { key: 'APP-9' } } })).status.value.label).toBe('Fix was reverted');
    const out = await mod.findPastFixesAction({ issueKey: 'APP-9' }, { cloudId: 'cloud-1' });
    expect(out.agentInstruction).toBe('INSPECT_REVERT_BEFORE_REAPPLYING');
  });

  it('shows the goals a conflicting issue serves', async () => {
    await call('loadSamples');
    addIssue('MOB-60', 'Add Firebase Auth to the driver app', 'Use Firebase Auth for driver login.');
    goalsByIssueId.set(issues.get('MOB-60').id, [{ id: 'g-2', key: 'GOAL-8', name: 'Driver signup under 2 minutes', url: 'https://goals/8', archived: false }]);
    goalUpdates.set('g-2', [{ createdAt: '2026-12-01T00:00:00Z', newState: 'OFF_TRACK', newScore: 20 }]);
    const view = await call('getIssueView', {}, { extension: { issue: { key: 'MOB-60' } } });
    expect(view.goals).toEqual([expect.objectContaining({ name: 'Driver signup under 2 minutes', state: 'OFF_TRACK', atRisk: true })]);
  });
});

describe('Phase 5: contracts at the boundaries', () => {
  it('agent outputs match their published contracts', async () => {
    const { AgentFindingSchema, CheckResultSchema, PastFixMatchSchema, RelatedWorkMatchSchema } = await import('../src/contracts/index.ts');
    await call('loadSamples');
    const checked = await mod.checkAgainstDecisionsAction({ text: 'Add Firebase Auth to the driver app and drop Keycloak' }, {});
    expect(checked.findings.length).toBeGreaterThan(0);
    for (const f of checked.findings) expect(AgentFindingSchema.safeParse(f).success).toBe(true);
    addIssue('MOB-70', 'Add Firebase Auth to the driver app', 'Use Firebase Auth for driver login.');
    await call('getIssueView', { force: true }, { extension: { issue: { key: 'MOB-70' } } });
    expect(CheckResultSchema.safeParse(store.get('check:issue:MOB-70')).error?.issues ?? []).toEqual([]);
    expect(store.get('check:issue:MOB-70').counts.conflict).toBeGreaterThan(0);

    addIssue('APP-1', 'Session expires early in driver app', 'TokenExpiredError thrown in refreshToken (auth.ts) when the access token refresh races with a request.', { type: 'Bug', done: true, components: ['auth'] });
    const fixes = await mod.findPastFixesAction({ text: 'Driver app session expires: TokenExpiredError in refreshToken (auth.ts)' }, { cloudId: 'cloud-1' });
    expect(fixes.matches.length).toBeGreaterThan(0);
    for (const m of fixes.matches) expect(PastFixMatchSchema.safeParse(m).error?.issues ?? []).toEqual([]);

    addIssue('FIN-4', 'Multi-currency conversion API for checkout pricing', 'Currency conversion for prices at checkout, daily exchange rates.', { type: 'Epic', assignee: 'Mo Khan' });
    const related = await mod.findRelatedWorkAction({ text: 'Build a currency conversion service for invoices using daily exchange rates' }, { cloudId: 'cloud-1' });
    expect(related.matches.length).toBeGreaterThan(0);
    for (const m of related.matches) expect(RelatedWorkMatchSchema.safeParse(m).error?.issues ?? []).toEqual([]);
  });

  it('repairs or skips damaged decisions read from storage, and refuses to write malformed ones', async () => {
    await call('loadSamples');
    store.set('decision:DEC-90', { id: 'DEC-90', title: 'Damaged', status: 'weird', rejected: 'not a list' });
    store.set('decision:DEC-91', { id: 'not-an-id', title: 'Broken beyond repair' });
    const ledger = await call('getLedger');
    const ids = ledger.decisions.map((d) => d.id);
    expect(ids).toContain('DEC-90');
    expect(ids).not.toContain('not-an-id');
    expect(ledger.decisions.find((d) => d.id === 'DEC-90')).toMatchObject({ status: 'active', rejected: [] });
    await expect(storeMod.saveDecision({ id: 'DEC-92', title: 'x', status: 'active', rejected: [{ option: '' }] })).rejects.toThrow(/malformed decision: rejected\.0\.option/);
  });

  it('drops malformed decisions found on a page instead of storing them', async () => {
    const { validExtractedDecisions } = await import('../src/contracts/index.ts');
    const { valid, dropped } = validExtractedDecisions([{ kind: 'adr', key: 'adr', title: 'Use Kafka', rejected: [] }, { kind: 'item', title: 42 }]);
    expect(valid).toHaveLength(1);
    expect(dropped).toBe(1);
  });
});

// ---------------------------------------------------------------- shared helpers for the blocks below

const heading = (text) => ({ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text }] });
const para = (text) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const bullets = (items) => ({ type: 'bulletList', content: items.map((t) => ({ type: 'listItem', content: [para(t)] })) });

function addPage(id, title, content, { labels = ['adr'], version = 1, createdAt = '2025-03-04T09:00:00.000Z' } = {}) {
  pages.set(id, {
    id,
    title,
    status: 'current',
    createdAt,
    version: { number: version },
    labels: { results: labels.map((name) => ({ name })) },
    _links: { base: 'https://example.atlassian.net/wiki', webui: `/spaces/ENG/pages/${id}` },
    body: { atlas_doc_format: { value: JSON.stringify({ type: 'doc', version: 1, content }) } },
  });
}

function addAdr(id, { title = 'ADR-012: Feature flag provider', status = 'Accepted', options = ['Unleash - self-hosted', 'LaunchDarkly - SaaS only'], decision = 'Chosen option: "Unleash", because flags must work on-prem.', ...rest } = {}) {
  addPage(id, title, [heading('Status'), para(status), heading('Considered options'), bullets(options), heading('Decision'), para(decision)], rest);
}

const publish = (id) => mod.onPageEvent({ content: { id, type: 'page' } });
const created = (key) => mod.onIssueEvent({ eventType: 'avi:jira:created:issue', issue: { key } });
const updated = (key, ...fields) => mod.onIssueEvent({ eventType: 'avi:jira:updated:issue', issue: { key }, changelog: { items: fields.map((field) => ({ field })) } });
const inPanel = (key) => call('getIssueView', {}, { extension: { issue: { key } } });

/** Deliver every queued event to the worker. */
async function runQueue(limit = 200) {
  for (let i = 0; queued.length && i < limit; i++) await mod.scanWorker(queued.shift());
}

describe('Imported decisions keep what people changed in the ledger', () => {
  const only = async () => (await call('getLedger')).decisions[0];

  it('keeps the review date, scope and decided date when the page is edited', async () => {
    addAdr('501');
    await publish('501');
    const d = await only();
    expect(d.decidedAt).toBe('2025-03-04'); // when the page was written, not when it was imported
    await call('updateDecision', { id: d.id, patch: { reviewBy: '2027-06-30', scope: { projectKeys: 'MOB' } } });

    addAdr('501', { decision: 'Chosen option: "Unleash", because flags must work on-prem and offline.', version: 2 });
    await publish('501');
    const after = await only();
    expect(after.rationale).toMatch(/offline/);
    expect(after).toMatchObject({ reviewBy: '2027-06-30', decidedAt: '2025-03-04', scope: { projectKeys: ['MOB'] } });
  });

  it('does not undo an edit, an acceptance or a deprecation when the page has not changed', async () => {
    addAdr('502', { status: 'Proposed' });
    await publish('502');
    const d = await only();
    await call('acceptProposal', { id: d.id });
    await call('updateDecision', { id: d.id, patch: { title: 'Feature flags with Unleash' } });
    await publish('502');
    expect(await only()).toMatchObject({ status: 'active', title: 'Feature flags with Unleash' });

    await call('updateDecision', { id: d.id, patch: { status: 'deprecated' } });
    const version = store.get('meta:ledger').version;
    await publish('502');
    expect((await only()).status).toBe('deprecated');
    expect(store.get('meta:ledger').version).toBe(version); // and nothing is re-saved for no reason
  });

  it('does not bring back a deleted decision, unless someone imports the page on purpose', async () => {
    addAdr('503');
    await publish('503');
    await call('deleteDecision', { id: (await only()).id });
    await publish('503');
    await mod.dailySync();
    expect((await call('getLedger')).decisions).toHaveLength(0);
    await call('importPage', { pageId: '503' });
    expect((await call('getLedger')).decisions).toHaveLength(1);
  });

  it('links "Superseded by ADR 14" once and then leaves both decisions alone', async () => {
    addAdr('504', { title: 'ADR-014: Flags, second attempt', options: ['Flagsmith - open source', 'Unleash - too slow'], decision: 'Chosen option: "Flagsmith", because it is faster.' });
    await publish('504');
    addAdr('505', { title: 'ADR-012: Feature flag provider', status: 'Superseded by ADR 14' });
    await publish('505');
    const old = (await call('getLedger')).decisions.find((d) => d.chosen === 'Unleash');
    expect(old.status).toBe('superseded');
    expect(old.supersededBy).toBeTruthy();
    const version = store.get('meta:ledger').version;
    await publish('505');
    expect(store.get('meta:ledger').version).toBe(version);
  });

  it('does not record the options of a page that has not decided yet', async () => {
    addAdr('506', { status: 'Accepted', decision: 'TBD' });
    await publish('506');
    expect((await call('getLedger')).decisions).toHaveLength(0);
  });
});

describe('Nobody learns about issues they cannot open', () => {
  async function secretConflict() {
    await call('loadSamples');
    addIssue('SEC-1', 'Migrate customer login to Firebase Auth', 'Secret acquisition: move the login flow to Firebase Auth.');
    addIssue('LOG-1', 'Migrate partner login to Firebase Auth', 'Move the partner login flow to Firebase Auth.');
    await created('SEC-1');
    await created('LOG-1');
    hiddenFromUser.add('SEC-1');
  }

  it('leaves them out of the ledger, its activity and a decision’s details', async () => {
    await secretConflict();
    const ledger = await call('getLedger');
    expect(ledger.conflicts.map((c) => c.id)).toEqual(['LOG-1']);
    expect(ledger.stats.openConflicts).toBe(1);
    expect(JSON.stringify(ledger)).not.toMatch(/SEC-1/);
    const id = ledger.conflicts[0].findings[0].decisionId;
    expect(ledger.decisions.find((d) => d.id === id).usage.conflicts).toBe(1);
    expect(JSON.stringify(await call('getDecisionDetail', { id }))).not.toMatch(/SEC-1/);
  });

  it('refuses to check, list or acknowledge them through Rovo, MCP or the panel', async () => {
    await secretConflict();
    const check = await mod.checkAgainstDecisionsAction({ issueKey: 'SEC-1' }, {});
    expect(check.findings).toEqual([]);
    expect(check.summary).toMatch(/SEC-1/);
    expect(JSON.stringify(check)).not.toMatch(/acquisition|Firebase/);
    const list = await mod.listConflictsAction({});
    expect(list.issues.map((i) => i.issueKey)).toEqual(['LOG-1']);
    // the panel answers for the issue it is on, whatever the request says
    const view = await call('getIssueView', { issueKey: 'SEC-1' }, { extension: { issue: { key: 'LOG-1' } } });
    expect(view.issueKey).toBe('LOG-1');
    expect(await call('acknowledgeFinding', { kind: 'issue', id: 'SEC-1', decisionId: 'DEC-1', note: 'x' })).toMatchObject({ ok: false });
    expect(store.get('check:issue:SEC-1').acknowledged).toEqual({});
  });
});

describe('Conflicts follow the issue and the decision', () => {
  it('closes a conflict when its issue is done, and reopens it with the issue', async () => {
    await call('loadSamples');
    addIssue('LOG-30', 'Migrate customer login to Firebase Auth', 'Move the login flow to Firebase Auth.');
    await created('LOG-30');
    expect((await call('getLedger')).stats.openConflicts).toBe(1);

    addIssue('LOG-30', 'Migrate customer login to Firebase Auth', 'Move the login flow to Firebase Auth.', { done: true });
    await updated('LOG-30', 'status');
    const ledger = await call('getLedger');
    expect(ledger.stats.openConflicts).toBe(0);
    expect(ledger.decisions.every((d) => d.usage.conflicts === 0)).toBe(true);
    expect(JSON.stringify(commentUpdates.at(-1).body)).toContain('the issue is done');
    expect((await mod.listConflictsAction({})).issues).toEqual([]);

    addIssue('LOG-30', 'Migrate customer login to Firebase Auth', 'Move the login flow to Firebase Auth.');
    await updated('LOG-30', 'status');
    expect((await call('getLedger')).stats.openConflicts).toBe(1);
    expect(comments).toHaveLength(1);
  });

  it('re-checks the issues a decision flagged when it is replaced', async () => {
    await call('loadSamples');
    addIssue('LOG-31', 'Migrate customer login to Firebase Auth', 'Move the login flow to Firebase Auth.');
    await created('LOG-31');
    const id = store.get('check:issue:LOG-31').findings[0].decisionId;
    await call('updateDecision', { id, patch: { status: 'deprecated' } });
    expect((await call('getLedger')).stats.openConflicts).toBe(0); // at once
    await runQueue();
    expect(issueProperties.get(`${issues.get('LOG-31').id}:precedent`).verdict).not.toBe('conflict');
    expect(JSON.stringify(commentUpdates.at(-1).body)).toContain('no longer in force');
  });

  it('lists every open conflict, however many issues have been checked', async () => {
    await call('loadSamples');
    for (let i = 0; i < 2100; i++) store.set(`check:issue:AAA-${i}`, { kind: 'issue', id: `AAA-${i}`, title: 'x', findings: [], checkedAt: '2026-12-01' });
    addIssue('ZED-1', 'Migrate customer login to Firebase Auth', 'Move the login flow to Firebase Auth.');
    await created('ZED-1');
    const ledger = await call('getLedger');
    expect(ledger.conflicts.map((c) => c.id)).toEqual(['ZED-1']);
    expect(ledger.stats.checkedMore).toBe(true);
    expect((await mod.listConflictsAction({})).issues.map((i) => i.issueKey)).toEqual(['ZED-1']);
  });

  it('tries the comment again after Jira refused it', async () => {
    await call('loadSamples');
    addIssue('LOG-32', 'Migrate customer login to Firebase Auth', 'Move the login flow to Firebase Auth.');
    failCommentOnce = true;
    await created('LOG-32');
    expect(comments).toHaveLength(0);
    addIssue('LOG-32', 'Migrate customer login to Firebase Auth now', 'Move the login flow to Firebase Auth.');
    await updated('LOG-32', 'summary');
    expect(comments).toHaveLength(1);
  });

  it('keeps a decision’s limits and topics when it is replaced', async () => {
    const first = await call('createDecision', { chosen: 'Snowplow', rejected: 'Mixpanel - privacy', tags: 'analytics', scope: { projectKeys: 'MOB' } });
    addIssue('MOB-9', 'Add Mixpanel to the onboarding funnel', 'Funnel analytics.');
    await inPanel('MOB-9');
    const proposal = await call('proposeChange', { decisionId: first.decision.id, issueKey: 'MOB-9', chosen: 'PostHog', rationale: 'self-hosted' });
    const accepted = await call('acceptProposal', { id: proposal.decision.id });
    expect(accepted.decision).toMatchObject({ tags: ['analytics'], scope: { projectKeys: ['MOB'] } });
    const viaRovo = await mod.supersedeDecisionAction({ decisionId: accepted.decision.id, chosen: 'Matomo', rationale: 'cheaper' }, {});
    expect((await call('getDecisionDetail', { id: viaRovo.decision.id })).decision).toMatchObject({ tags: ['analytics'], scope: { projectKeys: ['MOB'] } });
  });
});

describe('Editing a decision', () => {
  it('saving a sample decision unchanged does not invent rejected options', async () => {
    await call('loadSamples');
    const d = (await call('getLedger')).decisions.find((x) => x.rejected.some((r) => r.reason.includes(';')));
    const lines = d.rejected.map((r) => `${r.option} - ${r.reason}`).join('\n'); // what the form sends
    await call('updateDecision', { id: d.id, patch: { rejected: lines } });
    expect((await call('getDecisionDetail', { id: d.id })).decision.rejected).toEqual(d.rejected);
  });

  it('can clear the review date, and says so when a date is not a date', async () => {
    const { decision } = await call('createDecision', { chosen: 'Kafka', rejected: 'RabbitMQ - no replay', reviewBy: '2027-01-31' });
    expect(await call('updateDecision', { id: decision.id, patch: { reviewBy: 'next spring' } })).toMatchObject({ ok: false });
    await call('updateDecision', { id: decision.id, patch: { reviewBy: '' } });
    expect((await call('getDecisionDetail', { id: decision.id })).decision.reviewBy).toBeNull();
  });

  it('forgets the replacement when a superseded decision is reactivated', async () => {
    await call('loadSamples');
    const old = (await call('getLedger')).decisions.find((d) => d.status === 'superseded');
    await call('updateDecision', { id: old.id, patch: { status: 'active' } });
    expect((await call('getDecisionDetail', { id: old.id })).decision).toMatchObject({ status: 'active', supersededBy: null });
  });

  it('drops a source that is not a web address, so it can never break the comment', async () => {
    const res = await mod.recordDecisionAction({ chosen: 'Keycloak', rejected: 'Firebase Auth - no self-hosting', sourceUrl: 'the Slack thread' }, {});
    expect(res.decision.source).toBeNull();
  });
});

describe('Who counts as an administrator', () => {
  it('never shares one person’s answer with callers it cannot identify', async () => {
    await call('loadSamples');
    await call('saveSettings', { governanceMode: 'admins-only' });
    const asAdmin = await mod.recordDecisionAction({ chosen: 'Temporal', rejected: 'Airflow - DAGs only' }, {});
    expect(asAdmin.decision.status).toBe('active');
    adminUser = false;
    const other = await mod.recordDecisionAction({ chosen: 'Camunda', rejected: 'Airflow - DAGs only' }, {});
    expect(other.decision.status).toBe('proposed');
  });
});

describe('Fixed before?, with a long history', () => {
  it('finds a reopening past the first hundred changes', async () => {
    const { getIssueChangelog } = await import('../src/services/atlassian.js');
    const noise = Array.from({ length: 130 }, (_, i) => ({ created: `2026-01-01T00:00:${String(i % 60).padStart(2, '0')}.000Z`, items: [{ field: 'labels' }] }));
    changelogs.set('APP-90', [...noise, { created: '2026-08-01T00:00:00.000Z', items: [{ field: 'status', from: '3', to: '4', fromString: 'Done', toString: 'Reopened' }] }]);
    expect(await getIssueChangelog('APP-90')).toHaveLength(1);
  });
});
