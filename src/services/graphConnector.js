// Teamwork Graph connector: Precedent's decisions written into the graph as documents, so Rovo
// Search and Rovo Chat answer "why did we pick Kafka?" from the ledger even without Precedent's
// agent, and other graph apps can link to decisions.
//
// Lifecycle: an admin connects Precedent under Atlassian Administration > Apps > Connected apps >
// Precedent > Connections. Atlassian then calls onConnectionChange with a connectionId; Precedent
// stores it and queues a full sync. After that every ledger change is pushed as it happens, and
// the daily job re-sends anything that changed in between. Disconnecting removes the documents.

import { graph } from '@forge/teamwork-graph';
import { getAppContext } from '@forge/api';
import { decisionToGraphObject, DOCUMENT_TYPE } from '../engine/graphDocument.js';
import { getMeta, listDecisions, logActivity, onLedgerChange, setMeta } from '../store/index.js';
import { siteBaseUrl } from './atlassian.js';

const BATCH = 100; // setObjects accepts 1-100 objects per call

// every save and delete in the ledger reaches the graph (once connected)
onLedgerChange((saved, deletedIds) => afterLedgerChange(saved, deletedIds));

export async function graphConnection() {
  const c = await getMeta('graph');
  return c?.connectionId ? c : null;
}

/** The Decision Ledger's address on this site, for the documents' links. */
export async function ledgerUrl() {
  const base = String(await siteBaseUrl()).replace(/\/$/, '');
  if (!base) return '';
  try {
    const ctx = getAppContext();
    // appAri: ari:cloud:ecosystem::app/<appId>; environmentAri: ari:cloud:ecosystem::environment/<appId>/<envId>
    const appId = String(ctx?.appAri || '').split('/').pop();
    const env = String(ctx?.environmentAri || '').split('/').pop();
    return appId && env ? `${base}/jira/apps/${appId}/${env}` : base;
  } catch {
    return base;
  }
}

/**
 * Handler for the graph:connector datasource's onConnectionChange.
 * Accepts the fields at the top level (as in the tutorial) or under `body`/`payload`.
 */
export async function onConnectionChange(request) {
  const req = request?.body?.action ? request.body : request?.payload?.action ? request.payload : request || {};
  const action = String(req.action || '').toUpperCase();
  try {
    if (action === 'CREATED' || action === 'UPDATED') {
      if (!req.connectionId) return { success: false, message: 'No connectionId in the request' };
      await setMeta('graph', { connectionId: req.connectionId, connectedAt: new Date().toISOString(), lastSync: null });
      // a full sync can take longer than this call may: queue it
      const { startJob } = await import('./jobs.js');
      await startJob('graph-sync', { actor: null });
      await logActivity({ type: 'graph-connected', connection: req.connectionId });
      return { success: true, message: `Connection ${action.toLowerCase()}; syncing decisions` };
    }
    if (action === 'DELETED') {
      // Atlassian removes the connection's data itself
      await setMeta('graph', { connectionId: null });
      await logActivity({ type: 'graph-disconnected' });
      return { success: true, message: 'Connection deleted' };
    }
    return { success: false, message: `Unknown change: ${action || 'none'}` };
  } catch (e) {
    console.warn('graph connection change failed', e.message);
    return { success: false, message: 'Connection change failed' };
  }
}

/**
 * Send decisions to the graph. No-op until an admin connects Precedent.
 * @param {object[]} decisions full decision records
 * @returns {Promise<{sent: number, rejected: number, skipped?: string}>}
 */
export async function pushDecisions(decisions, { connection, backfill = false } = {}) {
  const conn = connection || (await graphConnection());
  if (!conn) return { sent: 0, rejected: 0, skipped: 'not connected' };
  const url = await ledgerUrl();
  const objects = (decisions || []).filter((d) => d?.id).map((d) => decisionToGraphObject(d, { ledgerUrl: url }));
  let sent = 0;
  let rejected = 0;
  for (let i = 0; i < objects.length; i += BATCH) {
    const res = await graph.setObjects({
      objects: objects.slice(i, i + BATCH),
      connectionId: conn.connectionId,
      ...(backfill ? { operationType: 'BACKFILL' } : {}),
    });
    if (!res?.success) throw new Error(`Teamwork Graph rejected the batch: ${res?.error || 'unknown error'}`);
    sent += res.results?.accepted?.length ?? objects.slice(i, i + BATCH).length;
    rejected += res.results?.rejected?.length || 0;
    if (res.results?.rejected?.length) console.warn('graph rejected', JSON.stringify(res.results.rejected).slice(0, 500));
  }
  return { sent, rejected };
}

/** Remove deleted decisions from the graph. */
export async function removeDecisions(ids) {
  const conn = await graphConnection();
  if (!conn || !ids?.length) return { removed: 0 };
  const res = await graph.deleteObjectsByExternalId({ objectType: DOCUMENT_TYPE, externalIds: ids, connectionId: conn.connectionId });
  if (!res?.success) throw new Error(`Teamwork Graph delete failed: ${res?.error || 'unknown error'}`);
  return { removed: ids.length };
}

/**
 * Best-effort push after a ledger change; never fails the change itself.
 * @param {object[]} decisions saved records
 * @param {string[]} [deletedIds]
 */
export async function afterLedgerChange(decisions = [], deletedIds = []) {
  try {
    if (!(await graphConnection())) return;
    if (decisions.length) await pushDecisions(decisions);
    if (deletedIds.length) await removeDecisions(deletedIds);
  } catch (e) {
    console.warn('Teamwork Graph sync after a ledger change failed (the daily sync will retry)', e.message);
  }
}

/**
 * Send every decision changed since the last sync (all of them on the first sync).
 * @returns {Promise<{sent: number, rejected: number, skipped?: string}>}
 */
export async function syncAllDecisions({ full = false } = {}) {
  const conn = await graphConnection();
  if (!conn) return { sent: 0, rejected: 0, skipped: 'not connected' };
  const startedAt = new Date().toISOString();
  const all = await listDecisions();
  const since = full || !conn.lastSync ? null : conn.lastSync;
  const changed = since ? all.filter((d) => String(d.updatedAt || '') >= since) : all;
  const res = changed.length ? await pushDecisions(changed, { connection: conn, backfill: !since }) : { sent: 0, rejected: 0 };
  await setMeta('graph', { ...conn, lastSync: startedAt, lastCount: res.sent });
  return res;
}

/** For the ledger's Import & settings tab. */
export async function graphStatus() {
  const conn = await graphConnection();
  return conn ? { connected: true, connectedAt: conn.connectedAt || null, lastSync: conn.lastSync || null, lastCount: conn.lastCount ?? null } : { connected: false };
}
