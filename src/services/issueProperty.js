// The `precedent` issue property: each issue's decision verdict, indexed for JQL by the
// jira:entityProperty module, so filters, dashboards and Jira Automation rules can act on it:
//
//   precedentVerdict = conflict                     issues that contradict a decision
//   precedentDecisions ~ "DEC-3"                    issues flagged against one decision
//   precedentChangedAt >= -1d                       verdicts that changed since yesterday
//
// Only decision verdicts go here. Decisions are visible to everyone on the site; "Fixed before?"
// and "Related work" matches are not written, because they could reveal work a reader cannot see.

import { getKey, setFlag } from '../store/index.js';
import { setIssueProperty } from './atlassian.js';

export const PROPERTY_KEY = 'precedent';
const ORDER = ['conflict', 'possible', 'aligned', 'related'];

/** The property value for a check (without its timestamp). */
export function propertyFor(check) {
  const open = (check?.findings || []).filter((f) => !f.acknowledged);
  const flagged = open.filter((f) => f.verdict === 'conflict' || f.verdict === 'possible');
  return {
    verdict: ORDER.find((v) => open.some((f) => f.verdict === v)) || 'clear',
    conflicts: open.filter((f) => f.verdict === 'conflict').length,
    possible: open.filter((f) => f.verdict === 'possible').length,
    decisions: flagged.map((f) => f.decisionId).join(' '),
    acknowledged: (check?.findings || []).filter((f) => f.acknowledged).map((f) => f.decisionId).join(' '),
  };
}

const same = (a, b) => ['verdict', 'conflicts', 'possible', 'decisions', 'acknowledged'].every((k) => a?.[k] === b?.[k]);

/**
 * Write the property when the verdict changed. Best effort: a failure is logged, never thrown.
 * @returns {Promise<boolean>} whether it was written
 */
export async function syncIssueProperty(issue, check, settings) {
  if (settings && settings.issueProperty === false) return false;
  const id = issue?.id || check?.issueId;
  if (!id) return false;
  const value = propertyFor(check);
  try {
    if (same(await getKey(`prop:${id}`), value)) return false;
    await setIssueProperty(id, PROPERTY_KEY, { ...value, changedAt: new Date().toISOString() });
    await setFlag(`prop:${id}`, value);
    return true;
  } catch (e) {
    console.warn(`could not set the ${PROPERTY_KEY} property on ${issue?.key || id}`, e.message);
    return false;
  }
}
