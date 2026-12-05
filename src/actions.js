// Rovo actions. The same functions back the Precedent Rovo agent, Rovo Studio agents and,
// through the rovo:mcp module, external MCP clients such as Claude Code or Cursor.
// Each returns compact JSON plus a one-line `summary` an agent can quote directly.

import { getDecision, listChecks } from './store/index.js';
import { checkIssue, checkProposal, openConflicts } from './services/checker.js';
import { createDecision, searchDecisions, supersedeDecision } from './services/decisions.js';
import { ingestPage } from './services/ingest.js';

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
    supersededBy: d.supersededBy || null,
    source: d.source?.url || null,
  };
}

function findingOut(f) {
  return {
    decisionId: f.decisionId,
    decisionTitle: f.decisionTitle,
    verdict: f.verdict,
    confidence: f.score,
    explanation: f.explanation,
    option: f.signal?.option || null,
    cue: f.signal?.cue || null,
    rejectionReason: f.signal?.reason || null,
    evidence: f.snippet || null,
    reviewDue: f.reviewDue || false,
    acknowledged: f.acknowledged ? { note: f.acknowledged.note } : null,
  };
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
  const rows = await searchDecisions({ query: payload.query || '', status: payload.status || '', tag: payload.tag || '' });
  const limited = rows.slice(0, Math.min(Number(payload.limit) || 10, 25));
  return {
    summary: rows.length ? `${rows.length} decision(s) found${rows.length > limited.length ? `, showing ${limited.length}` : ''}.` : 'No decisions match.',
    decisions: limited.map(brief),
  };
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
  if (issueKey) {
    const check = await checkIssue(String(issueKey).toUpperCase(), { actor: accountOf(payload, context) });
    return { summary: summarize(check.findings), target: issueKey, findings: check.findings.map(findingOut) };
  }
  const text = String(payload.text || '').trim();
  if (!text) return { summary: 'Give me the proposal text or an issue key to check.', findings: [] };
  const tags = String(payload.tags || '').split(',').map((s) => s.trim()).filter(Boolean);
  const res = await checkProposal(text, { tags });
  return { summary: summarize(res.findings), target: 'text', counts: res.counts, findings: res.findings.map(findingOut) };
}

export async function recordDecisionAction(payload, context) {
  const res = await createDecision(
    {
      title: payload.title,
      statement: payload.statement,
      chosen: payload.chosen,
      rejected: payload.rejected,
      rationale: payload.rationale,
      tags: payload.tags,
      status: payload.status,
      reviewBy: payload.reviewBy,
      source: { type: 'rovo', url: payload.sourceUrl || null, issueKey: issueKeyFromContext(payload), pageId: pageIdFromContext(payload) || undefined },
    },
    accountOf(payload, context)
  );
  if (!res.ok) return { summary: `Not recorded: ${res.problems.join(' ')}`, problems: res.problems };
  return { summary: `Recorded ${res.decision.id}: ${res.decision.title}.`, decision: brief(res.decision) };
}

export async function supersedeDecisionAction(payload, context) {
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
  const checks = await listChecks('issue');
  const rows = checks
    .filter((c) => c.statusCategory !== 'done')
    .filter((c) => !project || c.project === project)
    .map((c) => ({ c, open: openConflicts(c).filter((f) => !decisionId || f.decisionId === decisionId) }))
    .filter(({ open }) => open.length)
    .slice(0, 25)
    .map(({ c, open }) => ({ issueKey: c.id, title: c.title, url: c.url || null, conflicts: open.map((f) => ({ decisionId: f.decisionId, verdict: f.verdict, explanation: f.explanation })) }));
  return { summary: rows.length ? `${rows.length} open issue(s) conflict with recorded decisions.` : 'No open conflicts.', issues: rows };
}

export async function importPageAction(payload) {
  const pageId = payload.pageId || pageIdFromContext(payload);
  if (!pageId) return { summary: 'Open a Confluence page or give me its page ID.', decisions: [] };
  const res = await ingestPage(String(pageId));
  return {
    summary: res.decisions.length ? `Imported ${res.decisions.length} decision(s) from “${res.title}”.` : `No decisions found on “${res.title}”. Use /decision items or an ADR layout (Status, Considered options, Decision).`,
    decisions: res.decisions,
  };
}
