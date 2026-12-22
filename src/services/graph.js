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

// Richer context (v3 scopes: read:graph:team:atlassian, read:graph:project:jira,
// read:graph:space:confluence, read:graph:goal:atlassian, read:graph:goal-update:atlassian,
// read:graph:deployment:external, read:graph:build:external). A scope the admin has not granted
// does not fail the query: the graph just leaves that data out.

const TEAMS_QUERY = `query precedent_spaceTeams($id: ID!) {
  atlassianTeamsBySpace(spaceAri: $id, first: 5) {
    edges { node { __typename ... on AtlassianTeam { id displayName profileUrl } } }
  }
}`;

const GOALS_QUERY = `query precedent_workItemGoals($id: ID!) {
  jiraWorkItemGoals(id: $id, first: 5) {
    edges { node { __typename ... on AtlassianGoal { id key name url archived dueDateEndedAt } } }
  }
}`;

// `state` is an enum on one type and a string on the other: without aliases the graph rejects the
// whole query (FieldsConflict)
const ARTIFACTS_QUERY = `query precedent_devArtifacts($id: ID!) {
  jiraWorkItemDevelopmentArtifacts(id: $id, first: 25) {
    edges {
      node {
        __typename
        ... on ExternalDeployment { id displayName url deploymentState: state lastUpdatedAt environment { displayName type } }
        ... on ExternalBuild { id displayName url buildState: state lastUpdatedAt }
      }
    }
  }
}`;

export function issueAri(cloudId, issueId) {
  return `ari:cloud:jira:${cloudId}:issue/${issueId}`;
}

export function pageAri(cloudId, pageId) {
  return `ari:cloud:confluence:${cloudId}:page/${pageId}`;
}

/** A Jira project ("space" in the graph) or a Confluence space. */
export function spaceAri(cloudId, kind, id) {
  return kind === 'confluence' ? `ari:cloud:confluence:${cloudId}:space/${id}` : `ari:cloud:jira:${cloudId}:project/${id}`;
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

/**
 * Atlassian teams linked to a Jira project or Confluence space.
 * @param {'jira'|'confluence'} kind
 * @returns {Promise<{items: {id: string, name: string, url: string|null}[], unavailable: string|null}>}
 */
export async function spaceTeams(cloudId, kind, id) {
  if (!cloudId || !id) return { items: [], unavailable: 'missing ids' };
  const { data, unavailable } = await run(TEAMS_QUERY, { id: spaceAri(cloudId, kind, id) });
  const items = nodes(data?.atlassianTeamsBySpace)
    .filter((n) => n.__typename === 'AtlassianTeam' && n.displayName)
    .map((n) => ({ id: n.id, name: n.displayName, url: n.profileUrl || null }));
  return { items, unavailable: items.length ? null : unavailable || null };
}

const AT_RISK = new Set(['AT_RISK', 'OFF_TRACK']);

/**
 * Goals a Jira work item contributes to, each with its latest status update.
 * @returns {Promise<{items: {id: string, key: string, name: string, url: string|null, state: string|null, score: number|null, atRisk: boolean, due: string|null}[], unavailable: string|null}>}
 */
export async function workItemGoals(cloudId, issueId) {
  if (!cloudId || !issueId) return { items: [], unavailable: 'missing ids' };
  const { data, unavailable } = await run(GOALS_QUERY, { id: issueAri(cloudId, issueId) });
  const goals = nodes(data?.jiraWorkItemGoals)
    .filter((n) => n.__typename === 'AtlassianGoal' && !n.archived)
    .slice(0, 3);
  if (!goals.length) return { items: [], unavailable: unavailable || null };
  // one round trip for every goal's updates
  const vars = Object.fromEntries(goals.map((g, i) => [`g${i}`, g.id]));
  const query = `query precedent_goalUpdates(${goals.map((_, i) => `$g${i}: ID!`).join(', ')}) {
  ${goals.map((_, i) => `u${i}: atlassianGoalUpdates(goalId: $g${i}, first: 5) { edges { node { __typename ... on AtlassianGoalUpdate { createdAt newState newScore } } } }`).join('\n  ')}
}`;
  const updates = await run(query, vars);
  const items = goals.map((g, i) => {
    const latest = nodes(updates.data?.[`u${i}`])
      .filter((n) => n.__typename === 'AtlassianGoalUpdate')
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))[0];
    const state = latest?.newState || null;
    return { id: g.id, key: g.key || '', name: g.name || g.key || 'Goal', url: g.url || null, state, score: latest?.newScore ?? null, atRisk: AT_RISK.has(state), due: g.dueDateEndedAt || null };
  });
  return { items, unavailable: null };
}

/**
 * Deployments and builds linked to a Jira work item (from GitHub, Bitbucket, CI/CD tools).
 * @returns {Promise<{deployments: {name: string, url: string|null, state: string, environment: string, environmentType: string, at: string|null}[], builds: {name: string, url: string|null, state: string, at: string|null}[], unavailable: string|null}>}
 */
export async function developmentStatus(cloudId, issueId) {
  if (!cloudId || !issueId) return { deployments: [], builds: [], unavailable: 'missing ids' };
  const { data, unavailable } = await run(ARTIFACTS_QUERY, { id: issueAri(cloudId, issueId) });
  const all = nodes(data?.jiraWorkItemDevelopmentArtifacts);
  const byNewest = (a, b) => String(b.at || '').localeCompare(String(a.at || ''));
  const deployments = all
    .filter((n) => n.__typename === 'ExternalDeployment')
    .map((n) => ({ name: n.displayName || '', url: n.url || null, state: n.deploymentState || 'UNKNOWN', environment: n.environment?.displayName || '', environmentType: n.environment?.type || 'UNMAPPED', at: n.lastUpdatedAt || null }))
    .sort(byNewest);
  const builds = all
    .filter((n) => n.__typename === 'ExternalBuild')
    .map((n) => ({ name: n.displayName || '', url: n.url || null, state: String(n.buildState || 'UNKNOWN').toUpperCase(), at: n.lastUpdatedAt || null }))
    .sort(byNewest);
  return { deployments, builds, unavailable: deployments.length || builds.length ? null : unavailable || null };
}

/** "Deployed to Production", "Rolled back in Staging": the newest deployment, in a few words. */
export function deploymentSummary(deployments) {
  const d = (deployments || [])[0];
  if (!d) return null;
  const env = d.environment || d.environmentType.toLowerCase();
  const words = { SUCCESSFUL: 'Deployed to', FAILED: 'Deployment failed in', ROLLED_BACK: 'Rolled back in', IN_PROGRESS: 'Deploying to', PENDING: 'Waiting to deploy to', CANCELLED: 'Deployment cancelled in' };
  return { text: `${words[d.state] || 'Deployment in'} ${env}`, state: d.state, environmentType: d.environmentType, at: d.at, url: d.url };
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
