// Teamwork Graph (Forge Preview) lookups. Two questions Precedent asks the graph:
//   1. "Is code already moving?"   pull requests linked to the conflicting Jira work item
//   2. "Who do I talk to?"         owners/contributors of the Confluence page a decision came from
// Every call is best-effort: a missing scope or a Preview schema change yields an empty answer
// and a reason, never an error in the UI.

import api from '@forge/api';

const PRS_QUERY = `query precedent_linkedPullRequests($id: ID!) {
  jiraWorkItemLinkedExternalPullRequests(id: $id, first: 10) {
    edges {
      node {
        __typename
        ... on ExternalPullRequest { id title displayId url status lastUpdatedAt }
      }
    }
  }
}`;

const PEOPLE_QUERY = `query precedent_pagePeople($id: ID!) {
  owners: confluencePageOwners(id: $id, first: 5) {
    edges { node { __typename ... on AtlassianUser { id accountId name } } }
  }
  contributors: confluencePageContributors(id: $id, first: 10) {
    edges { node { __typename ... on AtlassianUser { id accountId name } } }
  }
}`;

export function issueAri(cloudId, issueId) {
  return `ari:cloud:jira:${cloudId}:issue/${issueId}`;
}

export function pageAri(cloudId, pageId) {
  return `ari:cloud:confluence:${cloudId}:page/${pageId}`;
}

async function run(query, variables) {
  if (typeof api.asUser !== 'function' || typeof api.asUser().requestTeamworkGraph !== 'function') {
    return { data: null, unavailable: 'Teamwork Graph API is not available in this Forge runtime' };
  }
  try {
    const res = await api.asUser().requestTeamworkGraph(query, variables);
    const body = await res.json();
    if (body.errors?.length) {
      console.warn('TWG errors', JSON.stringify(body.errors).slice(0, 500));
      return { data: body.data || null, unavailable: body.errors[0].message };
    }
    return { data: body.data };
  } catch (e) {
    console.warn('TWG request failed', e.message);
    return { data: null, unavailable: e.message };
  }
}

const nodes = (conn) => (conn?.edges || []).map((e) => e.node).filter(Boolean);

export async function linkedPullRequests(cloudId, issueId) {
  if (!cloudId || !issueId) return { items: [], unavailable: 'missing ids' };
  const { data, unavailable } = await run(PRS_QUERY, { id: issueAri(cloudId, issueId) });
  const items = nodes(data?.jiraWorkItemLinkedExternalPullRequests)
    .filter((n) => n.__typename === 'ExternalPullRequest')
    .map((n) => ({ title: n.title, displayId: n.displayId, url: n.url, status: n.status, updatedAt: n.lastUpdatedAt }));
  return { items, unavailable: items.length ? null : unavailable || null };
}

export async function pagePeople(cloudId, pageId) {
  if (!cloudId || !pageId) return { owners: [], contributors: [], unavailable: 'missing ids' };
  const { data, unavailable } = await run(PEOPLE_QUERY, { id: pageAri(cloudId, pageId) });
  const toUser = (n) => ({ accountId: n.accountId, name: n.name });
  const owners = nodes(data?.owners).filter((n) => n.__typename === 'AtlassianUser').map(toUser);
  const seen = new Set(owners.map((o) => o.accountId));
  const contributors = nodes(data?.contributors)
    .filter((n) => n.__typename === 'AtlassianUser' && !seen.has(n.accountId))
    .map(toUser);
  return { owners, contributors, unavailable: owners.length || contributors.length ? null : unavailable || null };
}
