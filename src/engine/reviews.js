// When decisions come up for review. Pure: the clock is passed in, nothing is stored.
//
// A decision with a "review by" date is a promise to look at it again. Precedent shows what is
// due in the ledger, and (if an admin picks a project) opens one Jira task per decision when its
// date comes near, assigned to the decision's owner, so the review happens where work is planned.

const DAY_MS = 86400e3;
export const DEFAULT_LEAD_DAYS = 14;

function utcDay(t) {
  const d = new Date(t);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

/**
 * Where a decision stands against its review date.
 * @param {{status?: string, reviewBy?: string}} d
 * @param {{now?: Date|number, leadDays?: number}} [opts]
 * @returns {{state: 'overdue'|'due-soon'|'scheduled', days: number, reviewBy: string} | null}
 *   days until the review date (negative once it has passed); null when no review applies
 */
export function reviewState(d, { now = Date.now(), leadDays = DEFAULT_LEAD_DAYS } = {}) {
  if (!d?.reviewBy || (d.status || 'active') !== 'active') return null;
  const at = Date.parse(String(d.reviewBy).slice(0, 10));
  if (Number.isNaN(at)) return null;
  const days = Math.round((utcDay(at) - utcDay(now)) / DAY_MS);
  const state = days < 0 ? 'overdue' : days <= leadDays ? 'due-soon' : 'scheduled';
  return { state, days, reviewBy: String(d.reviewBy).slice(0, 10) };
}

/** Has the review date passed? On the day itself the review is due, not late. */
export function reviewOverdue(d, now = Date.now()) {
  return reviewState({ reviewBy: d?.reviewBy }, { now })?.state === 'overdue';
}

/**
 * Decisions whose review is overdue or due within leadDays, most urgent first.
 * @returns {{decision: object, state: string, days: number, reviewBy: string}[]}
 */
export function dueForReview(decisions, opts = {}) {
  return (decisions || [])
    .map((decision) => ({ decision, review: reviewState(decision, opts) }))
    .filter((x) => x.review && x.review.state !== 'scheduled')
    .map((x) => ({ decision: x.decision, ...x.review }))
    .sort((a, b) => a.days - b.days);
}

/** "in 3 days", "today", "5 days ago" */
export function whenText(days) {
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days === -1) return 'yesterday';
  return days > 0 ? `in ${days} days` : `${-days} days ago`;
}

const t = (text, marks) => (marks ? { type: 'text', text, marks } : { type: 'text', text });
const para = (...content) => ({ type: 'paragraph', content: content.filter((c) => c && c.text) });

/**
 * The Jira task that asks a decision's owner to review it.
 * @param {object} d decision
 * @param {{reviewBy: string, ledgerUrl?: string}} review
 * @returns {{summary: string, description: object, labels: string[]}}
 */
export function reviewTaskFields(d, { reviewBy, ledgerUrl = '' } = {}) {
  const rejected = (d.rejected || []).map((r) => (r.reason ? `${r.option} (${r.reason})` : r.option));
  const content = [
    para(t('Precedent: '), t(`${d.id} is due for review on ${reviewBy}.`, [{ type: 'strong' }])),
    para(t('Decision: '), t(d.title || '')),
  ];
  if (d.chosen) content.push(para(t('Chosen: '), t(`${d.chosen}${d.rationale ? `, because ${d.rationale}` : ''}`)));
  if (rejected.length) content.push(para(t('Rejected: '), t(rejected.join('; '))));
  if (d.source?.url) content.push(para(t('Where it was decided: '), t(d.source.url, [{ type: 'link', attrs: { href: d.source.url } }])));
  content.push(
    para(
      t('Does it still hold? Keep it (set a new review date), supersede it with what you would choose today, or deprecate it'),
      ledgerUrl ? t(' in the ') : t('.'),
      ledgerUrl ? t('Decision Ledger', [{ type: 'link', attrs: { href: ledgerUrl } }]) : null,
      ledgerUrl ? t('.') : null
    )
  );
  return {
    summary: `Review decision ${d.id}: ${String(d.title || '').slice(0, 200)}`,
    description: { type: 'doc', version: 1, content },
    labels: ['precedent-review'],
  };
}
