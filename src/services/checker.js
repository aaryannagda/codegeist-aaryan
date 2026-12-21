// Runs the matcher against Jira issues and Confluence pages, remembers the result, and (for
// new conflicts on issues) leaves one explanatory comment so the conversation happens where
// the work is.

import { checkText, countVerdicts } from '../engine/matcher.js';
import { claimComment, getCheck, getDecision, getSettings, logActivity, recordCommentClaim, saveCheck } from '../store/index.js';
import { addIssueComment, getIssue, getPage, searchIssues, updateIssueComment } from './atlassian.js';
import { currentIndex } from './decisions.js';
import { decisionIdsFromPage } from './ingest.js';
import { syncIssueProperty } from './issueProperty.js';
import { withSecondOpinion } from './secondOpinion.js';

const MAX_FINDINGS = 8;

function hashText(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return String(h >>> 0);
}

/** Apply acknowledgements/dismissals stored on the previous check. */
function applyOverrides(findings, previous) {
  const acks = previous?.acknowledged || {};
  return findings.map((f) => (acks[f.decisionId] ? { ...f, acknowledged: acks[f.decisionId] } : f));
}

export function openConflicts(check) {
  return (check?.findings || []).filter((f) => (f.verdict === 'conflict' || f.verdict === 'possible') && !f.acknowledged);
}

export function issueText(issue) {
  return `${issue.summary}\n${issue.description || ''}`;
}

/**
 * Check a proposal text with no persistence (playground, Rovo, MCP).
 */
export async function checkProposal(text, { tags = [], limit = MAX_FINDINGS, excludeDecisionIds = [] } = {}) {
  const [{ index }, settings] = await Promise.all([currentIndex(), getSettings()]);
  const res = checkText(text, index, { tags, limit, excludeDecisionIds, sensitivity: settings.sensitivity });
  const ai = await withSecondOpinion(text, res.findings, { settings });
  return { ...res, findings: ai.findings, counts: countVerdicts(ai.findings), sensitivity: settings.sensitivity, aiSecondOpinion: Boolean(settings.aiSecondOpinion) };
}

/**
 * Check a Jira issue and store the result.
 * @param {string} key issue key
 * @param {{issue?: object, comment?: boolean, force?: boolean, actor?: string}} opts
 */
export async function checkIssue(key, opts = {}) {
  const issue = opts.issue || (await getIssue(key));
  const text = issueText(issue);
  const previous = await getCheck('issue', issue.key);
  const [{ index, decisions, version }, settings] = await Promise.all([currentIndex(), getSettings()]);
  const ledgerVersion = version;
  const textHash = hashText(`${text}${(issue.labels || []).join(',')}${(issue.components || []).join(',')}|${issue.project || ''}`);

  const ai = Boolean(settings.aiSecondOpinion);
  if (!opts.force && previous && previous.textHash === textHash && previous.ledgerVersion === ledgerVersion && previous.sensitivity === settings.sensitivity && Boolean(previous.ai) === ai) {
    return previous;
  }

  const res = checkText(text, index, {
    tags: [...(issue.labels || []), ...(issue.components || [])],
    // a decision proposed from this issue must not be flagged against it
    excludeDecisionIds: decisions.filter((d) => d.source?.issueKey === issue.key).map((d) => d.id),
    limit: MAX_FINDINGS,
    sensitivity: settings.sensitivity,
    // decisions scoped to other projects, components or labels do not apply here
    context: { projectKey: issue.project, components: issue.components || [], labels: issue.labels || [] },
  });
  const second = await withSecondOpinion(text, res.findings, { settings });
  const findings = applyOverrides(second.findings, previous);
  const check = {
    kind: 'issue',
    id: issue.key,
    issueId: issue.id,
    title: issue.summary,
    url: issue.url,
    project: issue.project,
    issueType: issue.issueType || '',
    status: issue.status,
    statusCategory: issue.statusCategory,
    checkedAt: new Date().toISOString(),
    textHash,
    ledgerVersion,
    sensitivity: settings.sensitivity,
    ai,
    findings,
    counts: countVerdicts(findings.filter((f) => !f.acknowledged)),
    acknowledged: previous?.acknowledged || {},
    commented: previous?.commented || [],
    // the comment Precedent left per decision, and whether it still warns: {DEC-n: {commentId, state}}
    comments: previous?.comments || {},
  };

  const fresh = openConflicts(check).filter((f) => f.verdict === 'conflict' && !check.commented.includes(f.decisionId));
  if (opts.comment && settings.autoComment && fresh.length && issue.statusCategory !== 'done') {
    const claimed = [];
    for (const f of fresh) {
      // claimed per issue *and* decision: a later edit that adds a second conflict still gets its comment
      if (await claimComment(issue.id || issue.key, f.decisionId, f.verdict)) claimed.push(f);
    }
    if (claimed.length) {
      try {
        const posted = await addIssueComment(issue.key, await conflictCommentAdf(claimed));
        const commentId = posted?.id ? String(posted.id) : null;
        for (const f of claimed) {
          if (!commentId) continue;
          check.comments[f.decisionId] = { commentId, state: 'open' };
          await recordCommentClaim(issue.id || issue.key, f.decisionId, { commentId });
        }
      } catch (e) {
        console.warn(`could not comment on ${issue.key}`, e.message);
      }
    }
    // either we commented or a concurrent invocation did
    check.commented = [...check.commented, ...fresh.map((f) => f.decisionId)];
  }
  if (settings.autoComment) await healComments(issue.key, check);
  await saveCheck('issue', issue.key, check);
  await syncIssueProperty(issue, check, settings);
  if (fresh.length) {
    await logActivity({ type: 'conflict-found', target: issue.key, title: issue.summary, decisions: fresh.map((f) => f.decisionId), by: opts.actor || null });
  }
  return check;
}

// ---------------------------------------------------------------- self-healing comments

/** Why a commented conflict no longer stands, in a few words. */
function resolutionOf(check, decisionId) {
  const f = (check.findings || []).find((x) => x.decisionId === decisionId);
  if (f?.acknowledged) return `marked as an intentional exception${f.acknowledged.note ? `: “${String(f.acknowledged.note).slice(0, 140)}”` : ''}`;
  if (f?.verdict === 'aligned') return `the issue now follows ${decisionId}`;
  if (check.statusCategory === 'done') return 'the issue is done';
  return `the issue no longer contradicts ${decisionId}`;
}

/**
 * Keep Precedent's comments true. When a conflict it commented on is resolved (the text changed,
 * the work now follows the decision, or someone marked it intentional), rewrite that comment
 * instead of leaving a stale warning; if the conflict comes back, the warning comes back.
 * Mutates check.comments. Best effort: a deleted comment is simply forgotten.
 */
export async function healComments(issueKey, check) {
  const tracked = Object.entries(check.comments || {});
  if (!tracked.length) return;
  const open = new Map(openConflicts(check).filter(() => check.statusCategory !== 'done').map((f) => [f.decisionId, f]));
  const byComment = new Map();
  let changed = false;
  for (const [decisionId, c] of tracked) {
    const state = open.has(decisionId) ? 'open' : 'resolved';
    if (state !== c.state) changed = true;
    if (!byComment.has(c.commentId)) byComment.set(c.commentId, []);
    byComment.get(c.commentId).push({ decisionId, state, was: c.state });
  }
  if (!changed) return;
  for (const [commentId, items] of byComment) {
    if (!items.some((i) => i.state !== i.was)) continue;
    const stillOpen = items.filter((i) => i.state === 'open').map((i) => open.get(i.decisionId));
    const resolved = items.filter((i) => i.state === 'resolved').map((i) => ({ decisionId: i.decisionId, why: resolutionOf(check, i.decisionId) }));
    try {
      await updateIssueComment(issueKey, commentId, await commentStatusAdf(stillOpen, resolved));
      for (const i of items) check.comments[i.decisionId] = { commentId, state: i.state };
    } catch (e) {
      if (e.status === 404) for (const i of items) delete check.comments[i.decisionId];
      else console.warn(`could not update comment ${commentId} on ${issueKey}`, e.message);
    }
  }
}

export async function checkPage(pageId, opts = {}) {
  const page = opts.page || (await getPage(pageId));
  const previous = await getCheck('page', page.id);
  const [{ index }, settings, ownIds] = await Promise.all([currentIndex(), getSettings(), decisionIdsFromPage(page.id)]);
  const res = checkText(`${page.title}\n${page.text}`, index, {
    tags: page.labels,
    excludeDecisionIds: ownIds,
    limit: MAX_FINDINGS,
    sensitivity: settings.sensitivity,
  });
  const findings = applyOverrides(res.findings, previous);
  const check = {
    kind: 'page',
    id: page.id,
    title: page.title,
    url: page.url,
    checkedAt: new Date().toISOString(),
    sensitivity: settings.sensitivity,
    findings,
    counts: countVerdicts(findings.filter((f) => !f.acknowledged)),
    ownDecisions: ownIds,
    acknowledged: previous?.acknowledged || {},
  };
  await saveCheck('page', page.id, check);
  const newConflicts = openConflicts(check).filter((f) => f.verdict === 'conflict' && !(previous?.findings || []).some((p) => p.decisionId === f.decisionId));
  if (newConflicts.length) {
    await logActivity({ type: 'conflict-found', target: `page:${page.id}`, title: page.title, decisions: newConflicts.map((f) => f.decisionId) });
  }
  return check;
}

/** Mark a finding as intentional (with a note) so it stops counting as an open conflict. */
export async function acknowledge(kind, id, decisionId, { note = '', accountId = null } = {}) {
  const check = await getCheck(kind, id);
  if (!check) return null;
  const acknowledged = { ...(check.acknowledged || {}), [decisionId]: { note: String(note).slice(0, 500), accountId, at: new Date().toISOString() } };
  const findings = check.findings.map((f) => (f.decisionId === decisionId ? { ...f, acknowledged: acknowledged[decisionId] } : f));
  const next = { ...check, acknowledged, findings, counts: countVerdicts(findings.filter((f) => !f.acknowledged)) };
  const settings = await getSettings();
  if (kind === 'issue' && settings.autoComment) await healComments(id, next);
  await saveCheck(kind, id, next);
  if (kind === 'issue') await syncIssueProperty({ id: next.issueId, key: id }, next, settings);
  await logActivity({ type: 'acknowledged', target: kind === 'issue' ? id : `page:${id}`, decisionId, note: String(note).slice(0, 140), by: accountId });
  return next;
}

export async function unacknowledge(kind, id, decisionId) {
  const check = await getCheck(kind, id);
  if (!check) return null;
  const acknowledged = { ...(check.acknowledged || {}) };
  delete acknowledged[decisionId];
  const findings = check.findings.map((f) => {
    if (f.decisionId !== decisionId) return f;
    const { acknowledged: _drop, ...rest } = f;
    return rest;
  });
  const next = { ...check, acknowledged, findings, counts: countVerdicts(findings.filter((f) => !f.acknowledged)) };
  const settings = await getSettings();
  if (kind === 'issue' && settings.autoComment) await healComments(id, next);
  await saveCheck(kind, id, next);
  if (kind === 'issue') await syncIssueProperty({ id: next.issueId, key: id }, next, settings);
  return next;
}

/** Re-check open work in bulk (ledger "Scan backlog"). */
export async function scanBacklog({ jql, max = 30, actor } = {}) {
  // UI resolvers have a fixed 25 s budget: fetch once, then check in parallel batches.
  const query = jql || 'statusCategory != Done ORDER BY updated DESC';
  const issues = await searchIssues(query, max);
  await currentIndex(); // warm the matcher index once for every batch
  const results = [];
  for (let i = 0; i < issues.length; i += 10) {
    const batch = issues.slice(i, i + 10);
    const checks = await Promise.all(batch.map((issue) => checkIssue(issue.key, { issue, comment: false, actor }).catch((e) => ({ error: e.message, id: issue.key }))));
    results.push(...checks);
  }
  const withConflicts = results.filter((c) => !c.error && openConflicts(c).some((f) => f.verdict === 'conflict'));
  await logActivity({ type: 'backlog-scanned', count: results.length, conflicts: withConflicts.length, by: actor || null });
  return {
    scanned: results.length,
    conflicts: withConflicts.length,
    issues: withConflicts.map((c) => ({ key: c.id, title: c.title, url: c.url, decisions: openConflicts(c).map((f) => f.decisionId) })),
    errors: results.filter((c) => c.error).length,
  };
}

// ---------------------------------------------------------------- comment

const txt = (text, marks) => (marks ? { type: 'text', text, marks } : { type: 'text', text });
const strong = (text) => txt(text, [{ type: 'strong' }]);
const link = (text, href) => txt(text, [{ type: 'link', attrs: { href } }]);

/** The rewritten comment: what still conflicts, and what was resolved and how. */
export async function commentStatusAdf(stillOpen, resolved) {
  const resolvedLines = resolved.map((r) => ({ type: 'paragraph', content: [strong(`${r.decisionId}: resolved`), txt(` (${r.why}).`)] }));
  if (!stillOpen.length) {
    return {
      type: 'doc',
      version: 1,
      content: [
        {
          type: 'panel',
          attrs: { panelType: 'success' },
          content: [{ type: 'paragraph', content: [strong('Precedent: resolved')] }, ...resolvedLines],
        },
      ],
    };
  }
  const warning = await conflictCommentAdf(stillOpen);
  warning.content[0].content.splice(warning.content[0].content.length - 1, 0, ...resolvedLines);
  return warning;
}

export async function conflictCommentAdf(findings) {
  const paragraphs = [];
  for (const f of findings.slice(0, 3)) {
    const d = await getDecision(f.decisionId);
    const head = [strong(`${f.decisionId}: ${f.decisionTitle}`)];
    if (d?.source?.url) head.push(txt(' · '), link('source', d.source.url));
    paragraphs.push({ type: 'paragraph', content: head });
    paragraphs.push({ type: 'paragraph', content: [txt(f.explanation)] });
  }
  return {
    type: 'doc',
    version: 1,
    content: [
      {
        type: 'panel',
        attrs: { panelType: 'warning' },
        content: [
          { type: 'paragraph', content: [strong('Precedent: this work may contradict a recorded decision')] },
          ...paragraphs,
          {
            type: 'paragraph',
            content: [txt('Open the Precedent panel on this issue to see the evidence, mark this as intentional, or propose superseding the decision.')],
          },
        ],
      },
    ],
  };
}
