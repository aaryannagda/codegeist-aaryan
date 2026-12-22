// Thin REST clients for Jira and Confluence, used from triggers (asApp) and resolvers.

import api, { route } from '@forge/api';
import { adfToText, parseAdf } from '../engine/adf.js';
import { getCachedMeta, getMeta, setCachedMeta, setMeta } from '../store/index.js';

const WEEK = 7 * 86400e3;
const requester = (asUser) => (asUser ? api.asUser() : api.asApp());

async function json(res, what) {
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    const err = new Error(`${what} failed: ${res.status} ${body.slice(0, 300)}`);
    err.status = res.status;
    // rate limited: how long Atlassian asks us to wait, in seconds
    const retryAfter = Number(res.headers?.get?.('retry-after'));
    if (res.status === 429) err.retryAfter = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 10;
    throw err;
  }
  if (res.status === 204) return null;
  // some writes (issue properties, issue links) succeed with 200 or 201 and an empty body
  const body = await res.text();
  return body ? JSON.parse(body) : null;
}

// ---------------------------------------------------------------- site

export async function siteBaseUrl() {
  const cached = await getMeta('site');
  if (cached) return cached;
  try {
    const info = await json(await api.asApp().requestJira(route`/rest/api/3/serverInfo`), 'serverInfo');
    if (info?.baseUrl) {
      await setMeta('site', info.baseUrl);
      return info.baseUrl;
    }
  } catch (e) {
    console.warn('serverInfo unavailable', e.message);
  }
  return '';
}

// ---------------------------------------------------------------- Jira

const ISSUE_FIELDS = 'summary,description,labels,components,issuetype,project,status,updated,assignee';
// what "Fixed before?" and "Related work" need on top
export const DETAIL_FIELDS = `${ISSUE_FIELDS},created,resolutiondate,resolution,reporter,issuelinks,parent`;

const person = (u) => (u ? { accountId: u.accountId, name: u.displayName || '' } : null);

export function toIssue(raw, base = '') {
  const f = raw.fields || {};
  const description = f.description ? (typeof f.description === 'string' ? f.description : adfToText(f.description)) : '';
  const issue = {
    id: raw.id,
    key: raw.key,
    summary: f.summary || '',
    description: description.trim(),
    labels: f.labels || [],
    components: (f.components || []).map((c) => c.name),
    issueType: f.issuetype?.name || '',
    project: f.project?.key || '',
    projectId: f.project?.id ? String(f.project.id) : '',
    projectName: f.project?.name || '',
    status: f.status?.name || '',
    statusCategory: f.status?.statusCategory?.key || '',
    url: base ? `${base}/browse/${raw.key}` : '',
  };
  // optional fields, present only when requested
  if (f.updated) issue.updated = f.updated;
  if (f.created) issue.created = f.created;
  if (f.resolutiondate) issue.resolved = f.resolutiondate;
  if (f.resolution) issue.resolution = f.resolution.name;
  if ('assignee' in f) issue.assignee = person(f.assignee);
  if ('reporter' in f) issue.reporter = person(f.reporter);
  if (f.parent) issue.parentKey = f.parent.key;
  if (f.issuelinks) {
    issue.links = f.issuelinks.map((l) => ({
      type: l.type?.name || '',
      direction: l.inwardIssue ? 'inward' : 'outward',
      label: l.inwardIssue ? l.type?.inward || '' : l.type?.outward || '',
      key: (l.inwardIssue || l.outwardIssue)?.key,
    }));
  }
  // the Atlassian Team field, once teamFieldId() has found it on this site
  const team = knownTeamField && f[knownTeamField];
  if (team) issue.team = team.name || team.title || '';
  return issue;
}

let knownTeamField = null;

export async function getIssue(key, { asUser = false, fields = ISSUE_FIELDS } = {}) {
  const raw = await json(await requester(asUser).requestJira(route`/rest/api/3/issue/${key}?fields=${fields}`), `get issue ${key}`);
  return toIssue(raw, await siteBaseUrl());
}

/**
 * One page of a JQL search, for callers that work in batches (the scan queue).
 * @returns {Promise<{issues: object[], nextPageToken?: string}>}
 */
export async function searchIssuesPage(jql, { max = 50, fields = ISSUE_FIELDS, asUser = false, nextPageToken } = {}) {
  const base = await siteBaseUrl();
  const params = new URLSearchParams({ jql, fields, maxResults: String(Math.min(50, max)) });
  if (nextPageToken) params.set('nextPageToken', nextPageToken);
  const res = await json(await requester(asUser).requestJira(route`/rest/api/3/search/jql?${params}`), 'issue search');
  return { issues: (res.issues || []).map((i) => toIssue(i, base)), nextPageToken: res.nextPageToken };
}

export async function searchIssues(jql, max = 50, { fields = ISSUE_FIELDS, asUser = false } = {}) {
  const out = [];
  let nextPageToken;
  do {
    const page = await searchIssuesPage(jql, { max: max - out.length, fields, asUser, nextPageToken });
    out.push(...page.issues);
    nextPageToken = page.nextPageToken;
  } while (nextPageToken && out.length < max);
  return out;
}

/** Approximate number of issues a JQL matches (for progress bars); null if unavailable. */
export async function approximateCount(jql) {
  try {
    const res = await json(
      await api.asApp().requestJira(route`/rest/api/3/search/approximate-count`, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ jql: jql.split(/ ORDER BY /i)[0] }),
      }),
      'issue count'
    );
    return typeof res?.count === 'number' ? res.count : null;
  } catch {
    return null;
  }
}

/** Search as the signed-in user, so only issues they can see come back. */
export function searchIssuesAsUser(jql, max = 50, fields = DETAIL_FIELDS) {
  return searchIssues(jql, max, { fields, asUser: true });
}

/** The issues among `keys` that the viewer can open, in one JQL call. */
export async function visibleIssues(keys, { asUser = true, fields = DETAIL_FIELDS } = {}) {
  const clean = [...new Set((keys || []).filter((k) => /^[A-Z][A-Z0-9_]+-\d+$/.test(k)))];
  if (!clean.length) return [];
  try {
    return await searchIssues(`key in (${clean.join(',')})`, clean.length, { fields, asUser });
  } catch (e) {
    // a key that was deleted or moved fails the whole JQL: fall back to one call each
    if (e.status !== 400) throw e;
    const one = await Promise.allSettled(clean.map((k) => getIssue(k, { asUser, fields })));
    return one.filter((r) => r.status === 'fulfilled').map((r) => r.value);
  }
}

export async function addIssueComment(key, adfBody, { asUser = false } = {}) {
  return json(
    await requester(asUser).requestJira(route`/rest/api/3/issue/${key}/comment`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: adfBody }),
    }),
    `comment on ${key}`
  );
}

/**
 * Write an issue entity property (as the app). Precedent keeps its verdict in the `precedent`
 * property, which the jira:entityProperty module indexes for JQL and Jira Automation.
 */
export async function setIssueProperty(issueIdOrKey, propertyKey, value) {
  return json(
    await api.asApp().requestJira(route`/rest/api/3/issue/${issueIdOrKey}/properties/${propertyKey}`, {
      method: 'PUT',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(value),
    }),
    `set property ${propertyKey} on ${issueIdOrKey}`
  );
}

/** Issue types a project accepts, for creating review tasks: [{id, name, subtask}]. */
export async function projectIssueTypes(projectKey) {
  const res = await json(await api.asApp().requestJira(route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes`), `issue types of ${projectKey}`);
  return (res?.issueTypes || res?.values || []).map((t) => ({ id: String(t.id), name: t.name, subtask: Boolean(t.subtask) }));
}

/**
 * Create a Jira issue as the app.
 * @returns {Promise<{id: string, key: string}>}
 */
export async function createIssue(fields) {
  return json(
    await api.asApp().requestJira(route`/rest/api/3/issue`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields }),
    }),
    'create issue'
  );
}

/** Rewrite a comment Precedent left earlier (self-healing comments). */
export async function updateIssueComment(key, commentId, adfBody) {
  return json(
    await api.asApp().requestJira(route`/rest/api/3/issue/${key}/comment/${commentId}`, {
      method: 'PUT',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: adfBody }),
    }),
    `update comment ${commentId} on ${key}`
  );
}

/** Status transitions of an issue, oldest first: [{at, from, to, fromId, toId}]. */
export async function getIssueChangelog(key, { asUser = false } = {}) {
  const res = await json(await requester(asUser).requestJira(route`/rest/api/3/issue/${key}/changelog?maxResults=100`), `changelog ${key}`);
  const out = [];
  for (const h of res.values || []) {
    for (const item of h.items || []) {
      if (item.field !== 'status') continue;
      out.push({ at: h.created, from: item.fromString, to: item.toString, fromId: item.from, toId: item.to });
    }
  }
  return out.sort((a, b) => String(a.at).localeCompare(String(b.at)));
}

/** Status id -> category key ('new' | 'indeterminate' | 'done'), cached for a week. */
export async function statusCategories() {
  const cached = await getCachedMeta('statuses', WEEK);
  if (cached) return cached;
  try {
    const list = await json(await api.asApp().requestJira(route`/rest/api/3/status`), 'statuses');
    const map = Object.fromEntries((list || []).map((st) => [String(st.id), st.statusCategory?.key || '']));
    return setCachedMeta('statuses', map);
  } catch (e) {
    console.warn('status list unavailable', e.message);
    return {};
  }
}

/** The id of the Atlassian "Team" custom field on this site, cached for a week (null if none). */
export async function teamFieldId() {
  const cached = await getCachedMeta('teamField', WEEK);
  if (cached !== null && cached !== undefined) {
    knownTeamField = cached || null;
    return knownTeamField;
  }
  try {
    const fields = await json(await api.asApp().requestJira(route`/rest/api/3/field`), 'fields');
    const team = (fields || []).find((f) => /atlassian-team/.test(f.schema?.custom || '')) || (fields || []).find((f) => f.custom && f.name === 'Team');
    await setCachedMeta('teamField', team?.id || '');
    knownTeamField = team?.id || null;
    return knownTeamField;
  } catch (e) {
    console.warn('field list unavailable', e.message);
    return null;
  }
}

/** "Relates to" link between two issues, as the user who clicked. */
export async function linkIssuesAsUser(fromKey, toKey, type = 'Relates') {
  return json(
    await api.asUser().requestJira(route`/rest/api/3/issueLink`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: { name: type }, inwardIssue: { key: fromKey }, outwardIssue: { key: toKey } }),
    }),
    `link ${fromKey} to ${toKey}`
  );
}

/**
 * Does the signed-in user hold any of these Jira permissions? Project permissions asked
 * without a project answer "in at least one project".
 */
export async function myPermissions(keys = ['ADMINISTER', 'ADMINISTER_PROJECTS']) {
  const params = new URLSearchParams({ permissions: keys.join(',') });
  const res = await json(await api.asUser().requestJira(route`/rest/api/3/mypermissions?${params}`), 'my permissions');
  return Object.fromEntries(keys.map((k) => [k, Boolean(res.permissions?.[k]?.havePermission)]));
}

// ---------------------------------------------------------------- Confluence

export async function getPage(id, { asUser = false } = {}) {
  const requester = asUser ? api.asUser() : api.asApp();
  const page = await json(
    await requester.requestConfluence(route`/wiki/api/v2/pages/${id}?body-format=atlas_doc_format&include-labels=true`),
    `get page ${id}`
  );
  const doc = parseAdf(page.body?.atlas_doc_format?.value);
  const labels = (page.labels?.results || []).map((l) => l.name);
  const base = page._links?.base || (await siteBaseUrl()).replace(/\/$/, '') + '/wiki';
  return {
    id: String(page.id),
    title: page.title || '',
    spaceId: page.spaceId,
    status: page.status,
    version: page.version?.number,
    authorId: page.authorId,
    ownerId: page.ownerId,
    labels,
    doc,
    text: doc ? adfToText(doc) : '',
    url: page._links?.webui ? `${base}${page._links.webui}` : '',
  };
}

/** Pages carrying any of the given labels (CQL search), newest first. */
export async function findLabelledPages(labels, max = 50) {
  if (!labels?.length) return [];
  const cql = `type = page AND label in (${labels.map((l) => `"${l.replace(/"/g, '')}"`).join(',')}) ORDER BY lastmodified DESC`;
  const params = new URLSearchParams({ cql, limit: String(Math.min(max, 50)) });
  const res = await json(await api.asApp().requestConfluence(route`/wiki/rest/api/content/search?${params}`), 'CQL search');
  return (res.results || []).map((r) => ({ id: String(r.id), title: r.title }));
}

/**
 * Pages matching a CQL query, with space and last-modified details.
 * @returns {Promise<{id: string, title: string, spaceKey: string, spaceName: string, url: string, lastModified: string, excerpt: string}[]>}
 */
export async function searchPages(cql, { max = 25, asUser = false } = {}) {
  const params = new URLSearchParams({ cql, limit: String(Math.min(max, 50)), expand: 'space,version,history' });
  const res = await json(await requester(asUser).requestConfluence(route`/wiki/rest/api/content/search?${params}`), 'CQL search');
  const base = res._links?.base || `${(await siteBaseUrl()).replace(/\/$/, '')}/wiki`;
  return (res.results || []).map((r) => ({
    id: String(r.id),
    title: r.title || '',
    spaceKey: r.space?.key || '',
    spaceName: r.space?.name || '',
    url: r._links?.webui ? `${base}${r._links.webui}` : '',
    lastModified: r.version?.when || r.history?.lastUpdated?.when || '',
    authorId: r.history?.createdBy?.accountId || null,
  }));
}

/**
 * Confluence content search (CQL) with excerpts and spaces in one call.
 * @returns {Promise<{id: string, title: string, spaceKey: string, spaceName: string, url: string, excerpt: string, lastModified: string}[]>}
 */
export async function searchConfluence(cql, { max = 25, asUser = false } = {}) {
  const params = new URLSearchParams({ cql, limit: String(Math.min(max, 50)), excerpt: 'indexed', expand: 'content.space' });
  const res = await json(await requester(asUser).requestConfluence(route`/wiki/rest/api/search?${params}`), 'Confluence search');
  const base = res._links?.base || `${(await siteBaseUrl()).replace(/\/$/, '')}/wiki`;
  return (res.results || [])
    .filter((r) => r.content?.id && (r.content.type || 'page') === 'page')
    .map((r) => ({
      id: String(r.content.id),
      title: r.content.title || r.title || '',
      spaceKey: r.content.space?.key || '',
      spaceId: r.content.space?.id ? String(r.content.space.id) : '',
      spaceName: r.content.space?.name || r.resultGlobalContainer?.title || '',
      url: r.url ? `${base}${r.url}` : r.content._links?.webui ? `${base}${r.content._links.webui}` : '',
      excerpt: String(r.excerpt || '').replace(/@@@(?:end)?hl@@@/g, '').replace(/\s+/g, ' ').trim(),
      lastModified: r.lastModified || '',
    }));
}

/** A project's lead, as the user (owner of last resort for related work). */
export async function projectLead(key, { asUser = true } = {}) {
  try {
    const p = await json(await requester(asUser).requestJira(route`/rest/api/3/project/${key}`), `project ${key}`);
    return p.lead ? { accountId: p.lead.accountId, name: p.lead.displayName || '' } : null;
  } catch {
    return null;
  }
}

/**
 * One page of a CQL content search, for the import queue.
 * @returns {Promise<{pages: {id: string, title: string}[], cursor: string|null}>}
 */
export async function searchPagesPage(cql, { limit = 25, cursor = null } = {}) {
  const params = new URLSearchParams({ cql, limit: String(Math.min(limit, 50)) });
  if (cursor) params.set('cursor', cursor);
  const res = await json(await api.asApp().requestConfluence(route`/wiki/rest/api/content/search?${params}`), 'CQL search');
  const next = res._links?.next ? new URLSearchParams(String(res._links.next).split('?')[1] || '').get('cursor') : null;
  return { pages: (res.results || []).map((r) => ({ id: String(r.id), title: r.title })), cursor: next };
}

/** Pages containing inline decisions created recently (the editor's /decision items). */
export async function findRecentPages(days = 90, max = 50) {
  const cql = `type = page AND lastmodified >= now("-${Number(days) || 90}d") ORDER BY lastmodified DESC`;
  const params = new URLSearchParams({ cql, limit: String(Math.min(max, 50)) });
  const res = await json(await api.asApp().requestConfluence(route`/wiki/rest/api/content/search?${params}`), 'CQL search');
  return (res.results || []).map((r) => ({ id: String(r.id), title: r.title }));
}

// ---------------------------------------------------------------- Confluence connection

let confluenceProbe = { at: 0, value: null };

/** Tests only: forget the cached answer. */
export function resetConfluenceProbe() {
  confluenceProbe = { at: 0, value: null };
}

/**
 * Can Precedent reach Confluence on this site? Confluence is optional for the app and the
 * install dialog leaves it unticked, so the Jira ledger asks before offering Confluence features.
 * @returns {Promise<{connected: boolean|null, status?: number}>} null = could not tell (rate limit, outage)
 */
export async function confluenceStatus() {
  const now = Date.now();
  const ttl = confluenceProbe.value?.connected === true ? 60 * 60e3 : 2 * 60e3;
  if (confluenceProbe.value && now - confluenceProbe.at < ttl) return confluenceProbe.value;
  let value;
  try {
    const res = await api.asApp().requestConfluence(route`/wiki/api/v2/pages?limit=1`);
    if (res.ok) value = { connected: true };
    else if ([401, 403, 404].includes(res.status)) value = { connected: false, status: res.status };
    else value = { connected: null, status: res.status };
  } catch (e) {
    console.warn('Confluence probe failed', e.message);
    value = { connected: false };
  }
  confluenceProbe = { at: now, value };
  return value;
}
