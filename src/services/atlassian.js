// Thin REST clients for Jira and Confluence, used from triggers (asApp) and resolvers.

import api, { route } from '@forge/api';
import { adfToText, parseAdf } from '../engine/adf.js';
import { getMeta, setMeta } from '../store/index.js';

async function json(res, what) {
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    const err = new Error(`${what} failed: ${res.status} ${body.slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
  return res.status === 204 ? null : res.json();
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

export function toIssue(raw, base = '') {
  const f = raw.fields || {};
  const description = f.description ? (typeof f.description === 'string' ? f.description : adfToText(f.description)) : '';
  return {
    id: raw.id,
    key: raw.key,
    summary: f.summary || '',
    description: description.trim(),
    labels: f.labels || [],
    components: (f.components || []).map((c) => c.name),
    issueType: f.issuetype?.name || '',
    project: f.project?.key || '',
    status: f.status?.name || '',
    statusCategory: f.status?.statusCategory?.key || '',
    url: base ? `${base}/browse/${raw.key}` : '',
  };
}

export async function getIssue(key, { asUser = false } = {}) {
  const requester = asUser ? api.asUser() : api.asApp();
  const raw = await json(await requester.requestJira(route`/rest/api/3/issue/${key}?fields=${ISSUE_FIELDS}`), `get issue ${key}`);
  return toIssue(raw, await siteBaseUrl());
}

export async function searchIssues(jql, max = 50) {
  const base = await siteBaseUrl();
  const out = [];
  let nextPageToken;
  do {
    const params = new URLSearchParams({ jql, fields: ISSUE_FIELDS, maxResults: String(Math.min(50, max - out.length)) });
    if (nextPageToken) params.set('nextPageToken', nextPageToken);
    const res = await json(await api.asApp().requestJira(route`/rest/api/3/search/jql?${params}`), 'issue search');
    out.push(...(res.issues || []).map((i) => toIssue(i, base)));
    nextPageToken = res.nextPageToken;
  } while (nextPageToken && out.length < max);
  return out;
}

export async function addIssueComment(key, adfBody) {
  return json(
    await api.asApp().requestJira(route`/rest/api/3/issue/${key}/comment`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: adfBody }),
    }),
    `comment on ${key}`
  );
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
