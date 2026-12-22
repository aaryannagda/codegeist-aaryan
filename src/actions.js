// Rovo actions. The same functions back the Precedent Rovo agent, Rovo Studio agents and,
// through the rovo:mcp module, external MCP clients such as Claude Code or Cursor.
// Each returns compact JSON plus a one-line `summary` an agent can quote directly.

import { getDecision, listDecisions, listOpenChecks, saveDecision } from './store/index.js';
import { canSee, visibleItems } from './services/access.js';
import { getPage } from './services/atlassian.js';
import { checkIssue, checkProposal } from './services/checker.js';
import { createDecision, inheritedFrom, searchDecisions, supersedeDecision } from './services/decisions.js';
import { ledgerPermissions } from './services/permissions.js';
import { pastFixesForText, pastFixesView } from './services/pastFixes.js';
import { relatedWorkForText, relatedWorkView } from './services/relatedWork.js';
import { ingestPage } from './services/ingest.js';
import { dueForReview, reviewState } from './engine/reviews.js';
import { DID_NOT_HOLD } from './engine/reverts.js';

const accountOf = (payload, context) => payload?.context?.accountId || context?.principal?.accountId || null;
const issueKeyFromContext = (payload) => payload?.context?.jira?.issueKey || null;
const pageIdFromContext = (payload) => payload?.context?.confluence?.contentId || null;

function brief(d) {
  return {
    id: d.id,
    title: d.title,
    status: d.status,
    chosen: d.chosen || null,
    rejected: (d.rejected || []).map((r) => ({ option: r.option, reason: r.reason || null })),
    rationale: d.rationale || null,
    tags: d.tags || [],
    decidedAt: d.decidedAt || null,
    reviewBy: d.reviewBy || null,
    review: reviewState(d),
    supersededBy: d.supersededBy || null,
    source: d.source?.url || null,
  };
}

const REJECTED_SIDE = new Set(['adopts-rejected', 'mentions-rejected', 'avoids-rejected']);
const reviewOverdue = (d) => reviewState(d)?.state === 'overdue';

/** Who can explain a decision: its recorded owner, else the author of the page it came from. */
function whoToAsk(d) {
  if (!d) return null;
  if (d.owner) return d.owner;
  if (d.source?.type === 'confluence' && d.source.pageTitle) return `The owner of the Confluence page “${d.source.pageTitle}”`;
  return null;
}

function findingOut(f, byId = new Map()) {
  const d = byId.get(f.decisionId);
  return {
    decisionId: f.decisionId,
    decisionTitle: f.decisionTitle,
    verdict: f.verdict,
    confidence: f.score,
    explanation: f.explanation,
    option: f.signal?.option || null,
    cue: f.signal?.cue || null,
    chosenOption: d?.chosen || null,
    rejectedOption: f.signal && REJECTED_SIDE.has(f.signal.kind) ? f.signal.option : null,
    rejectionReason: f.signal?.matchQuality !== 'ai' ? f.signal?.reason || null : null,
    matchQuality: f.signal?.matchQuality || null,
    // stage 2: no option was named; the model quoted both texts and Precedent verified the quotes
    aiSecondOpinion:
      f.signal?.matchQuality === 'ai'
        ? { workQuote: f.signal.quote?.text || null, decisionQuote: f.signal.decisionQuote?.text || null, reason: f.signal.reason || null, model: f.signal.model || null }
        : null,
    // Precedent guessed at a misspelling: confirm the name before acting on it
    readAs: f.signal?.fuzzy ? { written: f.signal.matchedText || null, option: f.signal.option } : null,
    evidence: f.snippet || null,
    reviewDue: f.reviewDue || false,
    reviewOverdue: f.reviewDue || false,
    whoToAsk: whoToAsk(d),
    sourceUrl: d?.source?.url || null,
    acknowledged: f.acknowledged ? { note: f.acknowledged.note } : null,
  };
}

/** One machine-readable instruction for coding agents, from the open findings. */
function agentInstruction(findings) {
  const open = findings.filter((f) => !f.acknowledged);
  if (open.some((f) => f.verdict === 'conflict')) return 'STOP_AND_CONFIRM_WITH_USER';
  if (open.some((f) => f.verdict === 'possible')) return 'SUGGEST_REVIEW_FIRST';
  return 'PROCEED';
}

/** "DEC-4 No third-party analytics SDKs | chosen: Snowplow | rejected: Mixpanel, Segment | tags: mobile" */
function digestLine(d) {
  return [
    `${d.id} ${d.title}`,
    d.chosen ? `chosen: ${d.chosen}` : null,
    d.rejected?.length ? `rejected: ${d.rejected.map((r) => r.option).join(', ')}` : null,
    d.tags?.length ? `tags: ${d.tags.join(', ')}` : null,
    d.status && d.status !== 'active' ? d.status : null,
    reviewOverdue(d) ? 'review overdue' : null,
  ]
    .filter(Boolean)
    .join(' | ');
}

function summarize(findings) {
  const conflicts = findings.filter((f) => f.verdict === 'conflict' && !f.acknowledged);
  const possible = findings.filter((f) => f.verdict === 'possible' && !f.acknowledged);
  const aligned = findings.filter((f) => f.verdict === 'aligned');
  if (conflicts.length) return `Conflicts with ${conflicts.map((f) => `${f.decisionId} (${f.decisionTitle})`).join(', ')}.`;
  if (possible.length) return `No clear conflict, but check ${possible.map((f) => f.decisionId).join(', ')} before going ahead.`;
  if (aligned.length) return `Consistent with recorded decisions; follows ${aligned.map((f) => f.decisionId).join(', ')}.`;
  return 'No recorded decision covers this.';
}

export async function searchDecisionsAction(payload) {
  // "review" (or "due"): decisions whose review date has passed or is within two weeks
  if (/^(review|due|review-due)$/i.test(String(payload.status || '').trim())) {
    const due = dueForReview(await listDecisions());
    return {
      summary: due.length ? `${due.length} decision(s) due for review: ${due.map((r) => `${r.decision.id} (${r.state === 'overdue' ? `overdue since ${r.reviewBy}` : `due ${r.reviewBy}`})`).join(', ')}.` : 'No decision is due for review.',
      decisions: due.slice(0, 25).map((r) => brief(r.decision)),
    };
  }
  const rows = await searchDecisions({ query: payload.query || '', status: payload.status || '', tag: payload.tag || '' });
  const limited = rows.slice(0, Math.min(Number(payload.limit) || 10, 25));
  const out = {
    summary: rows.length ? `${rows.length} decision(s) found${rows.length > limited.length ? `, showing ${limited.length}` : ''}.` : 'No decisions match.',
    decisions: limited.map(brief),
  };
  // No inputs: also hand back the whole ledger in force, one line a decision, so an agent
  // learns the exact option names before it describes a plan to check-against-decisions.
  if (!payload.query && !payload.status && !payload.tag) {
    const inForce = (await listDecisions()).filter((d) => d.status === 'active' || d.status === 'proposed').slice(0, 60);
    out.digest = inForce.map(digestLine);
    out.summary = `${inForce.length} decision(s) in force. The digest lists each in one line; use its option names when you check a plan.`;
  }
  return out;
}

export async function getDecisionAction(payload) {
  const d = await getDecision(payload.decisionId || payload.id);
  if (!d) return { summary: `No decision ${payload.decisionId || payload.id}.`, decision: null };
  const replacement = d.supersededBy ? await getDecision(d.supersededBy) : null;
  return {
    summary: `${d.id} is ${d.status}${replacement ? ` (superseded by ${replacement.id}: ${replacement.title})` : ''}.`,
    decision: { ...brief(d), summary: d.summary || null },
    replacement: replacement ? brief(replacement) : null,
  };
}

export async function checkAgainstDecisionsAction(payload, context) {
  const issueKey = payload.issueKey || (!payload.text ? issueKeyFromContext(payload) : null);
  const byId = async () => new Map((await listDecisions()).map((d) => [d.id, d]));
  if (issueKey) {
    // the check reads the issue as the app, so first: may this person open it?
    if (!(await canSee('issue', String(issueKey).toUpperCase()))) {
      return { summary: `${issueKey} does not exist, or you cannot open it.`, agentInstruction: 'SUGGEST_REVIEW_FIRST', target: issueKey, findings: [] };
    }
    const check = await checkIssue(String(issueKey).toUpperCase(), { actor: accountOf(payload, context) });
    const decisions = await byId();
    return {
      summary: summarize(check.findings),
      agentInstruction: agentInstruction(check.findings),
      target: issueKey,
      findings: check.findings.map((f) => findingOut(f, decisions)),
    };
  }
  const text = String(payload.text || '').trim();
  if (!text) return { summary: 'Give me the proposal text or an issue key to check.', agentInstruction: 'PROCEED', findings: [] };
  const tags = String(payload.tags || '').split(',').map((s) => s.trim()).filter(Boolean);
  const res = await checkProposal(text, { tags });
  const decisions = await byId();
  return {
    summary: summarize(res.findings),
    agentInstruction: agentInstruction(res.findings),
    target: 'text',
    counts: res.counts,
    findings: res.findings.map((f) => findingOut(f, decisions)),
  };
}

export async function recordDecisionAction(payload, context) {
  // in admins-only mode, decisions from everyone else are recorded as proposals
  const perms = await ledgerPermissions(accountOf(payload, context));
  const res = await createDecision(
    {
      title: payload.title,
      statement: payload.statement,
      chosen: payload.chosen,
      rejected: payload.rejected,
      rationale: payload.rationale,
      tags: payload.tags,
      status: perms.canManage ? payload.status : 'proposed',
      reviewBy: payload.reviewBy,
      source: { type: 'rovo', url: payload.sourceUrl || null, issueKey: issueKeyFromContext(payload), pageId: pageIdFromContext(payload) || undefined },
    },
    accountOf(payload, context)
  );
  if (!res.ok) return { summary: `Not recorded: ${res.problems.join(' ')}`, problems: res.problems };
  const note = perms.canManage ? '' : ' It is recorded as proposed: on this site an administrator accepts new decisions in the Decision Ledger.';
  return { summary: `Recorded ${res.decision.id}: ${res.decision.title}.${note}`, decision: brief(res.decision) };
}

export async function supersedeDecisionAction(payload, context) {
  const perms = await ledgerPermissions(accountOf(payload, context));
  if (!perms.canManage) {
    // not allowed to supersede here: propose the change instead, for an admin to accept
    const old = await getDecision(payload.decisionId);
    if (!old) return { summary: `No decision ${payload.decisionId}.`, problems: [`No decision ${payload.decisionId}`] };
    const created = await createDecision(
      { title: payload.title, statement: payload.statement, chosen: payload.chosen, rejected: payload.rejected, rationale: payload.rationale, ...inheritedFrom(old), status: 'proposed', source: { type: 'rovo' } },
      accountOf(payload, context)
    );
    if (!created.ok) return { summary: `Not changed: ${created.problems.join(' ')}`, problems: created.problems };
    const proposal = await saveDecision({ ...created.decision, proposedToSupersede: old.id });
    return {
      summary: `Proposed ${proposal.id} to supersede ${old.id}. On this site an administrator accepts it in the Decision Ledger; ${old.id} stays active until then.`,
      decision: brief(proposal),
    };
  }
  const res = await supersedeDecision(
    payload.decisionId,
    {
      title: payload.title,
      statement: payload.statement,
      chosen: payload.chosen,
      rejected: payload.rejected,
      rationale: payload.rationale,
      source: { type: 'rovo' },
    },
    accountOf(payload, context)
  );
  if (!res.ok) return { summary: `Not changed: ${res.problems.join(' ')}`, problems: res.problems };
  return { summary: `${res.superseded} is now superseded by ${res.decision.id}: ${res.decision.title}.`, decision: brief(res.decision) };
}

export async function listConflictsAction(payload) {
  const project = String(payload.project || '').toUpperCase();
  const decisionId = String(payload.decisionId || '').toUpperCase();
  const [checks, decisions] = await Promise.all([listOpenChecks(), listDecisions()]);
  const inForce = new Set(decisions.filter((d) => d.status === 'active' || d.status === 'proposed').map((d) => d.id));
  const candidates = checks
    .filter((c) => c.kind === 'issue' && c.statusCategory !== 'done')
    .filter((c) => !project || c.project === project)
    .map((c) => ({ c, open: c.findings.filter((f) => inForce.has(f.decisionId) && (!decisionId || f.decisionId === decisionId)) }))
    .filter(({ open }) => open.length)
    .slice(0, 200);
  // only issues the person asking can open
  const visible = await visibleItems(candidates.map(({ c }) => c));
  const rows = candidates
    .filter(({ c }) => visible.has(`issue:${c.id}`))
    .slice(0, 25)
    .map(({ c, open }) => ({ issueKey: c.id, title: c.title, url: c.url || null, conflicts: open.map((f) => ({ decisionId: f.decisionId, verdict: f.verdict, explanation: f.explanation })) }));
  return { summary: rows.length ? `${rows.length} open issue(s) conflict with recorded decisions.` : 'No open conflicts.', issues: rows };
}

export async function importPageAction(payload) {
  const pageId = payload.pageId || pageIdFromContext(payload);
  if (!pageId) return { summary: 'Open a Confluence page or give me its page ID.', decisions: [] };
  if (!(await getPage(String(pageId), { asUser: true }).catch(() => null))) return { summary: `Page ${pageId} does not exist, or you cannot open it.`, decisions: [] };
  const res = await ingestPage(String(pageId), { restore: true });
  return {
    summary: res.decisions.length ? `Imported ${res.decisions.length} decision(s) from “${res.title}”.` : `No decisions found on “${res.title}”. Use /decision items or an ADR layout (Status, Considered options, Decision).`,
    decisions: res.decisions,
  };
}

/** One instruction for coding agents about past fixes. */
function pastFixInstruction(matches) {
  if (matches.some((m) => m.likely && ['reverted', 'rolled_back', 'possible_revert'].includes(m.outcome?.state))) return 'INSPECT_REVERT_BEFORE_REAPPLYING';
  if (matches.some((m) => m.likely && m.outcome?.state === 'reopened')) return 'READ_WHY_THE_FIX_DID_NOT_HOLD';
  if (matches.some((m) => m.likely)) return 'READ_PAST_FIX_FIRST';
  return 'PROCEED';
}

function pastFixOut(m) {
  return {
    key: m.key,
    summary: m.summary,
    url: m.url || null,
    likelySameBug: Boolean(m.likely),
    score: m.score,
    reasons: m.reasons,
    resolved: m.resolved || null,
    fixedBy: m.fixedBy || null,
    outcome: m.outcome?.state || 'unknown',
    outcomeLabel: m.outcome?.label || null,
    evidence: m.outcome?.evidence || [],
    pullRequests: (m.outcome?.prs || []).map((p) => ({ title: p.title, url: p.url || null, status: p.status || null })),
    revertPullRequests: (m.outcome?.revertPrs || []).map((p) => ({ title: p.title, url: p.url || null, kind: p.kind })),
    deployment: m.outcome?.deployment?.text || null,
    shippedToProduction: m.outcome?.shipped?.at || null,
  };
}

export async function findPastFixesAction(payload, context) {
  const cloudId = context?.cloudId || payload?.context?.cloudId || null;
  const issueKey = payload.issueKey || (!payload.text ? issueKeyFromContext(payload) : null);
  let res;
  if (issueKey) res = await pastFixesView(String(issueKey).toUpperCase(), { cloudId });
  else if (String(payload.text || '').trim()) res = await pastFixesForText(String(payload.text), { cloudId });
  else return { summary: 'Describe the bug or give me an issue key.', agentInstruction: 'PROCEED', matches: [] };
  const matches = res.matches.map(pastFixOut);
  const likely = matches.filter((m) => m.likelySameBug);
  const reverted = likely.filter((m) => DID_NOT_HOLD.has(m.outcome));
  let summary = 'No resolved bug looks like this one.';
  if (likely.length) summary = `Looks like ${likely.map((m) => `${m.key} (${m.summary})`).join(', ')}, fixed before.`;
  else if (matches.length) summary = `Similar resolved bugs: ${matches.map((m) => m.key).join(', ')}.`;
  if (reverted.length) summary += ` The fix for ${reverted.map((m) => m.key).join(', ')} did not hold (${reverted.map((m) => m.outcomeLabel).join('; ')}).`;
  if (res.openDuplicate) summary += ` ${res.openDuplicate.key} already reports it and is still open.`;
  return {
    summary,
    agentInstruction: pastFixInstruction(res.matches),
    target: issueKey || 'text',
    matches,
    openDuplicate: res.openDuplicate || null,
  };
}

export async function findRelatedWorkAction(payload, context) {
  const cloudId = context?.cloudId || payload?.context?.cloudId || null;
  const issueKey = payload.issueKey || (!payload.text ? issueKeyFromContext(payload) : null);
  const pageId = !issueKey && !payload.text ? pageIdFromContext(payload) : null;
  let res;
  if (issueKey) res = await relatedWorkView('issue', String(issueKey).toUpperCase(), { cloudId });
  else if (pageId) res = await relatedWorkView('page', String(pageId), { cloudId });
  else if (String(payload.text || '').trim()) res = await relatedWorkForText(String(payload.text), { cloudId });
  else return { summary: 'Describe the work, or give me an issue key.', agentInstruction: 'PROCEED', matches: [] };
  const matches = res.matches.map((m) => ({
    kind: m.kind,
    key: m.key || null,
    pageId: m.kind === 'page' ? m.id : null,
    title: m.title || null,
    url: m.url || null,
    status: m.status || null,
    team: m.team || null,
    owner: m.owner?.name || null,
    progress: m.progress?.total ? `${m.progress.done}/${m.progress.total} child issues done` : null,
    pullRequests: m.pullRequests ?? null,
    goals: (m.goals || []).map((g) => `${g.name}${g.state ? ` (${g.state.toLowerCase().replace(/_/g, ' ')})` : ''}`),
    deployment: m.deployment?.text || null,
    score: m.score,
    reasons: m.reasons,
  }));
  const named = matches.map((m) => `${m.key || m.title || `page ${m.pageId}`}${m.team ? ` (${m.team}${m.owner ? `, ${m.owner}` : ''})` : ''}`);
  return {
    summary: matches.length ? `Related work already exists: ${named.join('; ')}. Talk to the owners before starting.` : 'No related work found elsewhere.',
    agentInstruction: matches.length ? 'TALK_TO_OWNERS_FIRST' : 'PROCEED',
    matches,
  };
}
