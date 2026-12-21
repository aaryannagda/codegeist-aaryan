// A decision as a Teamwork Graph document, so Rovo Search, Rovo Chat and other apps that read the
// graph find "why did we choose X" answers without calling Precedent. Pure: the connector service
// sends what this returns with @forge/teamwork-graph's setObjects.

export const DOCUMENT_TYPE = 'atlassian:document';
export const SCHEMA_VERSION = '1.0';

const STATUS_WORDS = {
  active: 'In force',
  proposed: 'Proposed, not yet accepted',
  superseded: 'Superseded',
  deprecated: 'Deprecated',
};

/** Plain text that answers "what did we decide, why, and what did we rule out". */
export function decisionDocumentText(d) {
  const lines = [`${d.id}: ${d.title || ''}`, `Status: ${STATUS_WORDS[d.status || 'active'] || d.status}${d.supersededBy ? ` by ${d.supersededBy}` : ''}`];
  if (d.summary && d.summary !== d.title) lines.push(`Decision: ${d.summary}`);
  if (d.chosen) lines.push(`Chosen: ${d.chosen}${d.chosenAliases?.length ? ` (also called ${d.chosenAliases.join(', ')})` : ''}`);
  if (d.rationale) lines.push(`Why: ${d.rationale}`);
  for (const r of d.rejected || []) lines.push(`Rejected: ${r.option}${r.aliases?.length ? ` (also called ${r.aliases.join(', ')})` : ''}${r.reason ? `, because ${r.reason}` : ''}`);
  if (d.supersedes) lines.push(`Replaces: ${d.supersedes}`);
  const scope = d.scope || {};
  const where = [...(scope.projectKeys || []).map((k) => `project ${k}`), ...(scope.components || []).map((c) => `component ${c}`), ...(scope.labels || []).map((l) => `label ${l}`)];
  if (where.length) lines.push(`Applies to: ${where.join(', ')}`);
  if (d.tags?.length) lines.push(`Topics: ${d.tags.join(', ')}`);
  if (d.decidedAt) lines.push(`Decided: ${d.decidedAt}`);
  if (d.reviewBy) lines.push(`Review by: ${d.reviewBy}`);
  if (d.owner) lines.push(`Owner: ${d.owner}`);
  if (d.source?.url) lines.push(`Source: ${d.source.url}`);
  return lines.join('\n');
}

function iso(v, fallback) {
  const t = Date.parse(v || '');
  return new Date(Number.isNaN(t) ? fallback : t).toISOString();
}

/**
 * @param {object} d decision record
 * @param {{ledgerUrl?: string, now?: number}} [opts]
 * @returns {object} a Teamwork Graph document object for setObjects
 */
export function decisionToGraphObject(d, { ledgerUrl = '', now = Date.now() } = {}) {
  const updated = iso(d.updatedAt, now);
  const text = decisionDocumentText(d);
  const url = ledgerUrl ? `${ledgerUrl.replace(/\/$/, '')}#${encodeURIComponent(d.id)}` : d.source?.url || '';
  return {
    schemaVersion: SCHEMA_VERSION,
    id: d.id,
    // must grow with every change; the ledger stamps updatedAt on every save
    updateSequenceNumber: Date.parse(updated),
    displayName: `${d.id}: ${String(d.title || '').slice(0, 240)}`,
    description: String(d.summary || d.title || '').slice(0, 1000),
    url,
    createdAt: iso(d.createdAt, Date.parse(updated)),
    lastUpdatedAt: updated,
    // every decision in the ledger is readable by everyone on the site, so the graph copy is too
    permissions: [{ accessControls: [{ principals: [{ type: 'ATLASSIAN_WORKSPACE' }] }] }],
    [DOCUMENT_TYPE]: {
      type: { category: 'DOCUMENT', mimeType: 'text/plain' },
      content: { mimeType: 'text/plain', text },
      labels: ['decision', d.status || 'active', ...(d.tags || [])].slice(0, 20),
    },
  };
}
