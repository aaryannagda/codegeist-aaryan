// UI Kit resolvers for the Jira issue panel, the Decision Ledger page and the Confluence byline.

import Resolver from '@forge/resolver';
import { deleteDecision, getCheck, getDecision, getSettings, listChecks, listDecisions, listExpiring, listOpenChecks, recentActivity, saveCheck, saveDecision, saveSettings } from './store/index.js';
import { activityItem, canSee, visibleItems } from './services/access.js';
import { acknowledge, checkIssue, checkPage, checkProposal, openConflicts, unacknowledge } from './services/checker.js';
import { acceptProposal, createDecision, inheritedFrom, loadSampleDecisions, updateDecision, STATUSES } from './services/decisions.js';
import { ingestPage } from './services/ingest.js';
import { approximateCount, confluenceStatus, getPage, searchConfluence, visibleIssues } from './services/atlassian.js';
import { linkedPullRequests, pagePeople, workItemGoals } from './services/graph.js';
import { SAMPLE_PROPOSALS } from './engine/samples.js';
import { getAppContext } from '@forge/api';
import { NOT_ALLOWED, isAdmin, isSiteAdmin, ledgerPermissions } from './services/permissions.js';
import { pastFixesView } from './services/pastFixes.js';
import { dismissRelated, linkRelated, mentionOwner, relatedWorkView } from './services/relatedWork.js';
import { getJob, startJob } from './services/jobs.js';
import { VERDICT_ORDER } from './engine/matcher.js';
import { cqlString } from './engine/signatures.js';
import { reviewState } from './engine/reviews.js';
import { graphStatus, syncAllDecisions } from './services/graphConnector.js';
import { createPrCheckKey, prCheckStatus, revokePrCheckKey } from './services/prChecks.js';
import { reviewTaskFor, reviewsDue, runReviewReminders } from './services/reminders.js';
import { AI_MODELS, aiUsage } from './services/secondOpinion.js';

const resolver = new Resolver();

function appUuid() {
  try {
    const ari = getAppContext?.()?.appAri;
    const s = typeof ari === 'string' ? ari : ari?.toString?.() || '';
    return s.split('/').pop() || null;
  } catch {
    return null;
  }
}

/** Relative URLs of the Decision Ledger pages, used as a fallback when module navigation is not available. */
function ledgerPaths() {
  try {
    const ctx = getAppContext?.();
    const appId = ctx?.appAri?.appId || appUuid();
    const envId = ctx?.environmentAri?.environmentId || String(ctx?.environmentAri?.toString?.() || '').split('/').pop();
    if (!appId || !envId) return null;
    return { jira: `/jira/apps/${appId}/${envId}`, confluence: `/wiki/apps/${appId}/${envId}/decision-ledger` };
  } catch {
    return null;
  }
}

const accountOf = (req) => req.context?.accountId || null;

/** A best-effort call that must not hold up the panel. */
function withBudget(promise, ms, fallback) {
  return Promise.race([promise.catch(() => fallback), new Promise((resolve) => setTimeout(() => resolve(fallback), ms))]);
}
const cloudOf = (req) => req.context?.cloudId || null;

/** Run fn only if this user may change the ledger (always, unless the site is in admins-only mode). */
async function managed(req, fn) {
  const perms = await ledgerPermissions(accountOf(req));
  if (!perms.canManage) return { ok: false, problems: [NOT_ALLOWED], forbidden: true };
  return fn();
}

function decisionCard(d) {
  if (!d) return null;
  return {
    id: d.id,
    title: d.title,
    chosen: d.chosen,
    chosenAliases: d.chosenAliases || [],
    rejected: d.rejected || [],
    rationale: d.rationale,
    scope: d.scope || null,
    summary: d.summary,
    status: d.status,
    tags: d.tags || [],
    owner: d.owner || null,
    ownerAccountId: d.ownerAccountId || null,
    decidedAt: d.decidedAt,
    reviewBy: d.reviewBy || null,
    review: reviewState(d),
    supersededBy: d.supersededBy || null,
    supersedes: d.supersedes || null,
    proposedToSupersede: d.proposedToSupersede || null,
    source: d.source || { type: 'manual' },
  };
}

async function enrichFindings(findings) {
  const out = [];
  for (const f of findings) out.push({ ...f, decision: decisionCard(await getDecision(f.decisionId)) });
  return out;
}

async function peopleFor(req, decisions) {
  const result = {};
  for (const d of decisions.filter((x) => x?.source?.pageId).slice(0, 3)) {
    result[d.id] = await pagePeople(cloudOf(req), d.source.pageId);
  }
  return result;
}

// ---------------------------------------------------------------- Jira issue panel

resolver.define('getIssueView', async (req) => {
  // only ever the issue the panel is on: the check reads it as the app, so a key sent by the
  // browser must not be able to name another one
  const key = req.context?.extension?.issue?.key;
  if (!key) return { error: 'No issue in context' };
  const [decisions, settings] = await Promise.all([listDecisions(), getSettings()]);
  const features = { bugTypes: settings.bugTypes || [], relatedTypes: settings.relatedTypes || [] };
  if (!decisions.length) return { empty: true, issueKey: key, ledgerPaths: ledgerPaths(), features };
  // checkIssue returns the stored result when neither the issue nor the ledger changed
  const check = await checkIssue(key, { force: Boolean(req.payload?.force), actor: accountOf(req) });
  const findings = await enrichFindings(check.findings);
  const conflicting = openConflicts(check);
  const prs = conflicting.length ? await linkedPullRequests(cloudOf(req), check.issueId) : { items: [] };
  const people = conflicting.length ? await peopleFor(req, findings.filter((f) => conflicting.some((c) => c.decisionId === f.decisionId)).map((f) => f.decision)) : {};
  // what is at stake: goals this work serves (Teamwork Graph), shown next to a conflict
  const goals = conflicting.length ? await withBudget(workItemGoals(cloudOf(req), check.issueId), 4000, { items: [] }) : { items: [] };
  return { issueKey: key, check: { ...check, findings }, prs, people, goals: goals.items || [], ledgerSize: decisions.length, ledgerPaths: ledgerPaths(), features };
});

// Fixed before? (loaded after the decision check, so the panel opens fast)
resolver.define('getPastFixes', async (req) => {
  const key = req.payload?.issueKey || req.context?.extension?.issue?.key;
  if (!key) return { error: 'No issue in context' };
  try {
    return await pastFixesView(key, { cloudId: cloudOf(req), force: Boolean(req.payload?.force) });
  } catch (e) {
    return { error: `Could not look for past fixes: ${e.message}` };
  }
});

// Related work, for an issue (Jira panel) or a page (Confluence byline)
resolver.define('getRelatedWork', async (req) => {
  const p = req.payload || {};
  const kind = p.kind === 'page' ? 'page' : 'issue';
  const id = p.id || (kind === 'issue' ? req.context?.extension?.issue?.key : req.context?.extension?.content?.id);
  if (!id) return { error: 'Nothing in context' };
  try {
    return await relatedWorkView(kind, String(id), { cloudId: cloudOf(req), force: Boolean(p.force) });
  } catch (e) {
    return { error: `Could not look for related work: ${e.message}` };
  }
});

resolver.define('linkRelated', async (req) => {
  const { issueKey, otherKey } = req.payload || {};
  if (!issueKey || !otherKey) return { ok: false, problems: ['Two issues are needed'] };
  try {
    return await linkRelated(issueKey, otherKey);
  } catch (e) {
    return { ok: false, problems: [`Could not link: ${e.message}`] };
  }
});

resolver.define('mentionOwner', async (req) => {
  const { issueKey, owner, title, url } = req.payload || {};
  if (!issueKey || !owner?.accountId) return { ok: false, problems: ['Nobody to mention'] };
  try {
    return await mentionOwner(issueKey, { accountId: owner.accountId, name: owner.name, title, url });
  } catch (e) {
    return { ok: false, problems: [`Could not comment: ${e.message}`] };
  }
});

resolver.define('dismissRelated', async (req) => {
  const { kind = 'issue', id, otherId } = req.payload || {};
  if (!id || !otherId) return { ok: false };
  return dismissRelated(kind === 'page' ? 'page' : 'issue', String(id), String(otherId));
});

const NOT_VISIBLE = { ok: false, problems: ['You cannot open that issue or page.'] };

resolver.define('acknowledgeFinding', async (req) => {
  const { kind = 'issue', id, decisionId, note } = req.payload || {};
  if (!(await canSee(kind, id))) return NOT_VISIBLE;
  return acknowledge(kind, id, decisionId, { note, accountId: accountOf(req) });
});

resolver.define('unacknowledgeFinding', async (req) => {
  const { kind = 'issue', id, decisionId } = req.payload || {};
  if (!(await canSee(kind, id))) return NOT_VISIBLE;
  return unacknowledge(kind, id, decisionId);
});

/** From an issue: "we think the decision should change" -> a proposed decision that would supersede it. */
resolver.define('proposeChange', async (req) => {
  const { decisionId, issueKey, statement, chosen, rejected, rationale } = req.payload || {};
  const old = await getDecision(decisionId);
  if (!old) return { ok: false, problems: [`No decision ${decisionId}`] };
  if (issueKey && !(await canSee('issue', issueKey))) return NOT_VISIBLE;
  const created = await createDecision(
    {
      statement,
      chosen,
      rejected,
      rationale,
      ...inheritedFrom(old),
      status: 'proposed',
      title: chosen ? `Use ${chosen} (proposed change to ${old.id})` : undefined,
      source: { type: 'jira', issueKey, url: req.payload?.issueUrl || null },
    },
    accountOf(req)
  );
  if (!created.ok) return created;
  const proposal = await saveDecision({ ...created.decision, proposedToSupersede: old.id });
  if (issueKey) await acknowledge('issue', issueKey, old.id, { note: `Proposed ${proposal.id} to supersede ${old.id}`, accountId: accountOf(req) });
  return { ok: true, decision: decisionCard(proposal) };
});

// ---------------------------------------------------------------- Ledger page

resolver.define('getLedger', async (req) => {
  // Only the Jira ledger can be missing Confluence; on the Confluence page it is there by definition.
  const onJira = String(req?.context?.extension?.type || '').startsWith('jira:') || req?.context?.moduleKey === 'precedent-ledger';
  const [decisions, checks, pageChecks, openChecks, recent, settings, confluence] = await Promise.all([
    listDecisions(),
    listChecks('issue'),
    listChecks('page'),
    listOpenChecks(),
    recentActivity(40),
    getSettings(),
    onJira ? confluenceStatus() : Promise.resolve({ connected: true }),
  ]);
  const permissions = await ledgerPermissions(accountOf(req), settings);
  // conflicts with decisions still in force, on work this person can open
  const inForce = new Set(decisions.filter((d) => d.status === 'active' || d.status === 'proposed').map((d) => d.id));
  const flagged = openChecks
    .map((c) => ({ c, open: c.findings.filter((f) => inForce.has(f.decisionId)) }))
    .filter(({ open }) => open.length)
    .sort((a, b) => String(b.c.checkedAt).localeCompare(String(a.c.checkedAt)))
    .slice(0, 500);
  const visible = await visibleItems([...flagged.map(({ c }) => c), ...recent.map(activityItem).filter(Boolean)]);
  const canOpen = (x) => visible.has(`${x.kind}:${x.id}`);
  const activity = recent.filter((a) => !activityItem(a) || canOpen(activityItem(a))).slice(0, 20);
  const conflicts = flagged
    .filter(({ c }) => canOpen(c))
    .map(({ c, open }) => ({
      kind: c.kind,
      id: c.id,
      title: c.title,
      url: c.url,
      status: c.status || '',
      done: c.statusCategory === 'done',
      checkedAt: c.checkedAt,
      findings: open,
    }))
    .sort((a, b) => Number(a.done) - Number(b.done));

  const perDecision = {};
  for (const c of conflicts) if (!c.done) for (const f of c.findings) perDecision[f.decisionId] = (perDecision[f.decisionId] || 0) + 1;
  const stats = {
    total: decisions.length,
    active: decisions.filter((d) => d.status === 'active').length,
    proposed: decisions.filter((d) => d.status === 'proposed').length,
    superseded: decisions.filter((d) => d.status === 'superseded').length,
    reviewDue: decisions.filter((d) => reviewState(d)?.state === 'overdue').length,
    reviewSoon: decisions.filter((d) => reviewState(d, { leadDays: settings.reviewLeadDays || 14 })?.state === 'due-soon').length,
    openConflicts: conflicts.filter((c) => !c.done).length,
    checked: checks.length + pageChecks.length,
    checkedMore: checks.length >= 2000 || pageChecks.length >= 2000, // the count stops there
  };
  return {
    decisions: decisions.map((d) => ({ ...decisionCard(d), usage: { conflicts: perDecision[d.id] || 0 } })),
    conflicts,
    activity,
    stats,
    settings,
    statuses: STATUSES,
    sampleProposals: SAMPLE_PROPOSALS,
    appId: appUuid(),
    confluence,
    permissions,
    aiModels: AI_MODELS,
  };
});

// ---------------------------------------------------------------- v3: integrations (Import & settings tab)

resolver.define('getIntegrations', async (req) => {
  const settings = await getSettings();
  const [graph, prChecks, usage, due] = await Promise.all([
    graphStatus().catch(() => ({ connected: false })),
    prCheckStatus().catch(() => ({ configured: false })),
    aiUsage().catch(() => null),
    reviewsDue({ settings }).catch(() => []),
  ]);
  const reviews = await Promise.all(
    due.slice(0, 20).map(async (r) => ({ id: r.decision.id, title: r.decision.title, owner: r.decision.owner || null, reviewBy: r.reviewBy, state: r.state, days: r.days, task: await reviewTaskFor(r.decision).catch(() => null) }))
  );
  return { graph, prChecks, aiUsage: usage, reviews, isAdmin: await isSiteAdmin(accountOf(req)) };
});

const adminOnly = async (req, fn) => ((await isSiteAdmin(accountOf(req))) ? fn() : { ok: false, forbidden: true, problems: ['Only Jira administrators can do this.'] });

resolver.define('createPrCheckKey', async (req) => adminOnly(req, async () => ({ ok: true, ...(await createPrCheckKey(accountOf(req))) })));
resolver.define('revokePrCheckKey', async (req) => adminOnly(req, async () => ({ ok: true, ...(await revokePrCheckKey(accountOf(req))) })));
resolver.define('syncGraphNow', async (req) => managed(req, async () => ({ ok: true, ...(await syncAllDecisions({ full: true })) })));
resolver.define('runReviewRemindersNow', async (req) => managed(req, async () => ({ ok: true, ...(await runReviewReminders()) })));

resolver.define('getDecisionDetail', async (req) => {
  const d = await getDecision(req.payload?.id);
  if (!d) return { error: 'Not found' };
  const checks = [...(await listChecks('issue')), ...(await listChecks('page'))];
  const touching = checks
    .map((c) => ({ c, f: (c.findings || []).find((f) => f.decisionId === d.id) }))
    .filter(({ f }) => f)
    .map(({ c, f }) => ({ kind: c.kind, id: c.id, title: c.title, url: c.url, verdict: f.verdict, acknowledged: f.acknowledged || null }))
    .sort((a, b) => VERDICT_ORDER[a.verdict] - VERDICT_ORDER[b.verdict])
    .slice(0, 100);
  const visible = await visibleItems(touching);
  const related = touching.filter((r) => visible.has(`${r.kind}:${r.id}`));
  const people = d.source?.pageId ? await pagePeople(cloudOf(req), d.source.pageId) : null;
  const lineage = [];
  let cursor = d;
  for (let i = 0; i < 5 && cursor?.supersedes; i++) {
    cursor = await getDecision(cursor.supersedes);
    if (cursor) lineage.push({ id: cursor.id, title: cursor.title, status: cursor.status });
  }
  const successor = d.supersededBy ? decisionCard(await getDecision(d.supersededBy)) : null;
  return { decision: decisionCard(d), related, people, lineage, successor };
});

resolver.define('createDecision', async (req) => {
  // in admins-only mode everyone else can still record a decision, as a proposal
  const perms = await ledgerPermissions(accountOf(req));
  const status = perms.canManage ? req.payload?.status : 'proposed';
  const res = await createDecision({ ...req.payload, status, source: { type: 'manual' } }, accountOf(req));
  return perms.canManage ? res : { ...res, proposedOnly: true };
});

resolver.define('updateDecision', async (req) => managed(req, () => updateDecision(req.payload?.id, req.payload?.patch || {}, accountOf(req))));

resolver.define('deleteDecision', async (req) => managed(req, async () => ({ ok: await deleteDecision(req.payload?.id) })));

resolver.define('acceptProposal', async (req) =>
  managed(req, async () => {
    const res = await acceptProposal(req.payload?.id, accountOf(req));
    return res.ok ? { ok: true, decision: decisionCard(res.decision) } : res;
  })
);

resolver.define('checkText', async (req) => {
  const text = String(req.payload?.text || '').slice(0, 20000);
  if (!text.trim()) return { findings: [], counts: { conflict: 0, possible: 0, aligned: 0, related: 0 } };
  const res = await checkProposal(text, { tags: req.payload?.tags || [] });
  return { ...res, findings: await enrichFindings(res.findings) };
});

// Scans and imports run on a queue, with progress: a UI resolver only has 25 seconds
const BACKLOG_JQL = 'statusCategory != Done ORDER BY updated DESC';

resolver.define('startBacklogScan', async (req) => {
  const job = await startJob('backlog', { jql: BACKLOG_JQL, total: await approximateCount(BACKLOG_JQL), actor: accountOf(req) });
  return { ok: true, job };
});

resolver.define('startConfluenceImport', async (req) =>
  managed(req, async () => {
    const settings = await getSettings();
    const labels = (settings.scanLabels || []).map((l) => cqlString(l)).join(', ');
    const cql = `type = page AND (${labels ? `label in (${labels}) OR ` : ''}lastmodified >= now("-60d")) ORDER BY lastmodified DESC`;
    const job = await startJob('confluence', { cql, actor: accountOf(req), max: 1000 });
    return { ok: true, job };
  })
);

// progress and counts only: which issues a scan flagged is for the ledger, which checks who may see them
resolver.define('getJob', async (req) => {
  const { conflictKeys: _found, keys: _asked, ...job } = (await getJob(req.payload?.jobId)) || {};
  return { job: job.id ? job : null };
});

/**
 * "Repeats & overlaps": bugs fixed before and work duplicated across teams, from the stored
 * results, showing only rows whose issues the viewer can open on both sides.
 */
resolver.define('getRepeatsAndOverlaps', async () => {
  const [fixes, overlaps] = await Promise.all([listExpiring('fixes:', 300), listExpiring('overlap:', 300)]);
  const rows = [];
  for (const { key, value } of fixes) {
    const issueKey = key.slice('fixes:'.length);
    for (const m of value.matches || []) if (m.likely) rows.push({ type: 'repeat', from: { kind: 'issue', key: issueKey }, to: { kind: 'issue', key: m.key }, score: m.score, outcome: value.outcomes?.[m.key] || null, at: value.checkedAt });
  }
  for (const { key, value } of overlaps) {
    const [, kind, ...rest] = key.split(':');
    const id = rest.join(':');
    for (const m of value.matches || [])
      rows.push({ type: 'overlap', from: kind === 'issue' ? { kind, key: id } : { kind: 'page', id }, to: m.kind === 'issue' ? { kind: 'issue', key: m.key } : { kind: 'page', id: m.id }, score: m.score, at: value.checkedAt });
  }
  const issueKeys = [...new Set(rows.flatMap((r) => [r.from, r.to]).filter((x) => x.kind === 'issue').map((x) => x.key))];
  const pageIds = [...new Set(rows.flatMap((r) => [r.from, r.to]).filter((x) => x.kind === 'page').map((x) => x.id))];
  const issues = new Map();
  for (let i = 0; i < issueKeys.length; i += 50) (await visibleIssues(issueKeys.slice(i, i + 50), { asUser: true, fields: 'summary,status,project' }).catch(() => [])).forEach((x) => issues.set(x.key, x));
  const pages = new Map();
  for (let i = 0; i < pageIds.length; i += 25) {
    const ids = pageIds.slice(i, i + 25).map(Number).filter(Boolean);
    if (ids.length) (await searchConfluence(`id in (${ids.join(',')})`, { max: ids.length, asUser: true }).catch(() => [])).forEach((p) => pages.set(p.id, p));
  }
  const view = (x) => {
    if (x.kind === 'issue') {
      const i = issues.get(x.key);
      return i ? { kind: 'issue', key: i.key, title: i.summary, url: i.url, status: i.status } : null;
    }
    const p = pages.get(x.id);
    return p ? { kind: 'page', id: p.id, title: p.title, url: p.url, status: p.spaceName } : null;
  };
  const visible = rows
    .map((r) => ({ ...r, from: view(r.from), to: view(r.to) }))
    .filter((r) => r.from && r.to)
    .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))
    .slice(0, 50);
  return { rows: visible };
});

resolver.define('loadSamples', async (req) => managed(req, async () => ({ created: await loadSampleDecisions(accountOf(req)) })));

const listSetting = (v, { lower = false } = {}) =>
  (Array.isArray(v) ? v : String(v || '').split(','))
    .map((s) => String(s).trim())
    .filter(Boolean)
    .map((s) => (lower ? s.toLowerCase() : s));

resolver.define('saveSettings', async (req) => {
  const p = req.payload || {};
  const perms = await ledgerPermissions(accountOf(req));
  if (!perms.canManage) return { ok: false, problems: [NOT_ALLOWED], forbidden: true };
  // who governs the ledger is itself an admin decision, in either mode
  if (p.governanceMode !== undefined && !(await isAdmin(accountOf(req)))) {
    return { ok: false, problems: ['Only Jira administrators and project administrators can change who may edit the ledger.'], forbidden: true };
  }
  const patch = {};
  if (['open', 'admins-only'].includes(p.governanceMode)) patch.governanceMode = p.governanceMode;
  if (p.bugTypes !== undefined) patch.bugTypes = listSetting(p.bugTypes);
  if (p.relatedTypes !== undefined) patch.relatedTypes = listSetting(p.relatedTypes);
  if (p.relatedPageLabels !== undefined) patch.relatedPageLabels = listSetting(p.relatedPageLabels, { lower: true });
  if (p.excludedSpaces !== undefined) patch.excludedSpaces = listSetting(p.excludedSpaces).map((s) => s.toUpperCase());
  if (typeof p.revertComment === 'boolean') patch.revertComment = p.revertComment;
  const days = (v, min, max) => Math.min(max, Math.max(min, Math.round(Number(v))));
  if (Number(p.pastFixLookbackDays) > 0) patch.pastFixLookbackDays = days(p.pastFixLookbackDays, 30, 3650);
  if (Number(p.relatedLookbackDays) > 0) patch.relatedLookbackDays = days(p.relatedLookbackDays, 7, 365);
  if (typeof p.autoComment === 'boolean') patch.autoComment = p.autoComment;
  if (typeof p.checkPages === 'boolean') patch.checkPages = p.checkPages;
  if (['strict', 'balanced', 'eager'].includes(p.sensitivity)) patch.sensitivity = p.sensitivity;
  if (p.scanLabels) patch.scanLabels = String(p.scanLabels).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  // the AI second opinion is billable: only Jira administrators switch it or change its model
  if ((p.aiSecondOpinion !== undefined || p.aiModel !== undefined) && !(await isSiteAdmin(accountOf(req)))) {
    return { ok: false, problems: ['Only Jira administrators can change the AI second opinion.'], forbidden: true };
  }
  if (typeof p.aiSecondOpinion === 'boolean') patch.aiSecondOpinion = p.aiSecondOpinion;
  if (AI_MODELS.some((m) => m.value === p.aiModel)) patch.aiModel = p.aiModel;
  if (p.reviewTaskProject !== undefined) patch.reviewTaskProject = String(p.reviewTaskProject || '').trim().toUpperCase().replace(/[^A-Z0-9_]/g, '').slice(0, 20);
  if (p.reviewTaskType !== undefined) patch.reviewTaskType = String(p.reviewTaskType || 'Task').trim().slice(0, 60) || 'Task';
  if (Number(p.reviewLeadDays) > 0) patch.reviewLeadDays = days(p.reviewLeadDays, 1, 90);
  if (typeof p.issueProperty === 'boolean') patch.issueProperty = p.issueProperty;
  return saveSettings(patch);
});

// ---------------------------------------------------------------- Confluence byline

resolver.define('getPageView', async (req) => {
  const pageId = req.payload?.pageId || req.context?.extension?.content?.id;
  if (!pageId) return { error: 'No page in context' };
  const decisions = await listDecisions();
  const page = await getPage(pageId, { asUser: true }).catch(() => null);
  if (!page) return { error: 'Could not read this page' };
  let check = await getCheck('page', pageId);
  if (!check || req.payload?.force || (page.version && check.version !== page.version)) {
    check = await checkPage(pageId, { page });
    check = await saveCheck('page', pageId, { ...check, version: page.version }, check);
  }
  const own = decisions.filter((d) => d.source?.pageId === String(pageId)).map(decisionCard);
  const settings = await getSettings();
  return {
    pageId,
    title: page.title,
    labels: page.labels || [],
    relatedLabels: (settings.relatedPageLabels || []).map((l) => String(l).toLowerCase()),
    check: { ...check, findings: await enrichFindings(check.findings) },
    own,
    ledgerSize: decisions.length,
  };
});

resolver.define('importPage', async (req) => {
  const pageId = req.payload?.pageId || req.context?.extension?.content?.id;
  if (!(await getPage(pageId, { asUser: true }).catch(() => null))) return { error: 'Could not read this page', decisions: [] };
  // someone asked for this page: decisions deleted from the ledger earlier come back too
  const res = await ingestPage(pageId, { restore: true });
  await checkPage(pageId).catch(() => null);
  return res;
});

export const handler = resolver.getDefinitions();
